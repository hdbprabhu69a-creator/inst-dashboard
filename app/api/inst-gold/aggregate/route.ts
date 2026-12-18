import { NextRequest, NextResponse } from "next/server";
import { goldDb } from "@/lib/inst-gold/firebase-admin";
import { GOLD_COLLECTIONS, GOLD_START_MS } from "@/lib/inst-gold/schema";

export const runtime = "nodejs";
export const maxDuration = 300;

function bucket(ts: number, tf: "1D" | "1W" | "1M") {
  const d = new Date(ts);
  if (tf === "1D") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (tf === "1M") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

export async function POST(req: NextRequest) {
  const secret = process.env.INST_GOLD_IMPORT_SECRET;
  if (!secret || req.headers.get("x-inst-gold-secret") !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const snap = await goldDb.collection(GOLD_COLLECTIONS["30M"])
    .where("timestamp", ">=", GOLD_START_MS)
    .orderBy("timestamp", "asc").get();

  const source = snap.docs.map(d => d.data());
  const counts: Record<string, number> = {};

  for (const tf of ["1D", "1W", "1M"] as const) {
    const grouped = new Map<number, any>();

    for (const c of source) {
      const key = bucket(c.timestamp, tf);
      const old = grouped.get(key);

      if (!old) {
        grouped.set(key, {
          timestamp: key, open: c.open, high: c.high,
          low: c.low, close: c.close,
          source: "DUKASCOPY", instrument: "XAUUSD",
          timeframe: tf, isComplete: true,
        });
      } else {
        old.high = Math.max(old.high, c.high);
        old.low = Math.min(old.low, c.low);
        old.close = c.close;
      }
    }

    const docs = [...grouped.values()];
    const collection = goldDb.collection(GOLD_COLLECTIONS[tf]);

    for (let i = 0; i < docs.length; i += 400) {
      const batch = goldDb.batch();
      for (const c of docs.slice(i, i + 400)) {
        batch.set(collection.doc(String(c.timestamp)), c, { merge: true });
      }
      await batch.commit();
    }
    counts[tf] = docs.length;
  }

  return NextResponse.json({ success: true, source30MCandles: source.length, generated: counts });
}
