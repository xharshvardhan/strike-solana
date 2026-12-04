/**
 * Zero-auth live market data adapter for Phoenix Perpetuals (`perp-api.phoenix.trade`).
 */
import { clamp } from "@strike/quant";
import { fetchJsonWithTimeout } from "./cache.js";
import type {
  AssetClass,
  PhoenixLeverageTier,
  PhoenixMarketMeta,
  PhoenixMarketStats,
  PhoenixOrderbook,
} from "./types.js";

export const PHOENIX_API_BASE = "https://perp-api.phoenix.trade";

interface RawPhoenixMarket {
  symbol: string;
  assetId?: number;
  marketStatus?: string;
  marketPubkey?: string;
  splinePubkey?: string;
  tickSize?: number;
  baseLotsDecimals?: number;
  takerFee?: number;
  makerFee?: number;
  commodityMetadata?: {
    isAfterHours?: boolean;
  };
  metadata?: {
    name?: string;
    assetClass?: string;
    logoUri?: string | null;
    displayColor?: string | null;
  };
  leverageTiers?: Array<{
    maxLeverage?: number;
    maxSizeBaseLots?: number;
    limitOrderRiskFactorBps?: number;
  }>;
}

interface RawPhoenixStatsResponse {
  markets: Array<{
    symbol: string;
    timestamp_ms: string | number;
    mark_price: number;
    oracle_price: number;
    prev_day_mark_price: number;
    open_interest: number;
    day_volume_usd: number;
    day_volume_base: number;
    current_funding_rate: number;
    eight_hour_funding_rate: number;
    annualized_funding_rate: number;
  }>;
}

interface RawPhoenixOrderbook {
  slot: number;
  symbol: string;
  bids: [number, number][];
  asks: [number, number][];
}

function normalizeAssetClass(raw: string | undefined, symbol: string): AssetClass {
  const s = (raw ?? "").toLowerCase();
  if (s.includes("pre") || ["SPCX", "OPEN", "ANT"].includes(symbol.toUpperCase())) {
    return "pre_ipo";
  }
  if (s.includes("equit") || s.includes("stock")) return "equities";
  if (s.includes("commodit") || s.includes("metal") || s.includes("fx")) return "commodities";
  if (s.includes("crypto")) return "crypto";
  return "other";
}

export async function fetchPhoenixMarkets(
  baseUrl = PHOENIX_API_BASE,
  fetchImpl: typeof fetch = fetch,
): Promise<PhoenixMarketMeta[]> {
  const raw = await fetchJsonWithTimeout<RawPhoenixMarket[]>(
    `${baseUrl}/v1/view/exchange/markets`,
    8_000,
    fetchImpl,
  );

  return raw.map((m) => {
    const tiers: PhoenixLeverageTier[] = (m.leverageTiers ?? []).map((t) => ({
      maxLeverage: Number(t.maxLeverage ?? 5),
      maxSizeBaseLots: Number(t.maxSizeBaseLots ?? 0),
      limitOrderRiskFactorBps: Number(t.limitOrderRiskFactorBps ?? 10_000),
    }));
    const maxLeverage = tiers.reduce((mx, t) => Math.max(mx, t.maxLeverage), 5);
    // Standard maintenance margin ratio = half of initial margin at max leverage, bounded [1%, 5%]
    const maintenanceMarginRatio = clamp(0.5 / Math.max(maxLeverage, 1), 0.01, 0.05);

    return {
      symbol: m.symbol,
      assetId: Number(m.assetId ?? 0),
      name: m.metadata?.name ?? m.symbol,
      assetClass: normalizeAssetClass(m.metadata?.assetClass, m.symbol),
      marketStatus: m.marketStatus ?? "active",
      marketPubkey: m.marketPubkey ?? "",
      splinePubkey: m.splinePubkey ?? "",
      tickSize: Number(m.tickSize ?? 1),
      baseLotsDecimals: Number(m.baseLotsDecimals ?? 3),
      takerFee: Number(m.takerFee ?? 0.00035),
      makerFee: Number(m.makerFee ?? 0.00005),
      maxLeverage,
      maintenanceMarginRatio,
      isAfterHours: Boolean(m.commodityMetadata?.isAfterHours),
      logoUri: m.metadata?.logoUri ?? null,
      displayColor: m.metadata?.displayColor ?? null,
      leverageTiers: tiers,
    };
  });
}

export async function fetchPhoenixStats(
  baseUrl = PHOENIX_API_BASE,
  fetchImpl: typeof fetch = fetch,
): Promise<PhoenixMarketStats[]> {
  const data = await fetchJsonWithTimeout<RawPhoenixStatsResponse>(
    `${baseUrl}/v1/markets/stats/latest`,
    8_000,
    fetchImpl,
  );

  return (data.markets ?? []).map((s) => {
    const markPrice = Number(s.mark_price ?? 0);
    const prevDayMarkPrice = Number(s.prev_day_mark_price ?? markPrice);
    const change24hPct =
      prevDayMarkPrice > 0 ? ((markPrice - prevDayMarkPrice) / prevDayMarkPrice) * 100 : 0;
    const openInterestBase = Number(s.open_interest ?? 0);

    // Note: Phoenix API `annualized_funding_rate` is returned in percentage units (e.g. 25.399 = 25.4% APR).
    // Convert to decimal (0.25399) for direct use in Black-Scholes carry drift.
    const annualizedFundingRate = Number(s.annualized_funding_rate ?? 0) / 100;
    const eightHourFundingRate = Number(s.eight_hour_funding_rate ?? 0) / 100;
    const currentFundingRate = Number(s.current_funding_rate ?? 0) / 100;

    return {
      symbol: s.symbol,
      timestampMs: Number(s.timestamp_ms ?? Date.now()),
      markPrice,
      oraclePrice: Number(s.oracle_price ?? markPrice),
      prevDayMarkPrice,
      change24hPct,
      openInterestBase,
      openInterestUsd: openInterestBase * markPrice,
      dayVolumeUsd: Number(s.day_volume_usd ?? 0),
      dayVolumeBase: Number(s.day_volume_base ?? 0),
      currentFundingRate,
      eightHourFundingRate,
      annualizedFundingRate,
    };
  });
}

export async function fetchPhoenixOrderbook(
  symbol: string,
  baseUrl = PHOENIX_API_BASE,
  fetchImpl: typeof fetch = fetch,
): Promise<PhoenixOrderbook> {
  const raw = await fetchJsonWithTimeout<RawPhoenixOrderbook>(
    `${baseUrl}/v1/view/orderbook/${encodeURIComponent(symbol.toUpperCase())}`,
    8_000,
    fetchImpl,
  );

  const bids = (raw.bids ?? []).map(([p, q]) => [Number(p), Number(q)] as [number, number]);
  const asks = (raw.asks ?? []).map(([p, q]) => [Number(p), Number(q)] as [number, number]);

  const bestBid = bids.length > 0 ? bids[0][0] : null;
  const bestAsk = asks.length > 0 ? asks[0][0] : null;
  const midPrice =
    bestBid !== null && bestAsk !== null
      ? 0.5 * (bestBid + bestAsk)
      : bestBid ?? bestAsk;
  const spreadBps =
    bestBid !== null && bestAsk !== null && midPrice && midPrice > 0
      ? ((bestAsk - bestBid) / midPrice) * 10_000
      : null;

  const bidDepth1PctUsd =
    midPrice && midPrice > 0
      ? bids
          .filter(([p]) => p >= midPrice * 0.99)
          .reduce((acc, [p, q]) => acc + p * q, 0)
      : 0;
  const askDepth1PctUsd =
    midPrice && midPrice > 0
      ? asks
          .filter(([p]) => p <= midPrice * 1.01)
          .reduce((acc, [p, q]) => acc + p * q, 0)
      : 0;

  return {
    symbol: raw.symbol ?? symbol.toUpperCase(),
    slot: Number(raw.slot ?? 0),
    bids,
    asks,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    bidDepth1PctUsd,
    askDepth1PctUsd,
    fetchedAtMs: Date.now(),
  };
}
