import { NextResponse } from "next/server";
import { goldDb } from "../../../../lib/inst-gold/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const snapshot = await goldDb
      .collection("live_market_quotes")
      .doc("XAUUSD")
      .get();

    if (!snapshot.exists) {
      return NextResponse.json({
        price: null,
        timestamp: null,
        status: "N/A",
        source: "DUKASCOPY_XAUUSD_BID",
      });
    }

    const data = snapshot.data();
    const price = Number(data?.price);
    const timestamp = Number(data?.timestamp);

    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(timestamp)
    ) {
      return NextResponse.json({
        price: null,
        timestamp: null,
        status: "N/A",
        source: "DUKASCOPY_XAUUSD_BID",
      });
    }

    const ageMs = Date.now() - timestamp;
    const status = ageMs >= 0 && ageMs <= 120000
      ? "LIVE"
      : "LAST TICK";

    return NextResponse.json({
      price,
      timestamp,
      status,
      source: "DUKASCOPY_XAUUSD_BID",
    });
  } catch (error) {
    console.error("XAUUSD CMP cache error:", error);

    return NextResponse.json({
      price: null,
      timestamp: null,
      status: "N/A",
      source: "DUKASCOPY_XAUUSD_BID",
    });
  }
}
