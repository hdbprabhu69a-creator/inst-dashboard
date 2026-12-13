import { NextResponse } from "next/server";
import { goldDb } from "@/lib/inst-gold/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const snap = await goldDb
      .collection("live_market_quotes")
      .doc("MCX_GOLDPETAL")
      .get();

    if (!snap.exists) {
      return NextResponse.json({
        success: false,
        source: "FIREBASE_CACHE",
        status: "NO_DATA",
        message: "No MCX quote has been saved by the live worker yet.",
        contracts: [],
      });
    }

    const data = snap.data()!;
    const contracts = Array.isArray(data.contracts)
      ? data.contracts
      : [];

    const ageMs = Date.now() - Number(data.timestamp ?? 0);
    const isFresh = ageMs >= 0 && ageMs <= 120000;

    return NextResponse.json({
      success: true,
      source: "FIREBASE_CACHE",
      instrument: "MCX_GOLDPETAL",
      status: isFresh ? "LIVE_CACHE" : "LAST SAVED QUOTE",
      updatedAt: data.updatedAt ?? null,
      ageSeconds: Number.isFinite(ageMs)
        ? Math.max(0, Math.round(ageMs / 1000))
        : null,
      count: contracts.length,
      contracts,
    });
  } catch (error) {
    console.error("MCX CMP Firebase cache error:", error);

    return NextResponse.json(
      {
        success: false,
        source: "FIREBASE_CACHE",
        message: error instanceof Error
          ? error.message
          : "MCX quote cache unavailable",
        contracts: [],
      },
      { status: 500 }
    );
  }
}
