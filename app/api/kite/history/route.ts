import { NextResponse } from "next/server";
import { KiteConnect } from "kiteconnect";
import { adminDb } from "@/lib/firebase-admin";
import { getCachedAccessToken } from "@/lib/kite/tokenCache";

type Candle = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

type RawCandle = {
  date: Date | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

async function getKite() {
  const settingsDoc = await adminDb.collection("settings").doc("kite").get();

  if (!settingsDoc.exists) {
    throw new Error("Kite settings not found");
  }

  const accessToken = await getCachedAccessToken();

  if (!accessToken) {
    throw new Error("Kite access token not available");
  }

  const kite = new KiteConnect({
    api_key: process.env.KITE_API_KEY!,
  });

  kite.setAccessToken(accessToken);
  return kite;
}

async function fetchHistorical(
  kite: any,
  token: number,
  interval: string,
  from: Date,
  to: Date
): Promise<RawCandle[]> {
  const result = await kite.getHistoricalData(
    token,
    interval as any,
    from,
    to,
    false,
    false
  );

  return (result ?? []) as RawCandle[];
}

function normalizeDaily(data: RawCandle[]): Candle[] {
  return data.map((c) => ({
    time: new Date(c.date).toISOString().substring(0, 10),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
}

function normalizeIntraday(data: RawCandle[]): Candle[] {
  return data.map((c) => ({
    time: new Date(c.date).toISOString(),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
}

function toWeekly(data: Candle[]): Candle[] {
  const groups = new Map<string, Candle[]>();

  for (const candle of data) {
    const date = new Date(candle.time);
    const daysFromMonday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - daysFromMonday);

    const key = date.toISOString().substring(0, 10);

    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(candle);
  }

  return Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, items]) => ({
      time: items[0].time,
      open: items[0].open,
      high: Math.max(...items.map(x => x.high)),
      low: Math.min(...items.map(x => x.low)),
      close: items[items.length - 1].close,
      volume: items.reduce((sum, x) => sum + x.volume, 0),
    }));
}
function toMonthly(data: Candle[]): Candle[] {
  const groups = new Map<string, Candle[]>();

  for (const candle of data) {
    const key = candle.time.substring(0, 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(candle);
  }

  return Array.from(groups.values()).map((items) => ({
    time: items[0].time,
    open: items[0].open,
    high: Math.max(...items.map((x) => x.high)),
    low: Math.min(...items.map((x) => x.low)),
    close: items[items.length - 1].close,
    volume: items.reduce((sum, x) => sum + x.volume, 0),
  }));
}

function getISTParts(value: Date | string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));

  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

function to4Hour(data: RawCandle[]): Candle[] {
  const groups = new Map<string, RawCandle[]>();

  for (const candle of data) {
    const ist = getISTParts(candle.date);
    const minutes = ist.hour * 60 + ist.minute;
    const marketOpen = 9 * 60 + 15;
    const marketClose = 15 * 60 + 30;

    if (minutes < marketOpen || minutes >= marketClose) continue;

    const bucket = Math.floor((minutes - marketOpen) / 240);
    const dateKey = `${ist.year}-${String(ist.month).padStart(2, "0")}-${String(ist.day).padStart(2, "0")}`;
    const key = `${dateKey}-${bucket}`;

    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(candle);
  }

  return Array.from(groups.values()).map((items) => {
    items.sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );

    return {
      time: new Date(items[0].date).toISOString(),
      open: items[0].open,
      high: Math.max(...items.map((x) => x.high)),
      low: Math.min(...items.map((x) => x.low)),
      close: items[items.length - 1].close,
      volume: items.reduce((sum, x) => sum + x.volume, 0),
    };
  });
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const token = Number(searchParams.get("token"));
    const period = (searchParams.get("period") || "D").toUpperCase();

    if (!Number.isFinite(token) || token <= 0) {
      return NextResponse.json(
        { success: false, error: "Valid instrument token is required" },
        { status: 400 }
      );
    }

    const supportedPeriods = ["D", "W", "M", "30M", "4H"];

    if (!supportedPeriods.includes(period)) {
      return NextResponse.json(
        { success: false, error: "Unsupported period", supportedPeriods },
        { status: 400 }
      );
    }

    const kite = await getKite();
    const to = new Date();
    const from = new Date(to);

    if (period === "30M" || period === "4H") {
      from.setMonth(from.getMonth() - 3);

      const raw = await fetchHistorical(
        kite,
        token,
        "30minute",
        from,
        to
      );

      const candles =
        period === "30M" ? normalizeIntraday(raw) : to4Hour(raw);

      return NextResponse.json({
        success: true,
        token,
        period,
        count: candles.length,
        from: from.toISOString(),
        to: to.toISOString(),
        candles,
      });
    }

    from.setFullYear(from.getFullYear() - 2);

    const raw = await fetchHistorical(kite, token, "day", from, to);
    const daily = normalizeDaily(raw);

    let candles: Candle[];

    switch (period) {
      case "W":
        candles = toWeekly(daily);
        break;
      case "M":
        candles = toMonthly(daily);
        break;
      default:
        candles = daily;
    }

    return NextResponse.json({
      success: true,
      token,
      period,
      count: candles.length,
      from: from.toISOString(),
      to: to.toISOString(),
      candles,
    });
  } catch (error: any) {
    console.error("Kite history API error:", error);

    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Historical data fetch failed",
      },
      { status: 500 }
    );
  }
}


