import { NextRequest, NextResponse } from "next/server";
import { getKiteClient } from "@/lib/kite/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type Tf = "30M" | "4H" | "1D" | "1W" | "1M";

type Candle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

function istKey(timestamp: number) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(timestamp));
}

function aggregate(candles: Candle[], tf: "4H" | "1W" | "1M") {
  const groups = new Map<string, Candle[]>();

  for (const c of candles) {
    const date = istKey(c.timestamp);
    let key = date;

    if (tf === "1W") {
      const [y, m, d] = date.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
      key = dt.toISOString().slice(0, 10);
    } else if (tf === "1M") {
      key = date.slice(0, 7);
    }

    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }

  const result: Candle[] = [];

  for (const group of groups.values()) {
    group.sort((a, b) => a.timestamp - b.timestamp);

    if (tf === "4H") {
      for (let i = 0; i < group.length; i += 4) {
        const chunk = group.slice(i, i + 4);
        if (!chunk.length) continue;

        result.push({
          timestamp: chunk[0].timestamp,
          open: chunk[0].open,
          high: Math.max(...chunk.map(c => c.high)),
          low: Math.min(...chunk.map(c => c.low)),
          close: chunk[chunk.length - 1].close,
          volume: chunk.reduce((sum, c) => sum + (c.volume ?? 0), 0),
        });
      }
    } else {
      result.push({
        timestamp: group[0].timestamp,
        open: group[0].open,
        high: Math.max(...group.map(c => c.high)),
        low: Math.min(...group.map(c => c.low)),
        close: group[group.length - 1].close,
        volume: group.reduce((sum, c) => sum + (c.volume ?? 0), 0),
      });
    }
  }

  return result.sort((a, b) => a.timestamp - b.timestamp);
}

export async function GET(req: NextRequest) {
  try {
    const params = req.nextUrl.searchParams;
    const token = Number(params.get("instrumentToken"));
    const timeframe = (params.get("timeframe") || "1D") as Tf;
    const from = Number(params.get("from"));
    const to = Number(params.get("to"));

    if (!Number.isSafeInteger(token) || token <= 0) {
      return NextResponse.json({ error: "Invalid instrumentToken" }, { status: 400 });
    }

    if (!["30M", "4H", "1D", "1W", "1M"].includes(timeframe)) {
      return NextResponse.json({ error: "Invalid timeframe" }, { status: 400 });
    }

    if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to < from) {
      return NextResponse.json({ error: "Invalid date range" }, { status: 400 });
    }

    const kite = await getKiteClient();
    const interval =
      timeframe === "30M" ? "30minute" :
      timeframe === "4H" ? "60minute" :
      "day";

    const raw = await kite.getHistoricalData(
      token,
      interval,
      new Date(from),
      new Date(to),
      false,
      false
    );

    let candles: Candle[] = (raw || []).map((c: any) => ({
      timestamp: new Date(c.date).getTime(),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume ?? 0),
    })).filter((c: Candle) =>
      [c.timestamp, c.open, c.high, c.low, c.close].every(Number.isFinite)
    );

    if (timeframe === "4H" || timeframe === "1W" || timeframe === "1M") {
      candles = aggregate(candles, timeframe);
    }

    return NextResponse.json({
      success: true,
      instrumentToken: String(token),
      exchange: "MCX",
      timeframe,
      source: "KITE_HISTORICAL",
      count: candles.length,
      candles,
    });
  } catch (error: any) {
    console.error("MCX candles API error:", error);
    return NextResponse.json({
      success: false,
      error: error?.message ?? "MCX historical data unavailable",
    }, { status: 500 });
  }
}
