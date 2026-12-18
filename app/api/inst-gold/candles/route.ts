import { NextRequest, NextResponse } from "next/server";
import { goldDb } from "@/lib/inst-gold/firebase-admin";
import { GOLD_COLLECTIONS, GOLD_START_MS } from "@/lib/inst-gold/schema";

export const runtime = "nodejs";

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SESSION_START_MS = 3.5 * 60 * 60 * 1000;

function get4HBucketStart(timestamp: number) {
  const shifted = timestamp + IST_OFFSET_MS - SESSION_START_MS;
  return (
    Math.floor(shifted / FOUR_HOURS_MS) * FOUR_HOURS_MS
    + SESSION_START_MS
    - IST_OFFSET_MS
  );
}

export async function GET(req: NextRequest) {
  const tf = req.nextUrl.searchParams.get("timeframe") || "4H";

  if (!Object.hasOwn(GOLD_COLLECTIONS, tf)) {
    return NextResponse.json({ error: "Invalid timeframe" }, { status: 400 });
  }

  const from = Math.max(
    Number(req.nextUrl.searchParams.get("from") || GOLD_START_MS),
    GOLD_START_MS
  );
  const to = Number(req.nextUrl.searchParams.get("to") || Date.now());

  const sourceTf = tf === "4H" || tf === "1D" ? "30M" : tf;
  const queryFrom = tf === "4H"
    ? Math.max(from - FOUR_HOURS_MS, GOLD_START_MS)
    : tf === "1D"
      ? Math.max(from - 86400000, GOLD_START_MS)
      : from;

  const snap = await goldDb
    .collection(GOLD_COLLECTIONS[sourceTf as keyof typeof GOLD_COLLECTIONS])
    .where("timestamp", ">=", queryFrom)
    .where("timestamp", "<=", to)
    .orderBy("timestamp", "asc")
    .limit(5000)
    .get();

  const sourceCandles = snap.docs.map(d => d.data());

  let candles = sourceCandles;

  if (tf === "4H" || tf === "1D") {
    const buckets = new Map<number, {
      timestamp: number;
      open: number;
      high: number;
      low: number;
      close: number;
    }>();

    for (const candle of sourceCandles) {
      const timestamp = Number(candle.timestamp);
      const bucketStart = tf === "4H" ? get4HBucketStart(timestamp) : Date.UTC(new Date(timestamp).getUTCFullYear(), new Date(timestamp).getUTCMonth(), new Date(timestamp).getUTCDate());

      if (bucketStart < from || bucketStart > to) continue;

      const open = Number(candle.open);
      const high = Number(candle.high);
      const low = Number(candle.low);
      const close = Number(candle.close);

      const existing = buckets.get(bucketStart);

      if (!existing) {
        buckets.set(bucketStart, {
          timestamp: bucketStart,
          open,
          high,
          low,
          close,
        });
      } else {
        existing.high = Math.max(existing.high, high);
        existing.low = Math.min(existing.low, low);
        existing.close = close;
      }
    }

    candles = Array.from(buckets.values()).sort(
      (a, b) => a.timestamp - b.timestamp
    );
  }

  const liveSnapshot = await goldDb.collection("live_market_quotes").doc("XAUUSD").get();

  if (liveSnapshot.exists) {
    const liveData = liveSnapshot.data();
    const livePrice = Number(liveData?.price);
    const liveTimestamp = Number(liveData?.timestamp);
    const ageMs = Date.now() - liveTimestamp;

    if (
      Number.isFinite(livePrice) &&
      livePrice > 0 &&
      Number.isFinite(liveTimestamp) &&
      ageMs >= 0 &&
      ageMs <= 120000
    ) {
      const liveDate = new Date(liveTimestamp);
      let currentBucketStart: number;

      if (tf === "30M") {
        const interval = 30 * 60 * 1000;
        const istOffset = 5.5 * 60 * 60 * 1000;
        const sessionStart = 3.5 * 60 * 60 * 1000;
        currentBucketStart =
          Math.floor((liveTimestamp + istOffset - sessionStart) / interval) * interval
          - istOffset + sessionStart;
      } else if (tf === "4H") {
        currentBucketStart = get4HBucketStart(liveTimestamp);
      } else if (tf === "1D") {
        currentBucketStart = Date.UTC(
          liveDate.getUTCFullYear(),
          liveDate.getUTCMonth(),
          liveDate.getUTCDate()
        );
      } else if (tf === "1W") {
        currentBucketStart = Date.UTC(
          liveDate.getUTCFullYear(),
          liveDate.getUTCMonth(),
          liveDate.getUTCDate() - ((liveDate.getUTCDay() + 6) % 7)
        );
      } else {
        currentBucketStart = Date.UTC(
          liveDate.getUTCFullYear(),
          liveDate.getUTCMonth(),
          1
        );
      }

      const currentCandle = candles.find(
        c => Number(c.timestamp) === currentBucketStart
      );

      if (currentCandle) {
        currentCandle.close = livePrice;
        currentCandle.high = Math.max(Number(currentCandle.high), livePrice);
        currentCandle.low = Math.min(Number(currentCandle.low), livePrice);
      }
    }
  }
  return NextResponse.json({
    instrument: "XAUUSD Spot",
    timeframe: tf,
    sourceTimeframe: tf === "4H" || tf === "1D" ? "30M" : tf,
    count: candles.length,
    candles,
  });
}
