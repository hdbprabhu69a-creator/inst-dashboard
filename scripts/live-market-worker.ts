import { randomUUID } from "node:crypto";
import { getRealTimeRates, getHistoricalRates } from "dukascopy-node";
import { getKiteClient } from "../lib/kite/client";
import { goldDb } from "../lib/inst-gold/firebase-admin";

type Tick = {
  timestamp: number;
  bidPrice: number;
};

type Candle = {
  instrument: string;
  symbol: string;
  timeframe: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
  source: string;
  updatedAt: string;
};

const INTERVAL = 30 * 60 * 1000;
const POLL_MS = 5000;

function getCandleCollection(instrument: string): string {
  if (instrument === "XAUUSD") return "goldSpot_xauusd_30m";
  return `live_${instrument.toLowerCase()}_30m`;
}

const active = new Map<string, Candle>();
const busy = new Set<string>();
let lastXauQuoteTimestamp = 0;

function bucketTime(timestamp: number) {
  return Math.floor(timestamp / INTERVAL) * INTERVAL;
}

async function saveTick(
  instrument: string,
  symbol: string,
  price: number,
  timestamp: number,
  volume: number,
  source: string
) {
  if (!Number.isFinite(price) || price <= 0) return;

  const bucket = bucketTime(timestamp);
  const key = `${instrument}_${symbol}_${bucket}`;
  const previous = active.get(key);

  if (previous && previous.isComplete) return;

  if (!previous) {
    const candle: Candle = {
      instrument,
      symbol,
      timeframe: "30M",
      timestamp: bucket,
      open: price,
      high: price,
      low: price,
      close: price,
      volume,
      isComplete: false,
      source,
      updatedAt: new Date().toISOString(),
    };

    active.set(key, candle);
  } else {
    previous.high = Math.max(previous.high, price);
    previous.low = Math.min(previous.low, price);
    previous.close = price;
    previous.volume = Math.max(previous.volume, volume);
    previous.updatedAt = new Date().toISOString();
  }

  const candle = active.get(key)!;
  const collection = getCandleCollection(instrument);
  const docId = `${symbol}_${bucket}`;

  await goldDb.collection(collection).doc(docId).set(candle, {
    merge: true,
  });

  console.log(
    `[${instrument}] ${symbol} ${price} ${new Date(bucket).toISOString()}`
  );
}

async function finalizeExpiredCandles() {
  const now = Date.now();

  for (const [key, candle] of active.entries()) {
    if (now < candle.timestamp + INTERVAL) continue;

    candle.isComplete = true;
    candle.updatedAt = new Date().toISOString();

    const collection = getCandleCollection(candle.instrument);
    const docId = `${candle.symbol}_${candle.timestamp}`;

    await goldDb.collection(collection).doc(docId).set(candle, {
      merge: true,
    });

    active.delete(key);
    console.log(`[FINALIZED] ${candle.instrument} ${candle.symbol}`);
  }
}

async function fetchDukascopy(
  instrument: "xauusd" | "dollaridxusd",
  name: "XAUUSD" | "DXY"
) {
  try {
    const result = await getRealTimeRates({
      instrument,
      timeframe: "tick",
      priceType: "bid",
      format: "json",
      last: 1,
    });

    const ticks = (result as Tick[])
      .filter(
        (item) =>
          Number.isFinite(item.timestamp) &&
          Number.isFinite(item.bidPrice) &&
          item.bidPrice > 0
      )
      .sort((a, b) => b.timestamp - a.timestamp);

    const latest = ticks[0];
    if (!latest) return;

    if (name === "XAUUSD" && latest.timestamp > lastXauQuoteTimestamp) {
      await goldDb
        .collection("live_market_quotes")
        .doc("XAUUSD")
        .set({
          instrument: "XAUUSD",
          price: latest.bidPrice,
          timestamp: latest.timestamp,
          status: "LIVE",
          source: "DUKASCOPY_XAUUSD_BID",
          updatedAt: new Date().toISOString(),
        }, { merge: true });

      lastXauQuoteTimestamp = latest.timestamp;
      console.log("[XAUUSD CACHE UPDATED]", latest.bidPrice);
    }

    await saveTick(
      name,
      name,
      latest.bidPrice,
      latest.timestamp,
      0,
      "DUKASCOPY_BID"
    );
  } catch (error) {
    console.error(`[${name}] live fetch error:`, error);
  }
}

async function restoreXauHistoricalCache(): Promise<void> {
  try {
    const cacheRef = goldDb
      .collection("live_market_quotes")
      .doc("XAUUSD");

    const existing = await cacheRef.get();
    const existingTimestamp = Number(existing.data()?.timestamp ?? 0);

    if (existingTimestamp > 0) {
      lastXauQuoteTimestamp = existingTimestamp;
      console.log("[XAUUSD CACHE EXISTS]", existing.data()?.price);
      return;
    }

    const now = Date.now();
    const windowMs = 12 * 60 * 60 * 1000;

    for (let i = 0; i < 6; i++) {
      const to = now - i * windowMs;
      const from = to - windowMs;

      try {
        const result = await getHistoricalRates({
          instrument: "xauusd",
          dates: {
            from: new Date(from),
            to: new Date(to),
          },
          timeframe: "tick",
          priceType: "bid",
          format: "json",
        });

        const latest = (result as Tick[])
          .filter(
            (item) =>
              Number.isFinite(item.timestamp) &&
              Number.isFinite(item.bidPrice) &&
              item.bidPrice > 0
          )
          .sort((a, b) => b.timestamp - a.timestamp)[0];

        if (!latest) continue;

        await cacheRef.set({
          instrument: "XAUUSD",
          price: latest.bidPrice,
          timestamp: latest.timestamp,
          status: "LAST TICK",
          source: "DUKASCOPY_XAUUSD_HISTORICAL_BID",
          updatedAt: new Date().toISOString(),
        }, { merge: true });

        lastXauQuoteTimestamp = latest.timestamp;

        console.log(
          "[XAUUSD HISTORICAL CACHE RESTORED]",
          latest.bidPrice,
          new Date(latest.timestamp).toISOString()
        );
        return;
      } catch (error) {
        console.error(`[XAUUSD] Historical window ${i + 1} failed:`, error);
      }
    }

    console.error("[XAUUSD] No historical Spot Bid tick found in the last 72 hours.");
  } catch (error) {
    console.error("[XAUUSD] Historical cache recovery failed:", error);
  }
}
let mcxContracts: Array<{
  symbol: string;
  token: string;
  expiry: string;
  lotSize: number;
  tickSize: number;
}> = [];

let lastContractRefresh = 0;
let nextMcxPollAt = 0;
let mcxBackoffMs = 30000;
const MCX_MIN_POLL_MS = 60000;
const MCX_MAX_BACKOFF_MS = 300000;

async function refreshMcxContracts() {
  if (Date.now() - lastContractRefresh < 60 * 60 * 1000) return;

  const kite = await getKiteClient();
  const instruments = await kite.getInstruments("MCX");

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  mcxContracts = instruments
    .filter((item: any) => {
      if (
        item.name !== "GOLDPETAL" ||
        item.instrument_type !== "FUT" ||
        !item.expiry
      ) return false;

      return new Date(item.expiry).toISOString().slice(0, 10) >= today;
    })
    .sort(
      (a: any, b: any) =>
        new Date(a.expiry).getTime() - new Date(b.expiry).getTime()
    )
    .slice(0, 3)
    .map((item: any) => ({
      symbol: item.tradingsymbol,
      token: String(item.instrument_token),
      expiry: new Date(item.expiry).toISOString().slice(0, 10),
      lotSize: Number(item.lot_size ?? 0),
      tickSize: Number(item.tick_size ?? 0),
    }));

  lastContractRefresh = Date.now();
  console.log("[MCX] contracts:", mcxContracts);
}

function isMcxMarketOpen(): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  const weekday = values.weekday;
  const minutes =
    Number(values.hour) * 60 + Number(values.minute);

  const isWeekday = ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday);

  // MCX regular session: 09:00 to 23:55 IST.
  return isWeekday && minutes >= 540 && minutes < 1435;
}
async function fetchMcx() {
  if (!isMcxMarketOpen()) return;
  if (Date.now() < nextMcxPollAt) return;

  nextMcxPollAt = Date.now() + MCX_MIN_POLL_MS;

  try {
    await refreshMcxContracts();
    if (!mcxContracts.length) return;

    const kite = await getKiteClient();
    const symbols = mcxContracts.map((item) => `MCX:${item.symbol}`);
    const quotes = await kite.getQuote(symbols);
    mcxBackoffMs = MCX_MIN_POLL_MS;
    nextMcxPollAt = Date.now() + MCX_MIN_POLL_MS;

    const cachedContracts = mcxContracts
      .map((contract) => {
        const quote = quotes[`MCX:${contract.symbol}`];
        if (!quote || !Number.isFinite(quote.last_price)) return null;

        return {
          instrumentToken: contract.token,
          tradingSymbol: contract.symbol,
          expiry: contract.expiry,
          lotSize: contract.lotSize,
          tickSize: contract.tickSize,
          exchange: "MCX",
          cmp: Number(quote.last_price),
          open: quote.ohlc?.open ?? null,
          high: quote.ohlc?.high ?? null,
          low: quote.ohlc?.low ?? null,
          close: quote.ohlc?.close ?? null,
          volume: Number(quote.volume ?? 0),
          averagePrice: quote.average_price ?? null,
          lastTradeTime: quote.last_trade_time ?? null,
          timestamp: quote.timestamp ?? null,
          status: "LIVE",
        };
      })
      .filter(Boolean);

    if (cachedContracts.length > 0) {
      await goldDb
        .collection("live_market_quotes")
        .doc("MCX_GOLDPETAL")
        .set({
          instrument: "MCX_GOLDPETAL",
          source: "KITE_MCX",
          updatedAt: new Date().toISOString(),
          timestamp: Date.now(),
          contracts: cachedContracts,
        });
    }

    for (const contract of mcxContracts) {
      const quote = quotes[`MCX:${contract.symbol}`];
      if (!quote || !Number.isFinite(quote.last_price)) continue;

      const tradeTime = quote.last_trade_time
        ? new Date(quote.last_trade_time).getTime()
        : Date.now();

      await saveTick(
        "MCX_GOLDPETAL",
        contract.symbol,
        Number(quote.last_price),
        tradeTime,
        Number(quote.volume ?? 0),
        "KITE_MCX"
      );
    }
  } catch (error) {
    nextMcxPollAt = Date.now() + mcxBackoffMs;
    mcxBackoffMs = Math.min(
      mcxBackoffMs * 2,
      MCX_MAX_BACKOFF_MS
    );

    console.error(
      "[MCX] live fetch error. Next retry:",
      Math.round((nextMcxPollAt - Date.now()) / 1000),
      "seconds",
      error
    );
  }
}


const WORKER_ID = `${process.pid}_${randomUUID()}`;
const WORKER_LEASE_MS = 60000;
const WORKER_LEASE_REF = goldDb
  .collection("live_worker_locks")
  .doc("live-market-worker");

let leaseTimer: ReturnType<typeof setInterval> | undefined;

async function acquireWorkerLease(): Promise<boolean> {
  return goldDb.runTransaction(async (tx) => {
    const snap = await tx.get(WORKER_LEASE_REF);
    const data = snap.data();

    if (
      data?.owner &&
      data.owner !== WORKER_ID &&
      Number(data.leaseUntil ?? 0) > Date.now()
    ) {
      return false;
    }

    tx.set(WORKER_LEASE_REF, {
      owner: WORKER_ID,
      leaseUntil: Date.now() + WORKER_LEASE_MS,
      updatedAt: new Date().toISOString(),
    });

    return true;
  });
}

async function renewWorkerLease(): Promise<void> {
  const renewed = await goldDb.runTransaction(async (tx) => {
    const snap = await tx.get(WORKER_LEASE_REF);
    if (snap.data()?.owner !== WORKER_ID) return false;

    tx.set(WORKER_LEASE_REF, {
      owner: WORKER_ID,
      leaseUntil: Date.now() + WORKER_LEASE_MS,
      updatedAt: new Date().toISOString(),
    }, { merge: true });

    return true;
  });

  if (!renewed) {
    console.error("[WORKER] Lease lost. Stopping worker.");
    process.exit(1);
  }
}

async function releaseWorkerLease(): Promise<void> {
  if (leaseTimer) clearInterval(leaseTimer);

  await goldDb.runTransaction(async (tx) => {
    const snap = await tx.get(WORKER_LEASE_REF);
    if (snap.data()?.owner === WORKER_ID) {
      tx.delete(WORKER_LEASE_REF);
    }
  });
}

async function restoreActiveCandles(
  instrument: string,
  symbol?: string
): Promise<void> {
  const collection = getCandleCollection(instrument);
  let query: FirebaseFirestore.Query = goldDb
    .collection(collection)
    .where("isComplete", "==", false);

  if (symbol) {
    query = query.where("symbol", "==", symbol);
  }

  const snap = await query.get();
  const now = Date.now();

  for (const doc of snap.docs) {
    const candle = doc.data() as Candle;
    const key = `${candle.instrument}_${candle.symbol}_${candle.timestamp}`;

    if (candle.timestamp + INTERVAL <= now) {
      candle.isComplete = true;
      candle.updatedAt = new Date().toISOString();

      await doc.ref.set(candle, { merge: true });
      console.log(`[RECOVERY FINALIZED] ${key}`);
      continue;
    }

    active.set(key, candle);
    console.log(`[RECOVERY RESTORED] ${key}`);
  }
}
async function cycle() {
  if (busy.has("cycle")) return;
  busy.add("cycle");

  try {
    await Promise.all([
      fetchDukascopy("xauusd", "XAUUSD"),
      fetchDukascopy("dollaridxusd", "DXY"),
      fetchMcx(),
    ]);

    await finalizeExpiredCandles();
  } finally {
    busy.delete("cycle");
  }
}

async function main() {
  console.log("Starting Local Live Market Worker...");
  console.log("Polling interval:", POLL_MS, "ms");

  const acquired = await acquireWorkerLease();

  if (!acquired) {
    console.error("[WORKER] Another live-market worker owns the lease. Exiting.");
    return;
  }

  leaseTimer = setInterval(() => {
    void renewWorkerLease().catch((error) => {
      console.error("[WORKER] Lease renewal failed:", error);
      process.exit(1);
    });
  }, 20000);

  try {
    await restoreXauHistoricalCache();

    await Promise.all([
      restoreActiveCandles("XAUUSD"),
      restoreActiveCandles("DXY"),
    ]);

    if (isMcxMarketOpen()) {
      try {
        await refreshMcxContracts();

        for (const contract of mcxContracts) {
          await restoreActiveCandles("MCX_GOLDPETAL", contract.symbol);
        }
      } catch (error) {
        console.error("[MCX] Startup recovery deferred:", error);
      }
    } else {
      console.log("[MCX] Market closed. Startup recovery deferred.");
    }

    await cycle();

    setInterval(() => {
      void cycle();
    }, POLL_MS);
  } catch (error) {
    await releaseWorkerLease();
    throw error;
  }
}

process.once("SIGINT", () => {
  void releaseWorkerLease().finally(() => process.exit(0));
});

process.once("SIGTERM", () => {
  void releaseWorkerLease().finally(() => process.exit(0));
});

main().catch((error) => {
  console.error("Live Market Worker startup failed:", error);
  process.exitCode = 1;
});











