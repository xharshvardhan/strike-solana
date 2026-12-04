/**
 * Normalized market data types across Phoenix Perps, Pacifica Perps, and Binance Spot.
 */

export type AssetClass = "crypto" | "equities" | "commodities" | "pre_ipo" | "other";

export interface PhoenixLeverageTier {
  maxLeverage: number;
  maxSizeBaseLots: number;
  limitOrderRiskFactorBps: number;
}

export interface PhoenixMarketMeta {
  symbol: string;
  assetId: number;
  name: string;
  assetClass: AssetClass;
  marketStatus: string;
  marketPubkey: string;
  splinePubkey: string;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  makerFee: number;
  maxLeverage: number;
  maintenanceMarginRatio: number;
  isAfterHours: boolean;
  logoUri: string | null;
  displayColor: string | null;
  leverageTiers: PhoenixLeverageTier[];
}

export interface PhoenixMarketStats {
  symbol: string;
  timestampMs: number;
  markPrice: number;
  oraclePrice: number;
  prevDayMarkPrice: number;
  change24hPct: number;
  openInterestBase: number;
  openInterestUsd: number;
  dayVolumeUsd: number;
  dayVolumeBase: number;
  /** 1-hour funding rate (decimal). */
  currentFundingRate: number;
  /** 8-hour funding rate (decimal). */
  eightHourFundingRate: number;
  /** Annualized funding rate (percentage points in Phoenix API -> stored as decimal, e.g. 0.254 = +25.4% APR). */
  annualizedFundingRate: number;
}

export interface PhoenixOrderbook {
  symbol: string;
  slot: number;
  bids: [number, number][];
  asks: [number, number][];
  bestBid: number | null;
  bestAsk: number | null;
  midPrice: number | null;
  spreadBps: number | null;
  bidDepth1PctUsd: number;
  askDepth1PctUsd: number;
  fetchedAtMs: number;
}

export interface PacificaPrice {
  symbol: string;
  markPrice: number;
  midPrice: number;
  oraclePrice: number;
  /** 1-hour funding rate (decimal). */
  fundingRate: number;
  nextFundingRate: number;
  /** Annualized funding rate (decimal). */
  annualizedFundingRate: number;
  openInterest: number;
  volume24h: number;
  yesterdayPrice: number;
  timestampMs: number;
}

export type VolatilitySource = "binance_1m_ewma" | "intraday_move_estimate" | "asset_class_default";

export interface EnrichedPerpMarket {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  marketPubkey: string;
  markPrice: number;
  oraclePrice: number;
  prevDayMarkPrice: number;
  change24hPct: number;
  openInterestBase: number;
  openInterestUsd: number;
  dayVolumeUsd: number;
  /** Phoenix annualized funding rate as decimal (e.g. 0.25 = +25% APR). */
  annualizedFundingRate: number;
  eightHourFundingRate: number;
  maxLeverage: number;
  maintenanceMarginRatio: number;
  takerFee: number;
  makerFee: number;
  isAfterHours: boolean;
  logoUri: string | null;
  displayColor: string | null;
  /** Annualized EWMA realized volatility σ (decimal, e.g. 0.72 = 72%). */
  realizedVol: number;
  volSource: VolatilitySource;
  /** Cross-venue Pacifica comparison when available. */
  pacifica: {
    markPrice: number;
    oraclePrice: number;
    annualizedFundingRate: number;
    venueBasisBps: number;
    fundingSpreadAprPct: number;
    openInterest: number;
    volume24h: number;
  } | null;
  updatedAtMs: number;
}

export interface OraclePriceObservation {
  venue: "phoenix_oracle" | "phoenix_mark" | "pacifica_oracle" | "binance_spot";
  price: number;
  timestampMs: number;
}

export interface MultiSourcePriceSnapshot {
  symbol: string;
  capturedAtMs: number;
  sources: OraclePriceObservation[];
  medianPrice: number;
  minPrice: number;
  maxPrice: number;
  /** (max - min) / median in basis points. */
  dispersionBps: number;
  /** Circuit breaker: true iff >= 1 fresh source and dispersion <= maxDispersionBps. */
  healthy: boolean;
  healthReason?: string;
}
