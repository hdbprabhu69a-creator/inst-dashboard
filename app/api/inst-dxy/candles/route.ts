import { NextRequest, NextResponse } from "next/server";
import { goldDb } from "@/lib/inst-gold/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DXY_COLLECTIONS = {
  "4H": "dxy_dukascopy_4h",
  "1D": "dxy_dukascopy_1d",
  "1W": "dxy_dukascopy_1w",
  "1M": "dxy_dukascopy_1m",
} as const;

type DxyTimeframe = keyof typeof DXY_COLLECTIONS;

export async function GET(req: NextRequest) {
  try {
    const requestedTf = req.nextUrl.searchParams.get("timeframe") || "4H";

    if (!Object.hasOwn(DXY_COLLECTIONS, requestedTf)) {
      return NextResponse.json(
        { error: "Invalid timeframe. Use 4H, 1D, 1W or 1M." },
        { status: 400 }
      );
    }

    const tf = requestedTf as DxyTimeframe;

    const fromParam = req.nextUrl.searchParams.get("from");
    const toParam = req.nextUrl.searchParams.get("to");

    const from = fromParam === null ? 0 : Number(fromParam);
    const to = toParam === null ? Date.now() : Number(toParam);

    if (
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      from < 0 ||
      to < from
    ) {
      return NextResponse.json(
        { error: "Invalid date range" },
        { status: 400 }
      );
    }

    let query = goldDb
      .collection(DXY_COLLECTIONS[tf])
      .where("timestamp", ">=", from)
      .where("timestamp", "<=", to)
      .orderBy("timestamp", "asc")
      .limit(5000);

    const snap = await query.get();

    const candles = snap.docs.map(doc => {
      const data = doc.data();

      return {
        timestamp: Number(data.timestamp),
        open: Number(data.open),
        high: Number(data.high),
        low: Number(data.low),
        close: Number(data.close),
        isComplete: data.isComplete ?? null,
      };
    });

    return NextResponse.json({
      instrument: "DXY",
      market: "INDEX",
      source: "DUKASCOPY",
      timeframe: tf,
      collection: DXY_COLLECTIONS[tf],
      count: candles.length,
      candles,
    });
  } catch (error) {
    console.error("DXY candles API error:", error);

    return NextResponse.json(
      {
        error: error instanceof Error
          ? error.message
          : "DXY candles unavailable",
      },
      { status: 500 }
    );
  }
}
