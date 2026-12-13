import { NextResponse } from "next/server";
import { getRealTimeRates, getHistoricalRates } from "dukascopy-node";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Tick = {
  timestamp: number;
  bidPrice: number;
};

export async function GET() {
  try {
    try {
      const live = await getRealTimeRates({
        instrument: "dollaridxusd",
        timeframe: "tick",
        priceType: "bid",
        format: "json",
        last: 1,
      });

      const latest = (live as Tick[])
        .filter(t => Number.isFinite(t.timestamp) && Number.isFinite(t.bidPrice))
        .sort((a, b) => b.timestamp - a.timestamp)[0];

      if (latest) {
        return NextResponse.json({
          instrument: "DXY",
          price: latest.bidPrice,
          timestamp: latest.timestamp,
          status: "LIVE",
          source: "DUKASCOPY_DXY_BID",
        });
      }
    } catch {
      // Continue to historical fallback
    }

    const now = Date.now();
    const windowMs = 12 * 60 * 60 * 1000;

    for (let i = 0; i < 14; i++) {
      const to = now - i * windowMs;
      const from = to - windowMs;

      try {
        const history = await getHistoricalRates({
          instrument: "dollaridxusd",
          dates: {
            from: new Date(from),
            to: new Date(to),
          },
          timeframe: "tick",
          priceType: "bid",
          format: "json",
        });

        const latest = (history as Tick[])
          .filter(t => Number.isFinite(t.timestamp) && Number.isFinite(t.bidPrice))
          .sort((a, b) => b.timestamp - a.timestamp)[0];

        if (latest) {
          return NextResponse.json({
            instrument: "DXY",
            price: latest.bidPrice,
            timestamp: latest.timestamp,
            status: "LAST TICK",
            source: "DUKASCOPY_DXY_HISTORICAL_BID",
          });
        }
      } catch {
        // Try previous window
      }
    }

    return NextResponse.json({
      instrument: "DXY",
      price: null,
      timestamp: null,
      status: "N/A",
      source: "DUKASCOPY_DXY",
    });
  } catch (error) {
    console.error("DXY CMP error:", error);

    return NextResponse.json({
      instrument: "DXY",
      price: null,
      timestamp: null,
      status: "N/A",
      error: "DXY CMP unavailable",
    });
  }
}
