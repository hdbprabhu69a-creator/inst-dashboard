import { NextRequest, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { goldDb } from "@/lib/inst-gold/firebase-admin";

export const runtime = "nodejs";
export const maxDuration = 300;

type Timeframe = "4H" | "1D" | "1W" | "1M";

type Candle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

const FILES: Record<Timeframe, string> = {
  "4H": "dxy-4h-3m.csv",
  "1D": "dxy-d1-3m.csv",
  "1W": "dxy-w1-3m.csv",
  "1M": "dxy-m1-3m.csv",
};

const COLLECTIONS: Record<Timeframe, string> = {
  "4H": "dxy_dukascopy_4h",
  "1D": "dxy_dukascopy_1d",
  "1W": "dxy_dukascopy_1w",
  "1M": "dxy_dukascopy_1m",
};

function parseCsv(csv: string): Candle[] {
  const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);

  if (lines.length < 2) {
    throw new Error("CSV has no candle rows");
  }

  const headers = lines.shift()!.split(",").map(x => x.trim().replace(/^"|"$/g, "").toLowerCase());
  const indexes = {
    timestamp: headers.indexOf("timestamp"),
    open: headers.indexOf("open"),
    high: headers.indexOf("high"),
    low: headers.indexOf("low"),
    close: headers.indexOf("close"),
  };

  if (Object.values(indexes).some(x => x < 0)) {
    throw new Error("CSV headers not recognised");
  }

  const unique = new Map<number, Candle>();

  for (const line of lines) {
    if (!line.trim()) continue;

    const values = line.split(",").map(x => x.trim().replace(/^"|"$/g, ""));
    const candle: Candle = {
      timestamp: Number(values[indexes.timestamp]),
      open: Number(values[indexes.open]),
      high: Number(values[indexes.high]),
      low: Number(values[indexes.low]),
      close: Number(values[indexes.close]),
    };

    if (!Object.values(candle).every(Number.isFinite)) continue;
    if (candle.timestamp <= 0) continue;

    if (
      candle.high < Math.max(candle.open, candle.close, candle.low) ||
      candle.low > Math.min(candle.open, candle.close, candle.high)
    ) continue;

    unique.set(candle.timestamp, candle);
  }

  return [...unique.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function getPeriodEnd(timestamp: number, tf: Timeframe): number {
  const d = new Date(timestamp);

  switch (tf) {
    case "4H":
      return timestamp + 4 * 60 * 60 * 1000;
    case "1D":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    case "1W":
      return timestamp + 7 * 24 * 60 * 60 * 1000;
    case "1M":
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
}

async function saveCandles(tf: Timeframe, rows: Candle[]) {
  const collection = goldDb.collection(COLLECTIONS[tf]);
  let written = 0;

  for (let i = 0; i < rows.length; i += 400) {
    const batch = goldDb.batch();

    for (const candle of rows.slice(i, i + 400)) {
      batch.set(collection.doc(String(candle.timestamp)), {
        ...candle,
        instrument: "DXY",
        market: "INDEX",
        source: "DUKASCOPY",
        timeframe: tf,
        isComplete: getPeriodEnd(candle.timestamp, tf) <= Date.now(),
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
    const results: Record<string, number> = {};
    const dates: Record<string, { first: string; last: string }> = {};

    for (const tf of ["4H", "1D", "1W", "1M"] as Timeframe[]) {
      const path = `${process.cwd()}/data/dxy/${FILES[tf]}`;
      const csv = await readFile(path, "utf8");
      const candles = parseCsv(csv);

      if (!candles.length) {
        throw new Error(`No valid candles in ${FILES[tf]}`);
      }

      results[tf] = await saveCandles(tf, candles);
      dates[tf] = {
        first: new Date(candles[0].timestamp).toISOString(),
        last: new Date(candles[candles.length - 1].timestamp).toISOString(),
      };
    }

    return NextResponse.json({
      success: true,
      instrument: "DXY",
      source: "DUKASCOPY",
      written: results,
      dates,
      collections: COLLECTIONS,
    });
  } catch (error) {
    console.error("DXY import error:", error);

    return NextResponse.json({
      error: error instanceof Error ? error.message : "DXY import failed",
    }, { status: 500 });
  }
}


