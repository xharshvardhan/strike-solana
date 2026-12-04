/**
 * Realized EWMA volatility & Binance spot oracle reference feed.
 */
import { clamp, ewmaVolatility } from "@strike/quant";
import { fetchJsonWithTimeout } from "./cache.js";
import type { AssetClass, VolatilitySource } from "./types.js";

export const BINANCE_API_BASE = "https://api.binance.com";

const ASSET_CLASS_DEFAULT_VOL: Record<AssetClass, number> = {
  crypto: 0.72,
  equities: 0.42,
  commodities: 0.24,
  pre_ipo: 0.65,
  other: 0.55,
};

/** Binance 1m kline tuple: [openTime, open, high, low, close, volume, ...] */
type RawBinanceKline = [number, string, string, string, string, string, ...unknown[]];

export async function fetchBinanceRealizedVol(
  symbol: string,
  options: { interval?: "1m" | "5m"; limit?: number; baseUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ realizedVol: number; lastPrice: number; timestampMs: number } | null> {
  const {
    interval = "1m",
    limit = 120,
    baseUrl = BINANCE_API_BASE,
    fetchImpl = fetch,
  } = options;

  const pair = `${symbol.toUpperCase()}USDT`;
  const intervalSeconds = interval === "5m" ? 300 : 60;

  try {
    const klines = await fetchJsonWithTimeout<RawBinanceKline[]>(
      `${baseUrl}/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=${interval}&limit=${limit}`,
      5_000,
      fetchImpl,
    );
    if (!Array.isArray(klines) || klines.length < 5) return null;

    const closes = klines.map((k) => Number(k[4])).filter((c) => Number.isFinite(c) && c > 0);
    if (closes.length < 5) return null;

    const realizedVol = ewmaVolatility(closes, intervalSeconds);
    const lastKline = klines[klines.length - 1];
    return {
      realizedVol,
      lastPrice: Number(lastKline[4]),
      timestampMs: Number(lastKline[0]) + intervalSeconds * 1000,
    };
  } catch {
    return null;
  }
}

/**
 * Fallback volatility estimator for equities, commodities, pre-IPO, or when Binance is unreachable.
 * Blends calibrated asset-class prior with observed 24h return magnitude.
 */
export function estimateFallbackVolatility(
  assetClass: AssetClass,
  change24hPct: number,
): { realizedVol: number; volSource: VolatilitySource } {
  const prior = ASSET_CLASS_DEFAULT_VOL[assetClass] ?? 0.55;
  const dailyRet = Math.abs(change24hPct) / 100;
  if (!Number.isFinite(dailyRet) || dailyRet === 0) {
    return { realizedVol: prior, volSource: "asset_class_default" };
  }
  // Annualized move proxy (sqrt(365.25) * |r_1d| * 1.25), shrunk 70/30 toward asset class prior
  const observed = dailyRet * Math.sqrt(365.25) * 1.25;
  const blended = clamp(0.65 * prior + 0.35 * observed, 0.12, 2.5);
  return { realizedVol: blended, volSource: "intraday_move_estimate" };
}
