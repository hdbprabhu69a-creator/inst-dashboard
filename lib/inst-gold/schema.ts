export type GoldTimeframe = "30M" | "4H" | "1D" | "1W" | "1M";

export const GOLD_START_MS = Date.UTC(2026, 9, 1);

export const GOLD_COLLECTIONS: Record<GoldTimeframe, string> = {
  "30M": "goldSpot_xauusd_30m",
  "4H": "goldSpot_xauusd_4h",
  "1D": "goldSpot_xauusd_1d",
  "1W": "goldSpot_xauusd_1w",
  "1M": "goldSpot_xauusd_1m",
};
