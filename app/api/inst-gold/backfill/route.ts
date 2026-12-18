
import { NextRequest, NextResponse } from "next/server";
import { getHistoricalRates } from "dukascopy-node";
import { goldDb } from "@/lib/inst-gold/firebase-admin";
import {
  GOLD_COLLECTIONS,
  GOLD_START_MS,
  GoldTimeframe,
} from "@/lib/inst-gold/schema";

export const runtime = "nodejs";
export const maxDuration = 300;

const INTERVAL = 30 * 60 * 1000;
const FOUR_HOURS = 4 * 60 * 60 * 1000;
const IST_OFFSET = 5.5 * 60 * 60 * 1000;
const SESSION_START = 3.5 * 60 * 60 * 1000;

type Candle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

function get4HBucketStart(timestamp: number): number {
  const shifted = timestamp + IST_OFFSET - SESSION_START;

  return (
    Math.floor(shifted / FOUR_HOURS) * FOUR_HOURS
    + SESSION_START
    - IST_OFFSET
  );
}

function bucketStart(
  timestamp: number,
  timeframe: GoldTimeframe,
): number {
  const d = new Date(timestamp);

  switch (timeframe) {
    case "4H":
      return get4HBucketStart(timestamp);

    case "1D":
      return Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
      );

    case "1W": {
      const dayStart = Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
      );
      const day = new Date(dayStart).getUTCDay();

      return dayStart - ((day + 6) % 7) * 86400000;
    }

    case "1M":
      return Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        1,
      );

    default:
      return timestamp;
  }
}

function bucketEnd(
  start: number,
  timeframe: GoldTimeframe,
): number {
  switch (timeframe) {
    case "4H":
      return start + FOUR_HOURS;

    case "1D":
      return start + 86400000;

    case "1W":
      return start + 7 * 86400000;

    case "1M": {
      const d = new Date(start);
      return Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth() + 1,
        1,
      );
    }

    default:
      return start + INTERVAL;
  }
}

function aggregate(
  rows: Candle[],
  timeframe: GoldTimeframe,
): Candle[] {
  const groups = new Map<number, Candle[]>();

  for (const row of rows) {
    const start = bucketStart(row.timestamp, timeframe);
    const group = groups.get(start) || [];

    group.push(row);
    groups.set(start, group);
  }

  return [...groups.entries()]
    .map(([timestamp, items]) => {
      items.sort((a, b) => a.timestamp - b.timestamp);

      return {
        timestamp,
        open: items[0].open,
        high: Math.max(...items.map(x => x.high)),
        low: Math.min(...items.map(x => x.low)),
        close: items[items.length - 1].close,
        volume: items.reduce((sum, x) => sum + x.volume, 0),
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);
}

async function saveCandles(
  timeframe: GoldTimeframe,
  rows: Candle[],
): Promise<number> {
  const collection = goldDb.collection(
    GOLD_COLLECTIONS[timeframe],
  );

  let written = 0;

  for (let i = 0; i < rows.length; i += 200) {
    const batch = goldDb.batch();
    const chunk = rows.slice(i, i + 200);

    for (const candle of chunk) {
      const end = bucketEnd(candle.timestamp, timeframe);

      if (end > Date.now()) continue;

      const documentId =
        timeframe === "30M"
          ? `XAUUSD_${candle.timestamp}`
          : String(candle.timestamp);

      batch.set(
        collection.doc(documentId),
        {
          ...candle,
          instrument: "XAUUSD",
          symbol: "XAUUSD",
          market: "SPOT",
          timeframe,
          source: "DUKASCOPY_HISTORICAL_BID",
          isComplete: true,
          updatedAt: new Date().toISOString(),
        },
        { merge: true },
      );

      // Remove the old numeric-ID 30M document if present.
      if (timeframe === "30M") {
        batch.delete(collection.doc(String(candle.timestamp)));
      }

      written++;
    }

    await batch.commit();
  }

  return written;
}

async function fetchHistorical30M(): Promise<Candle[]> {
  const now = Date.now();
  const completedUntil =
    Math.floor(now / INTERVAL) * INTERVAL;

  const unique = new Map<number, Candle>();

  let cursor = GOLD_START_MS;
  let monthCount = 0;

  while (cursor < completedUntil) {
    const d = new Date(cursor);

    const nextMonth = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      1,
    );

    const chunkEnd = Math.min(
      nextMonth,
      completedUntil,
    );

    console.log(
      "[BACKFILL] Fetching:",
      new Date(cursor).toISOString(),
      "to",
      new Date(chunkEnd).toISOString(),
    );

    const result = await getHistoricalRates({
      instrument: "xauusd",
      dates: {
        from: new Date(cursor),
        to: new Date(chunkEnd - 1),
      },
      timeframe: "m30",
      priceType: "bid",
      format: "json",
    });

    for (const item of result) {
      const candle: Candle = {
        timestamp: Number(item.timestamp),
        open: Number(item.open),
        high: Number(item.high),
        low: Number(item.low),
        close: Number(item.close),
        volume: Number(item.volume ?? 0),
      };

      if (
        !Object.values(candle).every(Number.isFinite) ||
        candle.timestamp < GOLD_START_MS ||
        candle.timestamp + INTERVAL > completedUntil ||
        candle.open <= 0 ||
        candle.high <= 0 ||
        candle.low <= 0 ||
        candle.close <= 0 ||
        candle.high < Math.max(candle.open, candle.close, candle.low) ||
        candle.low > Math.min(candle.open, candle.close, candle.high)
      ) {
        continue;
      }

      unique.set(candle.timestamp, candle);
    }

    monthCount++;
    cursor = chunkEnd;
  }

  console.log("[BACKFILL] Months fetched:", monthCount);

  return [...unique.values()].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
}

export async function POST(req: NextRequest) {
  const secret = process.env.INST_GOLD_IMPORT_SECRET;

  if (
    !secret ||
    req.headers.get("x-inst-gold-secret") !== secret
  ) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
  }

  try {
    console.log("[BACKFILL] XAUUSD Spot started");

    const baseRows = await fetchHistorical30M();

    if (!baseRows.length) {
      return NextResponse.json(
        { error: "No historical 30M candles returned" },
        { status: 404 },
      );
    }

    const results: Record<string, number> = {};

    results["30M"] = await saveCandles("30M", baseRows);

    for (
      const timeframe of ["4H", "1D", "1W", "1M"] as GoldTimeframe[]
    ) {
      const rows = aggregate(baseRows, timeframe);

      results[timeframe] = await saveCandles(
        timeframe,
        rows,
      );
    }

    const response = {
      success: true,
      instrument: "XAUUSD Spot",
      source: "DUKASCOPY Historical Bid",
      timeframe: results,
      firstDate: new Date(baseRows[0].timestamp).toISOString(),
      lastDate: new Date(
        baseRows[baseRows.length - 1].timestamp,
      ).toISOString(),
      total30M: baseRows.length,
      collections: GOLD_COLLECTIONS,
    };

    console.log("[BACKFILL] Completed:", response);

    return NextResponse.json(response);
  } catch (error) {
    console.error("[BACKFILL] Failed:", error);

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Historical backfill failed",
      },
      { status: 500 },
    );
  }
}
