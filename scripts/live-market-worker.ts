import { randomUUID } from "node:crypto";
import { getRealTimeRates, getHistoricalRates } from "dukascopy-node";
import { getKiteClient } from "../lib/kite/client";
import { goldDb } from "../lib/inst-gold/firebase-admin";
import { GOLD_START_MS } from "../lib/inst-gold/schema";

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
const XAU_GAP_CHECK_MS = 5 * 60 * 1000;
const XAU_GAP_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
let lastXauGapCheck = 0;
let xauGapRecoveryRunning = false;

function getCandleCollection(instrument: string): string {
  if (instrument === "XAUUSD") return "goldSpot_xauusd_30m";
  return `live_${instrument.toLowerCase()}_30m`;
}

const active = new Map<string, Candle>();
const busy = new Set<string>();
let lastXauQuoteTimestamp = 0;

function bucketTime(timestamp: number, instrument: string) {
  if (instrument === "XAUUSD") {
    const IST_OFFSET = 5.5 * 60 * 60 * 1000;
    const SESSION_START = 3.5 * 60 * 60 * 1000;
    return Math.floor((timestamp + IST_OFFSET - SESSION_START) / INTERVAL) * INTERVAL - IST_OFFSET + SESSION_START;
  }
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

  const bucket = bucketTime(timestamp, instrument);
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

  if (instrument === "XAUUSD") {
    await syncXauHigherTimeframes(price, timestamp);
  }

  console.log(
    `[${instrument}] ${symbol} ${price} ${new Date(bucket).toISOString()}`
  );
}

async function syncXauHigherTimeframes(price: number, timestamp: number) {
  const date = new Date(timestamp);
  const weekStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);

  for (const item of [
    { tf: "1W", start: weekStart, collection: "goldSpot_xauusd_1w" },
    { tf: "1M", start: monthStart, collection: "goldSpot_xauusd_1m" },
  ]) {
    const snap = await goldDb.collection("goldSpot_xauusd_30m").where("timestamp", ">=", item.start).where("timestamp", "<=", timestamp).orderBy("timestamp", "asc").get();
    const rows = snap.docs.map(d => d.data());
    if (!rows.length) continue;
    const candle = {
      instrument: "XAUUSD", symbol: "XAUUSD", timeframe: item.tf,
      timestamp: item.start, open: Number(rows[0].open),
      high: Math.max(price, ...rows.map(c => Number(c.high))),
      low: Math.min(price, ...rows.map(c => Number(c.low))),
      close: price, volume: 0, isComplete: false,
      source: "DUKASCOPY_XAUUSD_BID", updatedAt: new Date().toISOString(),
    };
    await goldDb.collection(item.collection).doc(String(item.start)).set(candle, { merge: true });
  }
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


let mcxGapRecoveryRunning = false;

const MCX_HISTORY_START_MS = Date.UTC(2026, 9, 1);
const MCX_HISTORY_CHUNK_MS = 30 * 24 * 60 * 60 * 1000;

async function recoverMcx30mGaps(): Promise<void> {
  if (mcxGapRecoveryRunning) return;

  mcxGapRecoveryRunning = true;

  try {
    if (!mcxContracts.length) {
      console.log("[MCX RECOVERY] No GOLDPETAL contracts.");
      return;
    }

    const kite = await getKiteClient();
    const completedUntil =
      Math.floor(Date.now() / INTERVAL) * INTERVAL;

    const collection = goldDb.collection("live_mcx_goldpetal_30m");

    console.log("[MCX RECOVERY] Started.");

    for (const contract of mcxContracts) {
      try {
        const historicalRows: Array<{
          timestamp: number;
          open: number;
          high: number;
          low: number;
          close: number;
          volume: number;
        }> = [];

        let cursor = MCX_HISTORY_START_MS;

        while (cursor < completedUntil) {
          const chunkEnd = Math.min(
            cursor + MCX_HISTORY_CHUNK_MS,
            completedUntil
          );

          const raw = await kite.getHistoricalData(
            Number(contract.token),
            "30minute",
            new Date(cursor),
            new Date(chunkEnd - 1),
            false,
            false
          );

          for (const row of raw || []) {
            const timestamp = new Date(row.date).getTime();
            const open = Number(row.open);
            const high = Number(row.high);
            const low = Number(row.low);
            const close = Number(row.close);
            const volume = Number(row.volume ?? 0);

            if (
              !Number.isFinite(timestamp) ||
              timestamp < cursor ||
              timestamp >= chunkEnd ||
              timestamp >= completedUntil ||
              timestamp % INTERVAL !== 0 ||
              ![open, high, low, close].every(
                value => Number.isFinite(value) && value > 0
              ) ||
              high < Math.max(open, close, low) ||
              low > Math.min(open, close, high)
            ) continue;

            historicalRows.push({
              timestamp,
              open,
              high,
              low,
              close,
              volume
            });
          }

          cursor = chunkEnd;
        }

        const uniqueRows = Array.from(
          new Map(
            historicalRows.map(row => [row.timestamp, row])
          ).values()
        ).sort((a, b) => a.timestamp - b.timestamp);

        // Read only this contract's existing candles.
        const existingSnapshot = await collection
          .where("symbol", "==", contract.symbol)
          .get();

        const existing = new Set(
          existingSnapshot.docs
            .map(doc => Number(doc.get("timestamp")))
            .filter(timestamp =>
              timestamp >= MCX_HISTORY_START_MS &&
              timestamp < completedUntil
            )
        );

        const missing = uniqueRows.filter(
          row => !existing.has(row.timestamp)
        );

        // Insert missing records only. Never overwrite.
        for (let i = 0; i < missing.length; i += 400) {
          const batch = goldDb.batch();

          for (const row of missing.slice(i, i + 400)) {
            const docId = `${contract.symbol}_${row.timestamp}`;

            batch.create(collection.doc(docId), {
              instrument: "MCX_GOLDPETAL",
              symbol: contract.symbol,
              market: "MCX",
              timeframe: "30M",
              timestamp: row.timestamp,
              open: row.open,
              high: row.high,
              low: row.low,
              close: row.close,
              volume: row.volume,
              isComplete: true,
              source: "KITE_MCX_HISTORICAL",
              updatedAt: new Date().toISOString()
            });
          }

          await batch.commit();
        }

        console.log(
          `[MCX RECOVERY] ${contract.symbol}: fetched=${uniqueRows.length}, existing=${existing.size}, inserted=${missing.length}`
        );
      } catch (error) {
        console.error(
          `[MCX RECOVERY] ${contract.symbol} failed:`,
          error
        );
      }
    }

    console.log("[MCX RECOVERY] Completed.");
  } catch (error) {
    console.error("[MCX RECOVERY] Failed:", error);
  } finally {
    mcxGapRecoveryRunning = false;
  }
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
async function recoverXau30mGaps(fullHistory = false) {
  if (xauGapRecoveryRunning) return;
  if (!fullHistory && Date.now() - lastXauGapCheck < XAU_GAP_CHECK_MS) return;

  xauGapRecoveryRunning = true;
  lastXauGapCheck = Date.now();

  try {
    const completedUntil = Math.floor(Date.now() / INTERVAL) * INTERVAL;
    const from = fullHistory
      ? GOLD_START_MS
      : Math.max(
          GOLD_START_MS,
          Math.floor((Date.now() - XAU_GAP_LOOKBACK_MS) / INTERVAL) * INTERVAL
        );

    if (from >= completedUntil) return;

    console.log(
      `[XAUUSD RECOVERY] ${fullHistory ? "FULL STARTUP" : "PERIODIC"} recovery started.`,
      new Date(from).toISOString(),
      new Date(completedUntil).toISOString()
    );

    const historicalRows: Array<{
      timestamp: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume?: number;
    }> = [];

    let cursor = from;

    while (cursor < completedUntil) {
      const date = new Date(cursor);
      const nextMonth = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        1
      );
      const chunkEnd = Math.min(nextMonth, completedUntil);

      const result = await getHistoricalRates({
        instrument: "xauusd",
        dates: {
          from: new Date(cursor),
          to: new Date(chunkEnd - 1),
        },
        timeframe: "m30",
        priceType: "bid",
        format: "json",
      });

      const rows = result as typeof historicalRows;

      for (const row of rows) {
        const timestamp = Number(row.timestamp);
        const open = Number(row.open);
        const high = Number(row.high);
        const low = Number(row.low);
        const close = Number(row.close);

        if (
          Number.isFinite(timestamp) &&
          timestamp >= from &&
          timestamp < completedUntil &&
          timestamp % INTERVAL === 0 &&
          [open, high, low, close].every(
            (value) => Number.isFinite(value) && value > 0
          ) &&
          high >= Math.max(open, close, low) &&
          low <= Math.min(open, close, high)
        ) {
          historicalRows.push({
            timestamp,
            open,
            high,
            low,
            close,
            volume: Number(row.volume ?? 0),
          });
        }
      }

      cursor = chunkEnd;
    }

    const uniqueRows = Array.from(
      new Map(historicalRows.map((row) => [row.timestamp, row])).values()
    ).sort((a, b) => a.timestamp - b.timestamp);

    const collection30M = goldDb.collection("goldSpot_xauusd_30m");
    const existingSnapshot = await collection30M
      .where("timestamp", ">=", from)
      .where("timestamp", "<", completedUntil)
      .get();

    const existing = new Set(
      existingSnapshot.docs.map((doc) => Number(doc.get("timestamp")))
    );

    const missing = uniqueRows.filter((row) => !existing.has(row.timestamp));

    for (let i = 0; i < missing.length; i += 200) {
      const batch = goldDb.batch();

      for (const row of missing.slice(i, i + 200)) {
        const timestamp = row.timestamp;

        batch.set(
          collection30M.doc("XAUUSD_" + timestamp),
          {
            instrument: "XAUUSD",
            symbol: "XAUUSD",
            market: "SPOT",
            timeframe: "30M",
            timestamp,
            open: row.open,
            high: row.high,
            low: row.low,
            close: row.close,
            volume: Number(row.volume ?? 0),
            isComplete: true,
            source: "DUKASCOPY_HISTORICAL_BID",
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      }

      await batch.commit();
    }

    console.log(
      `[XAUUSD RECOVERY] 30M checked: ${uniqueRows.length}, missing inserted: ${missing.length}`
    );

    const all30MSnapshot = await collection30M
      .where("timestamp", ">=", GOLD_START_MS)
      .where("timestamp", "<", completedUntil)
      .orderBy("timestamp", "asc")
      .get();

    const candles30M = all30MSnapshot.docs
      .map((doc) => doc.data())
      .filter((row) =>
        [row.open, row.high, row.low, row.close].every(
          (value) => Number.isFinite(Number(value)) && Number(value) > 0
        )
      )
      .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));

    const FOUR_HOURS = 4 * 60 * 60 * 1000;
    const IST_OFFSET = 5.5 * 60 * 60 * 1000;
    const SESSION_START = 3.5 * 60 * 60 * 1000;
    const DAY = 24 * 60 * 60 * 1000;

    const bucketStart = (timestamp: number, timeframe: string): number => {
      const date = new Date(timestamp);

      if (timeframe === "4H") {
        const shifted = timestamp + IST_OFFSET - SESSION_START;
        return (
          Math.floor(shifted / FOUR_HOURS) * FOUR_HOURS +
          SESSION_START -
          IST_OFFSET
        );
      }

      if (timeframe === "1D") {
        return Date.UTC(
          date.getUTCFullYear(),
          date.getUTCMonth(),
          date.getUTCDate()
        );
      }

      if (timeframe === "1W") {
        const mondayOffset = (date.getUTCDay() + 6) % 7;
        return Date.UTC(
          date.getUTCFullYear(),
          date.getUTCMonth(),
          date.getUTCDate() - mondayOffset
        );
      }

      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    };

    const bucketEnd = (start: number, timeframe: string): number => {
      const date = new Date(start);

      if (timeframe === "4H") return start + FOUR_HOURS;
      if (timeframe === "1D") return start + DAY;
      if (timeframe === "1W") return start + 7 * DAY;

      return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        1
      );
    };

    for (const timeframe of ["4H", "1D", "1W", "1M"]) {
      const grouped = new Map<number, typeof candles30M>();

      for (const row of candles30M) {
        const start = bucketStart(Number(row.timestamp), timeframe);
        const group = grouped.get(start) ?? [];
        group.push(row);
        grouped.set(start, group);
      }

      const collectionName =
        "goldSpot_xauusd_" + timeframe.toLowerCase().replace("h", "h");

      const targetCollection = goldDb.collection(collectionName);
      const aggregated = Array.from(grouped.entries())
        .filter(([start]) => bucketEnd(start, timeframe) <= Date.now())
        .map(([start, rows]) => {
          rows.sort((a, b) => Number(a.timestamp) - Number(b.timestamp));

          return {
            instrument: "XAUUSD",
            symbol: "XAUUSD",
            market: "SPOT",
            timeframe,
            timestamp: start,
            open: Number(rows[0].open),
            high: Math.max(...rows.map((row) => Number(row.high))),
            low: Math.min(...rows.map((row) => Number(row.low))),
            close: Number(rows[rows.length - 1].close),
            volume: rows.reduce(
              (sum, row) => sum + Number(row.volume ?? 0),
              0
            ),
            isComplete: true,
            source: "DUKASCOPY_HISTORICAL_BID",
            updatedAt: new Date().toISOString(),
          };
        });

      for (let i = 0; i < aggregated.length; i += 200) {
        const batch = goldDb.batch();

        for (const candle of aggregated.slice(i, i + 200)) {
          batch.set(
            targetCollection.doc(String(candle.timestamp)),
            candle,
            { merge: true }
          );
        }

        await batch.commit();
      }

      console.log(
        `[XAUUSD RECOVERY] ${timeframe}: ${aggregated.length} completed candles synchronized.`
      );
    }

    console.log("[XAUUSD RECOVERY] All timeframes completed.");
  } catch (error) {
    console.error("[XAUUSD RECOVERY] Failed:", error);
  } finally {
    xauGapRecoveryRunning = false;
  }
}async function cycle() {
  if (busy.has("cycle")) return;
  busy.add("cycle");

  try {
    await Promise.all([
      fetchDukascopy("xauusd", "XAUUSD"),
      fetchDukascopy("dollaridxusd", "DXY"),
      fetchMcx(),
    ]);

    await finalizeExpiredCandles();
    await recoverXau30mGaps();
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

    console.log("[XAUUSD] Starting full historical recovery...");
    await recoverXau30mGaps(true);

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















