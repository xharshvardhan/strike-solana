/**
 * Perp-Implied Digital Barrier Pricing (Black-Scholes Φ(d2)) & EWMA Realized Volatility.
 *
 * Bridges Solana perpetual markets (mark price F, funding-implied carry drift μ,
 * realized annualized volatility σ) directly to Paradigm pm-AMM Gaussian space:
 *   P_fair(S_T > K) = Φ(d2)
 */
import { Phi, clamp, phi } from "./normal.js";

export const SECONDS_PER_YEAR = 365.25 * 86_400;

export interface DigitalBarrierInput {
  /** Current perpetual mark price F_t (USD). */
  markPrice: number;
  /** Binary barrier strike K (USD). Pays $1 YES if S_T > K. */
  strike: number;
  /** Time remaining until expiry in seconds. */
  secondsToExpiry: number;
  /** Annualized volatility σ (e.g. 0.65 = 65% annualized). */
  annualizedVol: number;
  /**
   * Funding-implied annualized carry drift μ_carry (decimal, e.g. 0.12 = +12% APR).
   * In perpetuals, positive funding paid by longs implies spot-carry / perp basis drift.
   */
  annualizedFundingRate?: number;
  /** Optional equity after-hours flag to dampen intraday vol during extended sessions. */
  isAfterHours?: boolean;
  /** Multiplier applied to annualizedVol when isAfterHours is true (default 0.65). */
  afterHoursVolMultiplier?: number;
}

export interface DigitalBarrierOutput {
  /** Fair probability that S_T > K: Φ(d2). */
  probYes: number;
  /** Fair probability that S_T <= K: 1 - Φ(d2). */
  probNo: number;
  /** Black-Scholes d1. */
  d1: number;
  /** Black-Scholes d2 (directly comparable to pm-AMM z = (y - x) / L_eff). */
  d2: number;
  /** Time to expiry in years τ. */
  tauYears: number;
  /** Effective annualized volatility used after regime adjustment. */
  effectiveVol: number;
  /** Effective annualized drift used. */
  drift: number;
  /** Analytical binary Delta ∂P/∂F ($ payout sensitivity per $1 move in F). */
  delta: number;
  /** Analytical binary Gamma ∂²P/∂F². */
  gamma: number;
  /** Analytical binary Vega ∂P/∂σ (per 1.00 = 100% vol move). */
  vega: number;
  /** Analytical binary Theta ∂P/∂t (probability change per calendar day). */
  thetaPerDay: number;
}

/**
 * Compute EWMA annualized realized volatility from an ordered series of close prices.
 * Returns a bounded annualized volatility in [minVol, maxVol].
 */
export function ewmaVolatility(
  closes: readonly number[],
  intervalSeconds: number,
  options: { lambda?: number; minVol?: number; maxVol?: number; fallbackVol?: number } = {},
): number {
  const { lambda = 0.94, minVol = 0.05, maxVol = 4.0, fallbackVol = 0.6 } = options;

  if (closes.length < 3 || intervalSeconds <= 0) {
    return clamp(fallbackVol, minVol, maxVol);
  }

  const logReturns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const curr = closes[i];
    if (prev > 0 && curr > 0 && Number.isFinite(prev) && Number.isFinite(curr)) {
      logReturns.push(Math.log(curr / prev));
    }
  }

  if (logReturns.length < 2) {
    return clamp(fallbackVol, minVol, maxVol);
  }

  // Initialize variance with sample variance of initial returns
  let variance = logReturns.reduce((acc, r) => acc + r * r, 0) / logReturns.length;
  for (const r of logReturns) {
    variance = lambda * variance + (1 - lambda) * r * r;
  }

  const periodsPerYear = SECONDS_PER_YEAR / intervalSeconds;
  const annualized = Math.sqrt(Math.max(variance, 0) * periodsPerYear);

  if (!Number.isFinite(annualized) || annualized <= 0) {
    return clamp(fallbackVol, minVol, maxVol);
  }
  return clamp(annualized, minVol, maxVol);
}

/**
 * Price a cash-or-nothing digital barrier option paying $1 iff S_T > K
 * under Black-Scholes with funding-implied drift and realized volatility.
 */
export function priceDigitalBarrier(input: DigitalBarrierInput): DigitalBarrierOutput {
  const {
    markPrice,
    strike,
    secondsToExpiry,
    annualizedVol,
    annualizedFundingRate = 0,
    isAfterHours = false,
    afterHoursVolMultiplier = 0.65,
  } = input;

  if (markPrice <= 0 || strike <= 0) {
    throw new Error("markPrice and strike must be strictly positive");
  }

  const effectiveVol = Math.max(
    annualizedVol * (isAfterHours ? afterHoursVolMultiplier : 1),
    1e-4,
  );
  // Cap extreme funding drift to keep short-horizon probabilities well-behaved
  const drift = clamp(annualizedFundingRate, -5, 5);

  if (secondsToExpiry <= 0) {
    const probYes = markPrice > strike ? 1 : markPrice < strike ? 0 : 0.5;
    return {
      probYes,
      probNo: 1 - probYes,
      d1: markPrice > strike ? Infinity : markPrice < strike ? -Infinity : 0,
      d2: markPrice > strike ? Infinity : markPrice < strike ? -Infinity : 0,
      tauYears: 0,
      effectiveVol,
      drift,
      delta: 0,
      gamma: 0,
      vega: 0,
      thetaPerDay: 0,
    };
  }

  const tauYears = secondsToExpiry / SECONDS_PER_YEAR;
  const sqrtTau = Math.sqrt(tauYears);
  const volSqrtTau = effectiveVol * sqrtTau;

  const d2 = (Math.log(markPrice / strike) + (drift - 0.5 * effectiveVol * effectiveVol) * tauYears) / volSqrtTau;
  const d1 = d2 + volSqrtTau;

  const probYes = Phi(d2);
  const probNo = 1 - probYes;
  const pdf = phi(d2);

  // Analytical digital option Greeks
  const delta = pdf / (markPrice * volSqrtTau);
  const gamma = (-pdf * d1) / (markPrice * markPrice * effectiveVol * effectiveVol * tauYears);
  const vega = (-pdf * d1) / effectiveVol;

  // ∂(Phi(d2))/∂t = -∂(Phi(d2))/∂τ
  const dd2dTau =
    -0.5 * Math.log(markPrice / strike) / (effectiveVol * tauYears * sqrtTau) +
    0.5 * (drift - 0.5 * effectiveVol * effectiveVol) / volSqrtTau;
  const thetaPerYear = -pdf * dd2dTau;
  const thetaPerDay = thetaPerYear / 365.25;

  return {
    probYes,
    probNo,
    d1,
    d2,
    tauYears,
    effectiveVol,
    drift,
    delta,
    gamma,
    vega,
    thetaPerDay,
  };
}

export interface RangeBucketSpec {
  id: string;
  label: string;
  lowerBound: number | null;
  upperBound: number | null;
  fairProb: number;
}

/**
 * Price a mutually exclusive partition of spot prices defined by strictly increasing
 * strike thresholds [K_1, K_2, ..., K_{m-1}] into m buckets:
 *   (-∞, K_1], (K_1, K_2], ..., (K_{m-1}, +∞).
 * Bucket probabilities are guaranteed to be >= 0 and sum strictly to 1.0.
 */
export function priceRangeBuckets(params: {
  markPrice: number;
  thresholds: readonly number[];
  secondsToExpiry: number;
  annualizedVol: number;
  annualizedFundingRate?: number;
  isAfterHours?: boolean;
  formatPrice?: (p: number) => string;
}): RangeBucketSpec[] {
  const {
    markPrice,
    thresholds,
    secondsToExpiry,
    annualizedVol,
    annualizedFundingRate = 0,
    isAfterHours = false,
    formatPrice = (p) => `$${p.toFixed(2)}`,
  } = params;

  if (thresholds.length === 0) {
    throw new Error("At least one threshold is required to construct range buckets");
  }

  const sorted = [...thresholds].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] <= sorted[i - 1]) {
      throw new Error("Range bucket thresholds must be strictly increasing");
    }
  }

  // tailProb[i] = P(S_T > sorted[i])
  const tailProbs = sorted.map(
    (strike) =>
      priceDigitalBarrier({
        markPrice,
        strike,
        secondsToExpiry,
        annualizedVol,
        annualizedFundingRate,
        isAfterHours,
      }).probYes,
  );

  const buckets: RangeBucketSpec[] = [];
  // Lowest bucket: S_T <= K_0
  buckets.push({
    id: `bucket-0`,
    label: `≤ ${formatPrice(sorted[0])}`,
    lowerBound: null,
    upperBound: sorted[0],
    fairProb: Math.max(0, 1 - tailProbs[0]),
  });

  // Interior buckets: K_{i-1} < S_T <= K_i
  for (let i = 1; i < sorted.length; i++) {
    buckets.push({
      id: `bucket-${i}`,
      label: `${formatPrice(sorted[i - 1])} – ${formatPrice(sorted[i])}`,
      lowerBound: sorted[i - 1],
      upperBound: sorted[i],
      fairProb: Math.max(0, tailProbs[i - 1] - tailProbs[i]),
    });
  }

  // Highest bucket: S_T > K_{last}
  const lastIdx = sorted.length - 1;
  buckets.push({
    id: `bucket-${sorted.length}`,
    label: `> ${formatPrice(sorted[lastIdx])}`,
    lowerBound: sorted[lastIdx],
    upperBound: null,
    fairProb: Math.max(0, tailProbs[lastIdx]),
  });

  // Normalize tiny floating point drift so sum === 1 exactly
  const total = buckets.reduce((sum, b) => sum + b.fairProb, 0);
  if (total > 0) {
    for (const b of buckets) {
      b.fairProb /= total;
    }
  }
  return buckets;
}
