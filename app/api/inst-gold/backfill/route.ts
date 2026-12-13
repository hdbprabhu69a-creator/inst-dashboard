import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { goldDb } from "@/lib/inst-gold/firebase-admin";
import { GOLD_COLLECTIONS, GOLD_START_MS, GoldTimeframe } from "@/lib/inst-gold/schema";

export const runtime = "nodejs";
export const maxDuration = 300;

type Candle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

function parseTimestamp(value: string): number {
  const trimmed = value.trim();
  const numeric = Number(trimmed);

  if (trimmed !== "" && Number.isFinite(numeric)) {
    return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  }

  return Date.parse(trimmed);
}

function monthStart(timestamp: number): number {
  const d = new Date(timestamp);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function bucketStart(timestamp: number, timeframe: GoldTimeframe): number {
  const d = new Date(timestamp);

  switch (timeframe) {
    case "4H":
      return Math.floor(timestamp / (4 * 60 * 60 * 1000)) * 4 * 60 * 60 * 1000;
    case "1D":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    case "1W": {
      const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const day = new Date(dayStart).getUTCDay();
      return dayStart - ((day + 6) % 7) * 24 * 60 * 60 * 1000;
    }
    case "1M":
      return monthStart(timestamp);
    default:
      return timestamp;
  }
}

function bucketEnd(start: number, timeframe: GoldTimeframe): number {
  switch (timeframe) {
    case "4H": return start + 4 * 60 * 60 * 1000;
    case "1D": return start + 24 * 60 * 60 * 1000;
    case "1W": return start + 7 * 24 * 60 * 60 * 1000;
    case "1M": {
      const d = new Date(start);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    }
    default: return start + 30 * 60 * 1000;
  }
}

function aggregate(rows: Candle[], timeframe: GoldTimeframe): Candle[] {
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
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);
}

async function saveCandles(
  timeframe: GoldTimeframe,
  rows: Candle[],
): Promise<number> {
  const collection = goldDb.collection(GOLD_COLLECTIONS[timeframe]);
  let written = 0;

  for (let i = 0; i < rows.length; i += 400) {
    const batch = goldDb.batch();

    for (const candle of rows.slice(i, i + 400)) {
      const end = bucketEnd(candle.timestamp, timeframe);

      batch.set(collection.doc(String(candle.timestamp)), {
        ...candle,
        instrument: "XAUUSD",
        market: "SPOT",
        source: "DUKASCOPY",
        timeframe,
        isComplete: end <= Date.now(),
        importedAt: Date.now(),
      }, { merge: true });

      written++;
    }

    await batch.commit();
  }

  return written;
}

export async function POST(req: NextRequest) {
  const secret = process.env.INST_GOLD_IMPORT_SECRET;

  if (!secret || req.headers.get("x-inst-gold-secret") !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const path = process.cwd() + "/data/gold/XAUUSD_M30_DUKASCOPY.csv";
    const csv = await readFile(path, "utf8");
    const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);

    if (lines.length < 2) {
      return NextResponse.json({ error: "CSV has no candle rows" }, { status: 400 });
    }

    const headers = lines.shift()!.split(",").map(x => x.trim().toLowerCase());
    const index = (name: string) => headers.indexOf(name);
    const ti = index("timestamp");
    const oi = index("open");
    const hi = index("high");
    const li = index("low");
    const ci = index("close");

    if ([ti, oi, hi, li, ci].some(x => x < 0)) {
      return NextResponse.json({ error: "CSV headers not recognised", headers }, { status: 400 });
    }

    const unique = new Map<number, Candle>();
    let invalid = 0;
    let beforeStart = 0;

    for (const line of lines) {
      if (!line.trim()) continue;

      const values = line.split(",");
      const candle: Candle = {
        timestamp: parseTimestamp(values[ti] || ""),
        open: Number(values[oi]),
        high: Number(values[hi]),
        low: Number(values[li]),
        close: Number(values[ci]),
      };

      if (!Object.values(candle).every(Number.isFinite)) {
        invalid++;
        continue;
      }

      if (candle.timestamp < GOLD_START_MS) {
        beforeStart++;
        continue;
      }

      if (
        candle.high < Math.max(candle.open, candle.close, candle.low) ||
        candle.low > Math.min(candle.open, candle.close, candle.high)
      ) {
        invalid++;
        continue;
      }

      unique.set(candle.timestamp, candle);
    }

    const baseRows = [...unique.values()].sort((a, b) => a.timestamp - b.timestamp);

    if (!baseRows.length) {
      return NextResponse.json({ error: "No valid 30M candles found", invalid, beforeStart }, { status: 400 });
    }

    const results: Record<string, number> = {};
    results["30M"] = await saveCandles("30M", baseRows);

    for (const timeframe of ["4H", "1D", "1W", "1M"] as GoldTimeframe[]) {
      const rows = aggregate(baseRows, timeframe);
      results[timeframe] = await saveCandles(timeframe, rows);
    }

    return NextResponse.json({
      success: true,
      instrument: "XAUUSD Spot",
      source: "DUKASCOPY",
      written: results,
      invalid,
      beforeStart,
      firstDate: new Date(baseRows[0].timestamp).toISOString(),
      lastDate: new Date(baseRows[baseRows.length - 1].timestamp).toISOString(),
      collections: GOLD_COLLECTIONS,
    });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Import failed",
    }, { status: 500 });
  }
}
