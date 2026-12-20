"use client";

import { useEffect, useRef, useState } from "react";

type Timeframe = "30M" | "4H" | "1D" | "1W" | "1M";

type McxContract = {
  instrumentToken: string | number;
  tradingSymbol: string;
  expiry: string;
  cmp: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number | null;
  volume?: number | null;
  status: string;
};

type CmpData = {
  price: number | null;
  timestamp: number | null;
  status: string;
};
type Candle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

type SectorStock = {
  symbol: string;
  sector: string;
  instrumentToken: number | string;
  cmp?: number | null;
  liveCmp?: number | null;
  updatedAt?: string;
};

type KiteHistoryCandle = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
};

function mapKiteCandles(data: KiteHistoryCandle[]): Candle[] {
  return (data || [])
    .map(c => ({
      timestamp: new Date(c.time).getTime(),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
    }))
    .filter(c =>
      [c.timestamp, c.open, c.high, c.low, c.close].every(Number.isFinite)
    )
    .sort((a, b) => a.timestamp - b.timestamp);
}

const LEVELS = [23.6, 38.2, 50, 61.8, 78.6];

const TIMEFRAMES: Timeframe[] = ["30M", "4H", "1D", "1W", "1M"];
type SwingPivot = {
  index: number;
  type: "H" | "L";
  close: number;
};

function buildSwingLabels(candles: Candle[]): Map<number, string> {
  const labels = new Map<number, string>();

  const sorted = [...candles].sort(
    (a, b) => a.timestamp - b.timestamp
  );

  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1];
    const current = sorted[i];

    const highLabel =
      current.high > previous.high ? "HH" :
      current.high < previous.high ? "LH" : "";

    const lowLabel =
      current.low > previous.low ? "HL" :
      current.low < previous.low ? "LL" : "";

    const structure = [highLabel, lowLabel]
      .filter(Boolean)
      .join(" ");

    if (structure) {
      labels.set(current.timestamp, structure);
    }
  }

  return labels;
}

export default function InstGoldPage() {
  const [instrument, setInstrument] = useState<"XAUUSD" | "DXY" | "MCX" | "SECTOR">("XAUUSD");
  const [sectorStocks, setSectorStocks] = useState<SectorStock[]>([]);
  const [selectedSector, setSelectedSector] = useState("");
  const [selectedStockSymbol, setSelectedStockSymbol] = useState("");
  const [mcxContracts, setMcxContracts] = useState<McxContract[]>([]);
  const [selectedMcxToken, setSelectedMcxToken] = useState<string>("");
  const [instrumentMenuOpen, setInstrumentMenuOpen] = useState(false);
  const [timeframe, setTimeframe] = useState<Timeframe>("30M");
  const [showSwing, setShowSwing] = useState(false);
  const [swingCandles, setSwingCandles] = useState<Candle[]>([]);
  const [pivotCandles, setPivotCandles] = useState<Candle[]>([]);
  const [pivotLoading, setPivotLoading] = useState(false);
  const [swingLoading, setSwingLoading] = useState(false);
  const [swingError, setSwingError] = useState("");
  const [fromDate, setFromDate] = useState(() => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());

    const get = (type: string) =>
      parts.find(p => p.type === type)?.value || "";

    return `${get("year")}-${get("month")}-${get("day")}`;
  });
  const [toDate, setToDate] = useState(() => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());

    const get = (type: string) =>
      parts.find(p => p.type === type)?.value || "";

    return `${get("year")}-${get("month")}-${get("day")}`;
  });
  const [candles, setCandles] = useState<Candle[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [cmp, setCmp] = useState<CmpData>({
    price: null,
    timestamp: null,
    status: "LOADING",
  });


  const sectorOptions = Array.from(
    new Set(sectorStocks.map(stock => stock.sector).filter(Boolean))
  ).sort();

  const filteredSectorStocks = sectorStocks
    .filter(stock => stock.sector === selectedSector)
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  const selectedStock = sectorStocks.find(
    stock => stock.symbol === selectedStockSymbol &&
      stock.sector === selectedSector
  );

  const fromDateRef = useRef<HTMLInputElement>(null);
  const toDateRef = useRef<HTMLInputElement>(null);

  const formatDateDisplay = (date: string) => {
    if (!date) return "";
    const [year, month, day] = date.split("-");
    return `${day}/${month}/${year.slice(-2)}`;
  };

  useEffect(() => {
    let active = true;

    async function loadSectorStocks() {
      try {
        const response = await fetch("/api/swing-fib/stocks", {
          cache: "no-store",
        });

        if (!response.ok) {
          throw new Error(`Stock API Error: ${response.status}`);
        }

        const result = await response.json();

        const stocks: SectorStock[] = Array.isArray(result.stocks)
          ? result.stocks.filter((stock: SectorStock) =>
              Boolean(stock.symbol) &&
              Boolean(stock.sector) &&
              Number.isFinite(Number(stock.instrumentToken))
            )
          : [];

        if (!active) return;

        setSectorStocks(stocks);

        const sectors = Array.from(
          new Set(stocks.map(stock => stock.sector))
        ).sort();

        if (sectors.length) {
          const firstSector = sectors[0];

          setSelectedSector(current =>
            sectors.includes(current) ? current : firstSector
          );

          const firstStock = stocks.find(
            stock => stock.sector === firstSector
          );

          if (firstStock) {
            setSelectedStockSymbol(current =>
              stocks.some(stock =>
                stock.sector === firstSector &&
                stock.symbol === current
              )
                ? current
                : firstStock.symbol
            );
          }
        }
      } catch (error) {
        console.error("Sector stock loading failed:", error);
      }
    }

    loadSectorStocks();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    async function loadCandles() {
      if (!fromDate || !toDate || fromDate > toDate) {
        setCandles([]);
        setError("Invalid date range");
        return;
      }

      setLoading(true);
      setError("");
      try {
        const selectedFrom = new Date(`${fromDate}T00:00:00+05:30`);
        let from = selectedFrom.getTime();

        if (timeframe === "1W") {
          const day = selectedFrom.getUTCDay();
          const daysFromMonday = (day + 6) % 7;
          from = Date.UTC(
            selectedFrom.getUTCFullYear(),
            selectedFrom.getUTCMonth(),
            selectedFrom.getUTCDate() - daysFromMonday
          );
        } else if (timeframe === "1M") {
          from = Date.UTC(
            selectedFrom.getUTCFullYear(),
            selectedFrom.getUTCMonth(),
            1
          );
        }
        const to = new Date(`${toDate}T00:00:00+05:30`).getTime() + (timeframe === "30M" ? 27 : 24) * 60 * 60 * 1000;

        if (instrument === "SECTOR") {
          if (!selectedStock?.instrumentToken) {
            if (active) {
              setCandles([]);
              setLoading(false);
            }
            return;
          }

          const historyPeriod =
            timeframe === "1D" ? "D" :
            timeframe === "1W" ? "W" :
            timeframe === "1M" ? "M" : timeframe;

          const historyUrl =
            `/api/kite/history?token=${encodeURIComponent(String(selectedStock.instrumentToken))}&period=${historyPeriod}`;

          const response = await fetch(historyUrl, {
            cache: "no-store",
          });

          if (!response.ok) {
            throw new Error(`Kite History API Error: ${response.status}`);
          }

          const result = await response.json();

          if (result.error || result.success === false) {
            throw new Error(result.error || "Stock history unavailable");
          }

          const valid = mapKiteCandles(result.candles || [])
            .filter(c =>
              c.timestamp >= from && c.timestamp <= to
            );

          if (active) setCandles(valid);
          return;
        }

        if (instrument === "MCX" && !selectedMcxToken) {
          if (active) setLoading(false);
          return;
        }
        const candleUrl = instrument === "MCX"
          ? `/api/inst-mcx/candles?instrumentToken=${encodeURIComponent(selectedMcxToken)}&timeframe=${timeframe}&from=${from}&to=${to}`
          : `/api/inst-${instrument === "DXY" ? "dxy" : "gold"}/candles?timeframe=${timeframe}&from=${from}&to=${to}`;
        const response = await fetch(candleUrl, { cache: "no-store" });

        if (!response.ok) {
          throw new Error(`API Error: ${response.status}`);
        }

        const result = await response.json();
        if (result.error) throw new Error(result.error);

        if (active) {
          const valid = (result.candles || [])
            .filter((c: Candle) =>
              [c.timestamp, c.open, c.high, c.low, c.close].every(Number.isFinite)
            )
            .sort((a: Candle, b: Candle) => a.timestamp - b.timestamp);

          setCandles(valid);
        }
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : "Data loading failed");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    loadCandles();
    const timer = (instrument === "XAUUSD" || instrument === "MCX") && (timeframe === "30M" || timeframe === "4H" || timeframe === "1D" || timeframe === "1W" || timeframe === "1M") ? window.setInterval(loadCandles, 5000) : undefined;

    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
    };
  }, [instrument, timeframe, fromDate, toDate, selectedMcxToken, selectedStockSymbol, selectedSector]);

  useEffect(() => {
    let active = true;

    async function loadCmp() {
      try {
        if (instrument === "SECTOR") {
          const stock = sectorStocks.find(
            item =>
              item.symbol === selectedStockSymbol &&
              item.sector === selectedSector
          );

          const price = Number(stock?.liveCmp ?? stock?.cmp);

          if (active) {
            setCmp({
              price: Number.isFinite(price) && price > 0 ? price : null,
              timestamp: stock?.updatedAt
                ? new Date(stock.updatedAt).getTime()
                : Date.now(),
              status: stock ? "STOCK DATA" : "N/A",
            });
          }
          return;
        }

        if (instrument === "MCX") {
          const response = await fetch("/api/inst-mcx/cmp", { cache: "no-store" });
          if (!response.ok) throw new Error("MCX CMP unavailable");
          const result = await response.json();
          const contracts: McxContract[] = Array.isArray(result.contracts) ? result.contracts : [];
          if (active) {
            setMcxContracts(contracts);
            const selected = contracts.find(c => String(c.instrumentToken) === selectedMcxToken) || contracts[0];
            const nextToken = selected ? String(selected.instrumentToken) : "";
            setSelectedMcxToken(nextToken);
            setCmp({
              price: selected?.cmp != null && Number.isFinite(Number(selected.cmp)) ? Number(selected.cmp) : null,
              timestamp: Number.isFinite(result.timestamp)
                ? Number(result.timestamp)
                : result.updatedAt ? new Date(result.updatedAt).getTime() : null,
              status: selected?.status || "N/A",
            });
          }
          return;
        }

        const response = await fetch(`/api/inst-${instrument === "DXY" ? "dxy" : "gold"}/cmp`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("CMP unavailable");
        const result = await response.json();
        if (active) {
          setCmp({
            price: Number.isFinite(result.price) ? result.price : null,
            timestamp: Number.isFinite(result.timestamp) ? result.timestamp : null,
            status: result.status || "N/A",
          });
        }
      } catch {
        if (active) {
          if (instrument === "MCX") setMcxContracts([]);
          setCmp({ price: null, timestamp: null, status: "N/A" });
        }
      }
    }

    loadCmp();
    const timer = window.setInterval(loadCmp, instrument === "DXY" ? 30000 : 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [instrument, selectedMcxToken, selectedStockSymbol, selectedSector]);

  // Load MCX contracts independently so they appear in the dropdown.
  useEffect(() => {
    let active = true;
    async function loadMcxContracts() {
      try {
        const response = await fetch("/api/inst-mcx/cmp", { cache: "no-store" });
        if (!response.ok) throw new Error("MCX contracts unavailable");
        const result = await response.json();
        const contracts: McxContract[] = Array.isArray(result.contracts) ? result.contracts : [];
        if (active) {
          setMcxContracts(contracts);
          setSelectedMcxToken(current => contracts.some(c => String(c.instrumentToken) === current)
            ? current
            : contracts[0] ? String(contracts[0].instrumentToken) : "");
        }
      } catch {
        if (active) setMcxContracts([]);
      }
    }
    loadMcxContracts();
    const timer = window.setInterval(loadMcxContracts, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  useEffect(() => {

    if (!showSwing) return;

    let active = true;

    async function loadSwingData() {
      setSwingLoading(true);
      setSwingError("");

      try {
        const to = Date.now() + 24 * 60 * 60 * 1000;
        const from = to - 366 * 24 * 60 * 60 * 1000;

        if (instrument === "MCX" && !selectedMcxToken) return;
        if (instrument === "SECTOR" && !selectedStock?.instrumentToken) return;
        const swingUrl = instrument === "MCX"
          ? `/api/inst-mcx/candles?instrumentToken=${encodeURIComponent(selectedMcxToken)}&timeframe=1D&from=${from}&to=${to}`
          : instrument === "SECTOR"
            ? `/api/kite/history?token=${encodeURIComponent(String(selectedStock?.instrumentToken ?? ""))}&period=D`
            : `/api/inst-${instrument === "DXY" ? "dxy" : "gold"}/candles?timeframe=1D&from=${from}&to=${to}`;
        const response = await fetch(swingUrl, { cache: "no-store" });

        if (!response.ok) throw new Error(`API Error: ${response.status}`);

        const result = await response.json();
        if (result.error) throw new Error(result.error);

        const valid = instrument === "SECTOR"
          ? mapKiteCandles(result.candles || [])
          : (result.candles || [])
              .filter((c: Candle) =>
                [c.timestamp, c.high, c.low, c.close].every(Number.isFinite)
              )
              .sort((a: Candle, b: Candle) => a.timestamp - b.timestamp);

        if (active) setSwingCandles(valid);
      } catch (e) {
        if (active) {
          setSwingError(e instanceof Error ? e.message : "Swing data loading failed");
        }
      } finally {
        if (active) setSwingLoading(false);
      }
    }

    loadSwingData();

    return () => { active = false; };
  }, [showSwing, instrument, selectedMcxToken, selectedStockSymbol, selectedSector]);

  // Load independent XAUUSD Spot daily history for D/W/M pivot calculations.
  useEffect(() => {
    let active = true;

    async function loadPivotData() {
      setPivotLoading(true);
      try {
        const to = Date.now() + 24 * 60 * 60 * 1000;
        const from = to - 400 * 24 * 60 * 60 * 1000;

        if (instrument === "MCX" && !selectedMcxToken) return;
        if (instrument === "SECTOR" && !selectedStock?.instrumentToken) return;
        const pivotUrl = instrument === "MCX"
          ? `/api/inst-mcx/candles?instrumentToken=${encodeURIComponent(selectedMcxToken)}&timeframe=1D&from=${from}&to=${to}`
          : instrument === "SECTOR"
            ? `/api/kite/history?token=${encodeURIComponent(String(selectedStock?.instrumentToken ?? ""))}&period=D`
            : `/api/inst-${instrument === "DXY" ? "dxy" : "gold"}/candles?timeframe=1D&from=${from}&to=${to}`;
        const response = await fetch(pivotUrl, { cache: "no-store" });

        if (!response.ok) throw new Error(`API Error: ${response.status}`);

        const result = await response.json();
        if (result.error) throw new Error(result.error);

        const valid = instrument === "SECTOR"
          ? mapKiteCandles(result.candles || [])
          : (result.candles || [])
              .filter((c: Candle) =>
                [c.timestamp, c.open, c.high, c.low, c.close].every(Number.isFinite)
              )
              .sort((a: Candle, b: Candle) => a.timestamp - b.timestamp);

        if (active) setPivotCandles(valid);
      } catch (e) {
        console.error("Pivot data loading failed:", e);
        if (active) setPivotCandles([]);
      } finally {
        if (active) setPivotLoading(false);
      }
    }

    loadPivotData();
    return () => { active = false; };
  }, [instrument, selectedMcxToken, selectedStockSymbol, selectedSector]);

  const swingPeriods = [
    { label: "1W", days: 7 },
    { label: "2W", days: 14 },
    { label: "1M", days: 30 },
    { label: "3M", days: 90 },
    { label: "6M", days: 180 },
    { label: "1Y", days: 365 },
  ];

  const swingRows = swingPeriods.map(period => {
    const end = swingCandles.length
      ? swingCandles[swingCandles.length - 1].timestamp
      : Date.now();
    const start = end - period.days * 24 * 60 * 60 * 1000;
    const data = swingCandles.filter(c => c.timestamp >= start && c.timestamp <= end);

    if (!data.length) return { ...period, high: null, low: null, range: null, hd: "", ld: "" };

    const highCandle = data.reduce((a, b) => b.high > a.high ? b : a);
    const lowCandle = data.reduce((a, b) => b.low < a.low ? b : a);
    const high = highCandle.high;
    const low = lowCandle.low;

    return {
      ...period,
      high,
      low,
      range: high - low,
      hd: new Date(highCandle.timestamp).toLocaleDateString("en-GB", {
        day: "2-digit", month: "short", timeZone: "Asia/Kolkata"
      }),
      ld: new Date(lowCandle.timestamp).toLocaleDateString("en-GB", {
        day: "2-digit", month: "short", timeZone: "Asia/Kolkata"
      }),
    };
  });

  const swingFib = (high: number, low: number, level: number) =>
    high - (high - low) * level / 100;

  const istDateKey = (timestamp: number) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(timestamp));

  const weekStartKey = (dateKey: string) => {
    const [year, month, day] = dateKey.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const daysFromMonday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - daysFromMonday);
    return date.toISOString().slice(0, 10);
  };

  const makePivot = (data: Candle[]) => {
    if (!data.length) return null;
    const high = Math.max(...data.map(c => c.high));
    const low = Math.min(...data.map(c => c.low));
    const close = data[data.length - 1].close;
    const p = (high + low + close) / 3;

    return {
      s2: p - (high - low),
      s1: 2 * p - high,
      p,
      r1: 2 * p - low,
      r2: p + (high - low),
    };
  };

  const todayKey = istDateKey(Date.now());
  const currentWeekKey = weekStartKey(todayKey);
  const currentMonthKey = todayKey.slice(0, 7);

  const completedDaily = pivotCandles.filter(
    c => istDateKey(c.timestamp) < todayKey
  );
  const dailyPivot = makePivot(
    completedDaily.length ? [completedDaily[completedDaily.length - 1]] : []
  );

  const previousWeekKeys = [...new Set(
    completedDaily
      .map(c => weekStartKey(istDateKey(c.timestamp)))
      .filter(key => key < currentWeekKey)
  )].sort();

  const previousWeekKey = previousWeekKeys.at(-1);
  const weeklyPivot = makePivot(
    previousWeekKey
      ? completedDaily.filter(c => weekStartKey(istDateKey(c.timestamp)) === previousWeekKey)
      : []
  );

  const previousMonthKeys = [...new Set(
    completedDaily
      .map(c => istDateKey(c.timestamp).slice(0, 7))
      .filter(key => key < currentMonthKey)
  )].sort();

  const previousMonthKey = previousMonthKeys.at(-1);
  const monthlyPivot = makePivot(
    previousMonthKey
      ? completedDaily.filter(c => istDateKey(c.timestamp).slice(0, 7) === previousMonthKey)
      : []
  );

  const pivotRows = [
    { label: "D", values: dailyPivot },
    { label: "W", values: weeklyPivot },
    { label: "M", values: monthlyPivot },
  ];

  const cmpTime = (timestamp: number) =>
    new Date(timestamp).toLocaleString("en-GB", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  const fmt = (n: number) => n.toFixed(2);

  const displayCandles = instrument === "MCX" && cmp.price !== null && candles.length > 0
    ? candles.map((c, i) => i === candles.length - 1
        ? { ...c, high: Math.max(c.high, cmp.price!), low: Math.min(c.low, cmp.price!), close: cmp.price! }
        : c)
    : candles;

  const swingLabels = buildSwingLabels(candles);
  const structureLabels = swingLabels;

  const closeTrend = new Map<number, "UP" | "DOWN" | "SIDEWAYS">();

  for (let i = 1; i < candles.length; i++) {
    if (candles[i].close > candles[i - 1].close) {
      closeTrend.set(i, "UP");
    } else if (candles[i].close < candles[i - 1].close) {
      closeTrend.set(i, "DOWN");
    } else {
      closeTrend.set(i, "SIDEWAYS");
    }
  }

  const structureDisplay = (timestamp: number) =>
    structureLabels.get(timestamp) || "";

  const arrowDisplay = (index: number) => {
    const trend = closeTrend.get(index);
    return trend === "UP" ? "↑" :
      trend === "DOWN" ? "↓" :
      trend === "SIDEWAYS" ? "→" : "—";
  };

  const combinedDisplay = (timestamp: number) => structureDisplay(timestamp);
  const timeFmt = (timestamp: number) =>
    new Date(timestamp).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Kolkata",
    });

  const dateFmt = (timestamp: number) => {
    const d = new Date(timestamp);
    const day = new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      timeZone: "Asia/Kolkata",
    }).format(d);
    const month = new Intl.DateTimeFormat("en-GB", {
      month: "2-digit",
      timeZone: "Asia/Kolkata",
    }).format(d);
    const year = new Intl.DateTimeFormat("en-GB", {
      year: "2-digit",
      timeZone: "Asia/Kolkata",
    }).format(d);

    return `${day}/${month}/${year}`;
  };

  const pvt = (candle: Candle) => (candle.high + candle.low + candle.close) / 3;

  const fib = (candle: Candle, level: number) =>
    candle.high - (candle.high - candle.low) * level / 100;

  function exportCSV() {
    if (!candles.length) return;

    const headers = [
      "DATE", "TIME", "OPEN", "HIGH", "LOW", "CLOSE",
      "STRUCTURE", "PVT",
      ...LEVELS.map(x => `${x}%`)
    ];

    const rows = displayCandles.map((c, index) => [
      dateFmt(c.timestamp),
      timeFmt(c.timestamp),
      fmt(c.open),
      fmt(c.high),
      fmt(c.low),
      fmt(c.close),
      combinedDisplay(index),
      fmt(pvt(c)),
      ...LEVELS.map(level => fmt(fib(c, level)))
    ]);

    const csv = [headers, ...rows]
      .map(row => row.join(","))
      .join("\n");

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");

    a.href = url;
    a.download = `${instrument}${instrument === "MCX" ? "_" + selectedMcxToken : instrument === "SECTOR" ? "_" + selectedStockSymbol : ""}_${timeframe}_${fromDate}_TO_${toDate}.csv`;
    a.click();

    URL.revokeObjectURL(url);
  }

  return (
    <main className="min-h-screen bg-[#101214] text-white p-3">
      <style jsx global>{`
        .gold-date-picker::-webkit-calendar-picker-indicator {
          filter: invert(1);
          opacity: 1;
          cursor: pointer;
          width: 22px;
          height: 22px;
        }
      `}</style>

      <div className="mb-3 relative z-50 flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-visible whitespace-nowrap">
        <div className="relative flex h-10 shrink-0 items-center rounded border border-[#D4AF37] bg-gradient-to-r from-[#3D2D08] via-[#241B08] to-[#3D2D08] shadow-[inset_0_0_12px_rgba(212,175,55,0.25)]">
                    <div className="relative z-[100] h-full">
            <button
              type="button"
              onClick={() => setInstrumentMenuOpen(v => !v)}
              className="flex h-full min-w-[265px] items-center justify-between gap-3 border-r border-[#D4AF37] bg-gradient-to-r from-[#4A3608] via-[#302306] to-[#4A3608] px-4 text-xs font-bold text-[#FFD700] hover:bg-[#5A420A]"
            >
              <span>
                {instrument === "XAUUSD"
                  ? "XAUUSD SPOT"
                  : instrument === "DXY"
                    ? "DXY"
                    : instrument === "SECTOR"
                      ? "SECTOR - " + (selectedStockSymbol || "SELECT STOCK")
                      : "GOLD PETAL (MCX)"}
                {instrument === "MCX" && selectedMcxToken
                  ? " - " + (mcxContracts.find(c => String(c.instrumentToken) === selectedMcxToken)?.tradingSymbol || "")
                  : ""}
              </span>
              
            </button>

            {instrumentMenuOpen && (
              <div className="absolute left-0 top-full z-[100] mt-1 max-h-[420px] min-w-[310px] overflow-y-auto rounded-md border-2 border-[#D4AF37] bg-gradient-to-b from-[#4A3608] via-[#302306] to-[#211804] p-1 shadow-[0_8px_25px_rgba(0,0,0,0.75)]">
                <button
                  type="button"
                  onClick={() => {
                    setInstrument("XAUUSD");
                    setTimeframe("30M");
                    setShowSwing(false);
                    setCandles([]);
                    setSwingCandles([]);
                    setPivotCandles([]);
                    setCmp({ price: null, timestamp: null, status: "LOADING" });
                    setInstrumentMenuOpen(false);
                    const today = new Date();
                    const localDate = (d: Date) => {
                      const y = d.getFullYear();
                      const m = String(d.getMonth() + 1).padStart(2, "0");
                      const day = String(d.getDate()).padStart(2, "0");
                      return `${y}-${m}-${day}`;
                    };
                    setFromDate("2026-10-01");
                    setToDate(localDate(today));
                  }}
                  className={`block w-full rounded px-3 py-2.5 text-left text-sm font-bold ${instrument === "XAUUSD" ? "bg-[#D4AF37] text-[#211804]" : "text-[#FFD700] hover:bg-[#72520C]"}`}
                >
                  XAUUSD SPOT
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setInstrument("DXY");
                    setTimeframe("4H");
                    setShowSwing(false);
                    setCandles([]);
                    setSwingCandles([]);
                    setPivotCandles([]);
                    setCmp({ price: null, timestamp: null, status: "LOADING" });
                    setInstrumentMenuOpen(false);
                    const today = new Date();
                    const start = new Date(today);
                    start.setMonth(start.getMonth() - 3);
                    const localDate = (d: Date) => {
                      const y = d.getFullYear();
                      const m = String(d.getMonth() + 1).padStart(2, "0");
                      const day = String(d.getDate()).padStart(2, "0");
                      return `${y}-${m}-${day}`;
                    };
                    setFromDate(localDate(start));
                    setToDate(localDate(today));
                  }}
                  className={`block w-full rounded px-3 py-2.5 text-left text-sm font-bold ${instrument === "DXY" ? "bg-[#D4AF37] text-[#211804]" : "text-[#FFD700] hover:bg-[#72520C]"}`}
                >
                  DXY
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setInstrument("SECTOR");
                    setTimeframe("30M");
                    setShowSwing(false);
                    setCandles([]);
                    setSwingCandles([]);
                    setPivotCandles([]);
                    setCmp({ price: null, timestamp: null, status: "LOADING" });
                    setError("");
                    setInstrumentMenuOpen(false);

                    const today = new Date();
                    const localDate = (d: Date) => {
                      const y = d.getFullYear();
                      const m = String(d.getMonth() + 1).padStart(2, "0");
                      const day = String(d.getDate()).padStart(2, "0");
                      return `${y}-${m}-${day}`;
                    };

                    setFromDate("2024-01-01");
                    setToDate(localDate(today));
                  }}
                  className={`block w-full rounded px-3 py-2.5 text-left text-sm font-bold ${
                    instrument === "SECTOR"
                      ? "bg-[#D4AF37] text-[#211804]"
                      : "text-[#FFD700] hover:bg-[#72520C]"
                  }`}
                >
                  SECTOR STOCKS
                </button>

                <div className="my-1 border-t border-[#D4AF37]"></div>



                {mcxContracts.map(contract => {
                  const token = String(contract.instrumentToken);
                  const selected = selectedMcxToken === token;
                  return (
                    <button
                      key={token}
                      type="button"
                      onClick={() => {
                        setInstrument("MCX");
                        setSelectedMcxToken(token);
                        setCmp({
                          price: contract.cmp,
                          timestamp: Date.now(),
                          status: contract.status
                        });
                        setCandles([]);
                        setSwingCandles([]);
                        setPivotCandles([]);
                        setError("");
                        setInstrumentMenuOpen(false);
                      }}
                      className={`mb-1 block w-full rounded border px-3 py-2 text-left ${selected ? "border-[#FFE08A] bg-[#E0B52D] text-[#211804]" : "border-[#9C7416] bg-[#382907] text-[#FFE08A] hover:bg-[#72520C]"}`}
                    >
                      <span className="text-xs font-black">{contract.tradingSymbol}</span>
                    </button>
                  );
                })}

              </div>
            )}
          </div>

          <span className="flex h-full min-w-0 items-center px-3 text-xs font-bold tracking-wide text-[#FFD700]">
            <span className="text-base font-bold tabular-nums text-[#FFD700]">
              {cmp.price !== null ? cmp.price.toFixed(2) : "N/A"}
            </span>
            <span className="ml-2 text-base font-bold tabular-nums text-[#D4AF37]">
              {cmp.timestamp !== null ? cmpTime(cmp.timestamp) + " IST" : ""}
            </span>
          </span>
        </div>
      <div className="flex h-10 shrink-0 items-center gap-0.5 rounded border border-[#B8860B] bg-[#241B08] p-0.5 shadow-[inset_0_0_10px_rgba(212,175,55,0.15)]">
          {TIMEFRAMES.filter(tf => instrument !== "DXY" || tf !== "30M").map(tf => (
            <button
              key={tf}
              type="button"
              onClick={() => setTimeframe(tf)}
              className={`h-8 min-w-[34px] rounded px-1 text-xs font-bold ${
                timeframe === tf
                  ? "bg-[#B8860B] text-[#FFF2B2] border border-[#FFD700]"
                  : "bg-[#151719] text-neutral-400 hover:text-white"
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        {instrument === "SECTOR" && (
          <>
            <select
              value={selectedSector}
              onChange={e => {
                const nextSector = e.target.value;
                const firstStock = sectorStocks.find(
                  stock => stock.sector === nextSector
                );

                setSelectedSector(nextSector);
                setSelectedStockSymbol(firstStock?.symbol || "");
                setCandles([]);
                setSwingCandles([]);
                setPivotCandles([]);
                setError("");
                setSwingError("");
              }}
              className="h-10 max-w-[160px] rounded border border-[#D4AF37] bg-[#241B08] px-2 text-xs font-bold text-[#FFD700]"
            >
              <option value="">SELECT SECTOR</option>
              {sectorOptions.map(sector => (
                <option key={sector} value={sector}>
                  {sector}
                </option>
              ))}
            </select>

            <select
              value={selectedStockSymbol}
              onChange={e => {
                setSelectedStockSymbol(e.target.value);
                setCandles([]);
                setSwingCandles([]);
                setPivotCandles([]);
                setError("");
                setSwingError("");
              }}
              className="h-10 max-w-[150px] rounded border border-[#D4AF37] bg-[#241B08] px-2 text-xs font-bold text-[#FFD700]"
            >
              <option value="">SELECT STOCK</option>
              {filteredSectorStocks.map(stock => (
                <option key={stock.symbol} value={stock.symbol}>
                  {stock.symbol}
                </option>
              ))}
            </select>
          </>
        )}

        <button
          type="button"
          onClick={() => setShowSwing(v => !v)}
          className={`h-10 shrink-0 rounded border px-3 text-xs font-bold ${
            showSwing
              ? "border-[#FFD700] bg-[#B8860B] text-[#FFF2B2]"
              : "border-[#D4AF37] bg-[#241B08] text-[#FFD700]"
          }`}
        >
          {showSwing ? "CANDLES" : "SWING"}
        </button>

        <span className="ml-1 text-[10px] font-bold text-[#D4AF37]">FROM</span>
        <div className="relative shrink-0">
          <input
            type="text"
            readOnly
            value={formatDateDisplay(fromDate)}
            onClick={() => fromDateRef.current?.showPicker()}
            className="h-10 w-[105px] rounded border border-[#B8860B] bg-[#241B08] px-3 pr-9 text-sm text-[#FFD700] shadow-[inset_0_0_8px_rgba(212,175,55,0.12)]"
          />
          <input
            ref={fromDateRef}
            type="date"
            min={instrument === "SECTOR" ? "2024-01-01" : instrument === "DXY" ? "2026-09-13" : "2026-10-01"}
            value={fromDate}
            onChange={e => setFromDate(e.target.value)}
            className="absolute h-px w-px opacity-0 pointer-events-none"
            tabIndex={-1}
          />
          
        </div>

        <span className="text-xs font-bold text-[#D4AF37]">TO</span>
        <div className="relative shrink-0">
          <input
            type="text"
            readOnly
            value={formatDateDisplay(toDate)}
            onClick={() => toDateRef.current?.showPicker()}
            className="h-10 w-[105px] rounded border border-[#B8860B] bg-[#241B08] px-3 pr-9 text-sm text-[#FFD700] shadow-[inset_0_0_8px_rgba(212,175,55,0.12)]"
          />
          <input
            ref={toDateRef}
            type="date"
            min={fromDate || (instrument === "SECTOR" ? "2024-01-01" : instrument === "DXY" ? "2026-09-13" : "2026-10-01")}
            value={toDate}
            onChange={e => setToDate(e.target.value)}
            className="absolute h-px w-px opacity-0 pointer-events-none"
            tabIndex={-1}
          />
          
        </div>

        <button
          onClick={exportCSV}
          disabled={!candles.length || loading}
          className="h-10 shrink-0 rounded border border-[#D4AF37] bg-gradient-to-r from-[#3D2D08] via-[#241B08] to-[#3D2D08] px-2 text-xs font-bold text-[#FFD700] shadow-[inset_0_0_10px_rgba(212,175,55,0.18)] hover:border-[#FFD700] disabled:opacity-40"
        >
          Export CSV
        </button>

        

      </div>

      {error && (
        <p className="mb-3 text-sm text-red-400">{error}</p>
      )}

      {showSwing && (
      <div className="mb-3 w-full overflow-x-auto">
        <table className="w-full min-w-[650px] table-fixed border-collapse text-center text-xs">
          <thead>
            <tr>
              {["TF", "S2", "S1", "PVT", "R1", "R2"].map(h => (
                <th key={h} className="border border-[#B8860B] bg-gradient-to-r from-[#3D2D08] via-[#241B08] to-[#3D2D08] px-2 py-2 font-bold text-[#FFD700]">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pivotRows.map((r, index) => (
              <tr key={r.label} className={index % 2 === 0 ? "bg-[#FAF9F5]" : "bg-[#F0EEE6]"}>
                <td className="border border-[#B8860B] px-2 py-2 font-bold text-cyan-700">{r.label}</td>
                {(["s2", "s1", "p", "r1", "r2"] as const).map((key, i) => (
                  <td key={key} className={`border border-[#B8860B] px-2 py-2 font-bold ${
                    i < 2 ? "text-red-700" : i === 2 ? "text-[#7C5A20]" : "text-green-700"
                  }`}>
                    {r.values ? fmt(r.values[key]) : "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {pivotLoading && (
          <p className="py-2 text-center text-[#D4AF37]">Loading {instrument} Pivot data...</p>
        )}
        {!pivotLoading && pivotCandles.length === 0 && (
          <p className="py-2 text-center text-neutral-400">No {instrument} pivot history available.</p>
        )}
      </div>

      )}
      {showSwing && (
        <div className="mb-3 w-full overflow-x-auto">
          <table className="w-full min-w-[1050px] table-fixed border-collapse text-center text-xs">
            <thead>
              <tr className="bg-black text-[#FFD700]">
                {["TF", "HIGH", "LOW", "RANGE", "HD", "LD", "23.6", "38.2", "50", "61.8", "78.6"].map(h => (
                  <th key={h} className="border border-[#B8860B] bg-gradient-to-r from-[#3D2D08] via-[#241B08] to-[#3D2D08] px-2 py-2 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {swingRows.map((r, index) => (
                <tr key={r.label} className={index % 2 === 0 ? "bg-[#FAF9F5]" : "bg-[#F0EEE6]"}>
                  <td className="border border-[#B8860B] px-2 py-2 font-bold text-cyan-600">{r.label}</td>
                  <td className="border border-[#B8860B] px-2 py-2 font-bold text-[#166534]">{r.high === null ? "—" : fmt(r.high)}</td>
                  <td className="border border-[#B8860B] px-2 py-2 font-bold text-[#B91C1C]">{r.low === null ? "—" : fmt(r.low)}</td>
                  <td className="border border-[#B8860B] px-2 py-2 font-bold text-cyan-600">{r.range === null ? "—" : fmt(r.range)}</td>
                  <td className="border border-[#B8860B] px-2 py-2 text-[#1F2937]">{r.hd || "—"}</td>
                  <td className="border border-[#B8860B] px-2 py-2 text-[#1F2937]">{r.ld || "—"}</td>
                  {LEVELS.map((level, i) => (
                    <td key={level} className={`border border-[#B8860B] px-2 py-2 font-bold ${["text-[#16804A]", "text-[#56851B]", "text-[#7C5A20]", "text-[#C05A22]", "text-[#B91C1C]"][i]}`}>
                      {r.high === null || r.low === null ? "—" : fmt(swingFib(r.high, r.low, level))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {swingLoading && <p className="py-3 text-center text-[#D4AF37]">Loading {instrument} swing data...</p>}
          {swingError && <p className="py-3 text-center text-red-400">{swingError}</p>}
          {!swingLoading && !swingError && swingCandles.length === 0 && (
            <p className="py-3 text-center text-neutral-400">No {instrument} daily history available.</p>
          )}
        </div>
      )}

      <div className={`w-full overflow-x-auto ${showSwing ? "hidden" : ""}`}>
        <table className="w-full min-w-[950px] table-fixed border-collapse text-center text-xs">
          <thead>
            <tr className="bg-black">
              {[
                "DATE", "TIME", "OPEN", "HIGH", "LOW", "CLOSE",
                "STRUCTURE", "PVT",
                "23.6", "38.2", "50", "61.8", "78.6"
              ].map((heading, i) => (
                <th
                  key={heading}
                  className={`border border-[#B8860B] bg-gradient-to-r from-[#3D2D08] via-[#241B08] to-[#3D2D08] px-1 py-2 font-bold text-xs whitespace-nowrap text-[#FFD700] ${i === 8 ? "border-l-[5px] border-l-[#FFD700]" : ""}`}
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {[...candles].reverse().map((c, index) => (
              <tr
                key={c.timestamp}
                className={index % 2 === 0 ? "bg-[#FAF9F5]" : "bg-[#F0EEE6]"}
              >
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-semibold text-[#1F2937]">
                  {dateFmt(c.timestamp)}
                </td>
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-semibold text-[#1F2937]">
                  {timeFmt(c.timestamp)}
                </td>
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-semibold text-[#1F2937]">{fmt(c.open)}</td>
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-semibold text-[#166534]">{fmt(c.high)}</td>
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-semibold text-[#B91C1C]">{fmt(c.low)}</td>
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-bold text-[#7C5A20]">{fmt(c.close)}</td>

                <td className="border border-[#B8860B] px-1 py-1 text-base whitespace-nowrap font-black">
                  <span className="text-[#7C5A20]">{structureDisplay(c.timestamp)}</span>
                </td>
                <td className="border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-bold text-[#7C5A20]">{fmt(pvt(c))}</td>

                {LEVELS.map((level, i) => (
                  <td
                    key={level}
                    className={`border border-[#B8860B] px-1 py-1 text-xs whitespace-nowrap font-bold ${i === 0 ? "border-l-[5px] border-l-[#FFD700]" : ""} ${
                      [
                        "text-[#16804A]", "text-[#56851B]", "text-[#7C5A20]",
                        "text-[#C05A22]", "text-[#B91C1C]"
                      ][i]
                    }`}
                  >
                    {fmt(fib(c, level))}
                  </td>
                ))}
              </tr>
            ))}

            {!loading && candles.length === 0 && (
              <tr>
                <td colSpan={13} className="py-8 text-neutral-500">
                  No {instrument === "MCX" ? "MCX" : instrument === "SECTOR" ? selectedStockSymbol : "Firestore"} {timeframe} candle data for selected date range.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}


















