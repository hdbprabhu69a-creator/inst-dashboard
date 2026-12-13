import { NextResponse } from "next/server";
import { getKiteClient } from "@/lib/kite/client";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const kite = await getKiteClient();
    const instruments = await kite.getInstruments("MCX");

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const contracts = instruments
      .filter((item: any) =>
        item.name === "GOLDPETAL" &&
        item.instrument_type === "FUT" &&
        item.expiry &&
        new Date(item.expiry) >= today
      )
      .sort((a: any, b: any) =>
        new Date(a.expiry).getTime() - new Date(b.expiry).getTime()
      )
      .slice(0, 3)
      .map((item: any) => ({
        instrumentToken: item.instrument_token,
        tradingsymbol: item.tradingsymbol,
        expiry: item.expiry,
        lotSize: item.lot_size,
        tickSize: item.tick_size,
        exchange: "MCX",
      }));

    return NextResponse.json({
      count: contracts.length,
      contracts,
    });
  } catch (error) {
    console.error("MCX instruments error:", error);
    return NextResponse.json(
      { error: "Unable to load MCX contracts" },
      { status: 500 }
    );
  }
}
