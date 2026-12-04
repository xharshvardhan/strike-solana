/**
 * Unified MarketDataEngine combining Phoenix Perps (115 markets), Pacifica Perps (81 markets),
 * and Binance 1m EWMA realized volatility with TTL caching and graceful fallbacks.
 */
import { TtlCache } from "./cache.js";
import { PACIFICA_API_BASE, fetchPacificaPrices } from "./pacifica.js";
import {
  PHOENIX_API_BASE,
  fetchPhoenixMarkets,
  fetchPhoenixOrderbook,
  fetchPhoenixStats,
} from "./phoenix.js";
import type {
  AssetClass,
  EnrichedPerpMarket,
  MultiSourcePriceSnapshot,
  OraclePriceObservation,
  PacificaPrice,
  PhoenixMarketMeta,
  PhoenixMarketStats,
  PhoenixOrderbook,
} from "./types.js";
import {
  BINANCE_API_BASE,
  estimateFallbackVolatility,
  fetchBinanceRealizedVol,
} from "./volatility.js";

export interface MarketDataEngineOptions {
  phoenixBaseUrl?: string;
  pacificaBaseUrl?: string;
  binanceBaseUrl?: string;
  marketsTtlMs?: number;
  statsTtlMs?: number;
  orderbookTtlMs?: number;
  volTtlMs?: number;
  fetchImpl?: typeof fetch;
}

/** Curated static fallback snapshot used ONLY if all live upstream networks fail (e.g. offline test). */
export const FALLBACK_MARKETS: EnrichedPerpMarket[] = [
  {
    symbol: "SOL",
    name: "Solana",
    assetClass: "crypto",
    marketPubkey: "FallbackSOL",
    markPrice: 67.85,
    oraclePrice: 67.84,
    prevDayMarkPrice: 69.2,
    change24hPct: -1.95,
    openInterestBase: 485_000,
    openInterestUsd: 32_907_250,
    dayVolumeUsd: 118_400_000,
    annualizedFundingRate: 0.1095,
    eightHourFundingRate: 0.0001,
    maxLeverage: 20,
    maintenanceMarginRatio: 0.025,
    takerFee: 0.00035,
    makerFee: 0.00005,
    isAfterHours: false,
    logoUri: null,
    displayColor: "#14F195",
    realizedVol: 0.78,
    volSource: "asset_class_default",
    pacifica: null,
    updatedAtMs: Date.now(),
  },
  {
    symbol: "BTC",
    name: "Bitcoin",
    assetClass: "crypto",
    marketPubkey: "FallbackBTC",
    markPrice: 52_400,
    oraclePrice: 52_390,
    prevDayMarkPrice: 53_100,
    change24hPct: -1.32,
    openInterestBase: 610,
    openInterestUsd: 31_964_000,
    dayVolumeUsd: 194_000_000,
    annualizedFundingRate: 0.085,
    eightHourFundingRate: 0.000078,
    maxLeverage: 20,
    maintenanceMarginRatio: 0.025,
    takerFee: 0.00035,
    makerFee: 0.00005,
    isAfterHours: false,
    logoUri: null,
    displayColor: "#F7931A",
    realizedVol: 0.56,
    volSource: "asset_class_default",
    pacifica: null,
    updatedAtMs: Date.now(),
  },
  {
    symbol: "NVDA",
    name: "NVIDIA Corporation",
    assetClass: "equities",
    marketPubkey: "FallbackNVDA",
    markPrice: 145.8,
    oraclePrice: 145.65,
    prevDayMarkPrice: 143.2,
    change24hPct: 1.82,
    openInterestBase: 92_000,
    openInterestUsd: 13_413_600,
    dayVolumeUsd: 42_500_000,
    annualizedFundingRate: 0.285,
    eightHourFundingRate: 0.00026,
    maxLeverage: 10,
    maintenanceMarginRatio: 0.05,
    takerFee: 0.00035,
    makerFee: 0.00005,
    isAfterHours: false,
    logoUri: null,
    displayColor: "#76B900",
    realizedVol: 0.48,
    volSource: "asset_class_default",
    pacifica: null,
    updatedAtMs: Date.now(),
  },
];

function computeMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export class MarketDataEngine {
  private readonly phoenixBaseUrl: string;
  private readonly pacificaBaseUrl: string;
  private readonly binanceBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  private readonly phoenixMetaCache: TtlCache<PhoenixMarketMeta[]>;
  private readonly phoenixStatsCache: TtlCache<PhoenixMarketStats[]>;
  private readonly pacificaCache: TtlCache<PacificaPrice[]>;
  private readonly orderbookCache: TtlCache<PhoenixOrderbook>;
  private readonly volCache: TtlCache<{ realizedVol: number; lastPrice: number; timestampMs: number } | null>;

  constructor(options: MarketDataEngineOptions = {}) {
    this.phoenixBaseUrl = options.phoenixBaseUrl ?? PHOENIX_API_BASE;
    this.pacificaBaseUrl = options.pacificaBaseUrl ?? PACIFICA_API_BASE;
    this.binanceBaseUrl = options.binanceBaseUrl ?? BINANCE_API_BASE;
    this.fetchImpl = options.fetchImpl ?? fetch;

    this.phoenixMetaCache = new TtlCache(options.marketsTtlMs ?? 60_000);
    this.phoenixStatsCache = new TtlCache(options.statsTtlMs ?? 5_000);
    this.pacificaCache = new TtlCache(options.statsTtlMs ?? 5_000);
    this.orderbookCache = new TtlCache(options.orderbookTtlMs ?? 3_000);
    this.volCache = new TtlCache(options.volTtlMs ?? 30_000);
  }

  async getPhoenixMeta(): Promise<PhoenixMarketMeta[]> {
    return this.phoenixMetaCache.getOrLoad("phoenix_meta", () =>
      fetchPhoenixMarkets(this.phoenixBaseUrl, this.fetchImpl),
    );
  }

  async getPhoenixStats(): Promise<PhoenixMarketStats[]> {
    return this.phoenixStatsCache.getOrLoad("phoenix_stats", () =>
      fetchPhoenixStats(this.phoenixBaseUrl, this.fetchImpl),
    );
  }

  async getPacificaPrices(): Promise<PacificaPrice[]> {
    return this.pacificaCache.getOrLoad("pacifica_prices", () =>
      fetchPacificaPrices(this.pacificaBaseUrl, this.fetchImpl),
    );
  }

  async getOrderbook(symbol: string): Promise<PhoenixOrderbook> {
    const key = symbol.toUpperCase();
    return this.orderbookCache.getOrLoad(`ob_${key}`, () =>
      fetchPhoenixOrderbook(key, this.phoenixBaseUrl, this.fetchImpl),
    );
  }

  async getBinanceVol(symbol: string) {
    const key = symbol.toUpperCase();
    return this.volCache.getOrLoad(`vol_${key}`, () =>
      fetchBinanceRealizedVol(key, {
        baseUrl: this.binanceBaseUrl,
        fetchImpl: this.fetchImpl,
      }),
    );
  }

  /**
   * Return all live Phoenix markets enriched with Pacifica cross-venue basis/funding
   * and EWMA realized volatility for flagship crypto assets.
   */
  async getEnrichedMarkets(options: {
    assetClass?: AssetClass;
    volSymbols?: string[];
    allowFallback?: boolean;
  } = {}): Promise<{ markets: EnrichedPerpMarket[]; live: boolean; sourceErrors: string[] }> {
    const {
      assetClass,
      volSymbols = ["SOL", "BTC", "ETH", "SUI", "HYPE", "XRP", "DOGE"],
      allowFallback = true,
    } = options;

    const sourceErrors: string[] = [];

    const [metaRes, statsRes, pacificaRes] = await Promise.allSettled([
      this.getPhoenixMeta(),
      this.getPhoenixStats(),
      this.getPacificaPrices(),
    ]);

    if (metaRes.status === "rejected") {
      sourceErrors.push(`phoenix_meta: ${String(metaRes.reason)}`);
    }
    if (statsRes.status === "rejected") {
      sourceErrors.push(`phoenix_stats: ${String(statsRes.reason)}`);
    }
    if (pacificaRes.status === "rejected") {
      sourceErrors.push(`pacifica: ${String(pacificaRes.reason)}`);
    }

    if (statsRes.status === "rejected" || metaRes.status === "rejected") {
      if (allowFallback) {
        const filtered = assetClass
          ? FALLBACK_MARKETS.filter((m) => m.assetClass === assetClass)
          : FALLBACK_MARKETS;
        return { markets: filtered, live: false, sourceErrors };
      }
      throw new Error(`Upstream Phoenix data failed: ${sourceErrors.join("; ")}`);
    }

    const metaMap = new Map(metaRes.value.map((m) => [m.symbol.toUpperCase(), m]));
    const pacificaMap = new Map(
      (pacificaRes.status === "fulfilled" ? pacificaRes.value : []).map((p) => [
        p.symbol.toUpperCase(),
        p,
      ]),
    );

    // Fetch live Binance EWMA vols in parallel for selected crypto symbols
    const volEntries = await Promise.all(
      volSymbols.map(async (sym) => {
        const key = sym.toUpperCase();
        const res = await this.getBinanceVol(key).catch(() => null);
        return [key, res] as const;
      }),
    );
    const volMap = new Map(volEntries);

    const now = Date.now();
    const enriched: EnrichedPerpMarket[] = [];

    for (const stat of statsRes.value) {
      const sym = stat.symbol.toUpperCase();
      const meta = metaMap.get(sym);
      if (!meta || stat.markPrice <= 0) continue;
      if (assetClass && meta.assetClass !== assetClass) continue;

      const liveVol = volMap.get(sym);
      const fallbackVol = estimateFallbackVolatility(meta.assetClass, stat.change24hPct);
      const realizedVol = liveVol?.realizedVol ?? fallbackVol.realizedVol;
      const volSource = liveVol ? "binance_1m_ewma" : fallbackVol.volSource;

      const pac = pacificaMap.get(sym);
      const pacifica =
        pac && pac.markPrice > 0
          ? {
              markPrice: pac.markPrice,
              oraclePrice: pac.oraclePrice,
              annualizedFundingRate: pac.annualizedFundingRate,
              venueBasisBps: Math.round(((stat.markPrice - pac.markPrice) / pac.markPrice) * 10_000),
              fundingSpreadAprPct: (stat.annualizedFundingRate - pac.annualizedFundingRate) * 100,
              openInterest: pac.openInterest,
              volume24h: pac.volume24h,
            }
          : null;

      enriched.push({
        symbol: sym,
        name: meta.name,
        assetClass: meta.assetClass,
        marketPubkey: meta.marketPubkey,
        markPrice: stat.markPrice,
        oraclePrice: stat.oraclePrice,
        prevDayMarkPrice: stat.prevDayMarkPrice,
        change24hPct: stat.change24hPct,
        openInterestBase: stat.openInterestBase,
        openInterestUsd: stat.openInterestUsd,
        dayVolumeUsd: stat.dayVolumeUsd,
        annualizedFundingRate: stat.annualizedFundingRate,
        eightHourFundingRate: stat.eightHourFundingRate,
        maxLeverage: meta.maxLeverage,
        maintenanceMarginRatio: meta.maintenanceMarginRatio,
        takerFee: meta.takerFee,
        makerFee: meta.makerFee,
        isAfterHours: meta.isAfterHours,
        logoUri: meta.logoUri,
        displayColor: meta.displayColor,
        realizedVol,
        volSource,
        pacifica,
        updatedAtMs: stat.timestampMs || now,
      });
    }

    enriched.sort((a, b) => b.dayVolumeUsd - a.dayVolumeUsd);
    return { markets: enriched, live: true, sourceErrors };
  }

  /**
   * Capture a deterministic multi-source settlement snapshot for oracle resolution:
   * aggregates Phoenix Oracle, Phoenix Mark, Pacifica Oracle (when listed), and
   * Binance Spot (for crypto pairs), computing the median + cross-venue dispersion check.
   */
  async captureMultiSourcePrice(
    symbol: string,
    options: { maxDispersionBps?: number } = {},
  ): Promise<MultiSourcePriceSnapshot> {
    const { maxDispersionBps = 250 } = options;
    const sym = symbol.toUpperCase();
    const sources: OraclePriceObservation[] = [];
    const capturedAtMs = Date.now();

    const [statsRes, pacificaRes, binanceRes] = await Promise.allSettled([
      this.getPhoenixStats(),
      this.getPacificaPrices(),
      this.getBinanceVol(sym),
    ]);

    if (statsRes.status === "fulfilled") {
      const s = statsRes.value.find((m) => m.symbol.toUpperCase() === sym);
      if (s && s.oraclePrice > 0) {
        sources.push({
          venue: "phoenix_oracle",
          price: s.oraclePrice,
          timestampMs: s.timestampMs || capturedAtMs,
        });
      }
      if (s && s.markPrice > 0) {
        sources.push({
          venue: "phoenix_mark",
          price: s.markPrice,
          timestampMs: s.timestampMs || capturedAtMs,
        });
      }
    }

    if (pacificaRes.status === "fulfilled") {
      const p = pacificaRes.value.find((m) => m.symbol.toUpperCase() === sym);
      if (p && p.oraclePrice > 0) {
        sources.push({
          venue: "pacifica_oracle",
          price: p.oraclePrice,
          timestampMs: p.timestampMs || capturedAtMs,
        });
      }
    }

    if (binanceRes.status === "fulfilled" && binanceRes.value && binanceRes.value.lastPrice > 0) {
      sources.push({
        venue: "binance_spot",
        price: binanceRes.value.lastPrice,
        timestampMs: binanceRes.value.timestampMs || capturedAtMs,
      });
    }

    if (sources.length === 0) {
      return {
        symbol: sym,
        capturedAtMs,
        sources: [],
        medianPrice: 0,
        minPrice: 0,
        maxPrice: 0,
        dispersionBps: 0,
        healthy: false,
        healthReason: `No live oracle price sources available for ${sym}`,
      };
    }

    const prices = sources.map((s) => s.price);
    const medianPrice = computeMedian(prices);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    const dispersionBps =
      medianPrice > 0 ? Math.round(((maxPrice - minPrice) / medianPrice) * 10_000) : 0;

    const healthy = dispersionBps <= maxDispersionBps;
    return {
      symbol: sym,
      capturedAtMs,
      sources,
      medianPrice,
      minPrice,
      maxPrice,
      dispersionBps,
      healthy,
      healthReason: healthy
        ? undefined
        : `Cross-venue price dispersion ${dispersionBps} bps exceeds circuit-breaker limit ${maxDispersionBps} bps`,
    };
  }
}

export const defaultMarketDataEngine = new MarketDataEngine();
