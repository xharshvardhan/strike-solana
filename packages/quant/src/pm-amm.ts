/**
 * Exact Paradigm pm-AMM Pricing, Accrual Rescaling, 6-Direction Quoting,
 * Curve Inversion, Edge Sizing & LP Delta/Gamma/LVR Hedging.
 *
 * Matches the on-chain PREDICT pm-AMM program (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`)
 * and `predict-pm-amm.dev/helpers/pm-amm-helpers.ts` down to fee rounding and Z_CLAMP = 5.9.
 */
import type { DigitalBarrierOutput } from "./black-scholes.js";
import { Phi, clamp, invPhi, phi } from "./normal.js";

export const PM_AMM_FEE_BPS = 200; // 2% protocol fee on the USDC leg; YES<->NO is free
export const PM_AMM_FEE_RATE = PM_AMM_FEE_BPS / 10_000;
export const PM_AMM_Z_CLAMP = 5.9;
export const USDC_DECIMALS = 6;
export const USDC_UNIT = 1_000_000;

export type SwapDirection =
  | "usdcToYes"
  | "usdcToNo"
  | "yesToUsdc"
  | "noToUsdc"
  | "yesToNo"
  | "noToYes";

/** Raw pm-AMM pool snapshot (matches on-chain MarketAccount fields decoded to numbers). */
export interface PmAmmPoolSnapshot {
  /** Stored YES reserve as of lastAccrualTs (raw 6-dp units). */
  reserveYes: number;
  /** Stored NO reserve as of lastAccrualTs (raw 6-dp units). */
  reserveNo: number;
  /** Base liquidity parameter L_0 (in raw 6-dp units per sqrt(second)). */
  lZero: number;
  /** Expiry unix timestamp (seconds). */
  endTs: number;
  /** Last accrual unix timestamp (seconds). */
  lastAccrualTs: number;
  /** Whether the market is resolved on-chain. */
  resolved?: boolean;
  /** 0 = unresolved, 1 = YES, 2 = NO. */
  winningSide?: 0 | 1 | 2;
}

/** Accrual-rescaled pm-AMM pool state at `nowTs`. */
export interface PmAmmState {
  /** YES reserve rescaled to `nowTs` (raw 6-dp units). */
  x: number;
  /** NO reserve rescaled to `nowTs` (raw 6-dp units). */
  y: number;
  /** Time-decayed effective liquidity L_eff = L_0 * sqrt(max(T - t, 1)). */
  lEff: number;
  /** Standardized Gaussian score z = (y - x) / L_eff. */
  z: number;
  /** Implied YES price P_amm = Φ(z) in [0, 1]. */
  price: number;
  /** Implied NO price 1 - P_amm. */
  noPrice: number;
  /** Pool invariant value V(P) = L_eff * φ(z) in raw 6-dp units. */
  poolValueRaw: number;
  /** Pool invariant value in human USDC. */
  poolValueUsd: number;
  secondsLeft: number;
  expired: boolean;
  resolved: boolean;
  winner: "yes" | "no" | null;
}

export interface PmAmmSwapQuote {
  direction: SwapDirection;
  amountIn: number;
  /** Net output received by user in raw 6-dp units (after 2% USDC fee). */
  amountOut: number;
  /** Fee charged on the USDC leg in raw 6-dp units. */
  fee: number;
  /** Output per unit input (amountOut / amountIn). */
  avgPrice: number;
  /** Effective USDC price per YES/NO share (when trading against USDC). */
  effectiveSharePrice: number;
  /** Pre-swap YES price. */
  spotPriceBefore: number;
  /** Post-swap YES price. */
  spotPriceAfter: number;
  /** Unsigned spot price impact in basis points. */
  priceImpactBps: number;
}

// ---- Paradigm pm-AMM invariant helpers ----
// On-curve reserves satisfy:
//   x(u) = L * (u * Φ(u) + φ(u) - u)
//   y(u) = L * (u * Φ(u) + φ(u))
// where u = (y - x) / L and P_yes = Φ(u).

const base = (u: number): number => u * Phi(u) + phi(u);

function solveU(fn: (u: number) => number, target: number, increasing: boolean): number {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 120; i++) {
    const mid = 0.5 * (lo + hi);
    const val = fn(mid);
    if (increasing ? val < target : val > target) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

const xFromY = (y: number, L: number): number => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number): number => {
  const u = solveU((v) => base(v) - v, x / L, false);
  return x + u * L;
};

/**
 * Rescale on-chain stored reserves to `nowTs` exactly as the pm-AMM program accrues
 * liquidity decay L_eff(t) = L_0 * sqrt(max(T - t, 1)).
 */
export function computePmAmmState(
  pool: PmAmmPoolSnapshot,
  nowTs = Math.floor(Date.now() / 1000),
): PmAmmState {
  const secondsLeft = Math.max(pool.endTs - nowTs, 0);
  const lEff = pool.lZero * Math.sqrt(Math.max(pool.endTs - nowTs, 1));
  const lLast = pool.lZero * Math.sqrt(Math.max(pool.endTs - pool.lastAccrualTs, 1));
  const scale = lLast > 0 ? lEff / lLast : 0;

  const x = pool.reserveYes * scale;
  const y = pool.reserveNo * scale;
  const winner: "yes" | "no" | null =
    pool.winningSide === 1 ? "yes" : pool.winningSide === 2 ? "no" : null;
  const resolved = Boolean(pool.resolved) || winner !== null;

  const z = lEff > 0 ? (y - x) / lEff : 0;
  const price = winner ? (winner === "yes" ? 1 : 0) : lEff > 0 ? Phi(z) : 0.5;
  const poolValueRaw = lEff * phi(z);

  return {
    x,
    y,
    lEff,
    z,
    price,
    noPrice: 1 - price,
    poolValueRaw,
    poolValueUsd: poolValueRaw / USDC_UNIT,
    secondsLeft,
    expired: secondsLeft === 0,
    resolved,
    winner,
  };
}

/**
 * Create a synthetic on-curve pm-AMM pool snapshot at a target YES price and initial
 * liquidity (in human USDC, matching pm-AMM's V_0 = L_eff * φ(z_0)).
 */
export function createSyntheticPool(params: {
  initialPrice: number;
  liquidityUsd: number;
  secondsToExpiry: number;
  nowTs?: number;
}): PmAmmPoolSnapshot {
  const {
    initialPrice,
    liquidityUsd,
    secondsToExpiry,
    nowTs = Math.floor(Date.now() / 1000),
  } = params;

  const p = clamp(initialPrice, 0.01, 0.99);
  const u = invPhi(p);
  const pdf = Math.max(phi(u), 1e-6);
  const lEff = (liquidityUsd * USDC_UNIT) / pdf;
  const dt = Math.max(secondsToExpiry, 1);
  const lZero = lEff / Math.sqrt(dt);

  const y = lEff * base(u);
  const x = lEff * (base(u) - u);

  return {
    reserveYes: x,
    reserveNo: y,
    lZero,
    endTs: nowTs + Math.max(Math.floor(secondsToExpiry), 1),
    lastAccrualTs: nowTs,
    resolved: false,
    winningSide: 0,
  };
}

function curveOutAndPostState(
  state: PmAmmState,
  direction: SwapDirection,
  dIn: number,
): { grossOut: number; postPrice: number } {
  const { x, y, lEff: L } = state;
  if (L <= 0 || dIn <= 0) {
    return { grossOut: 0, postPrice: state.price };
  }

  const clampZ = (z: number) => clamp(z, -PM_AMM_Z_CLAMP, PM_AMM_Z_CLAMP);

  switch (direction) {
    case "usdcToYes": {
      const yNew = y + dIn;
      const xNew = xFromY(yNew, L);
      const grossOut = dIn + (x - xNew);
      const postPrice = Phi((yNew - xNew) / L);
      return { grossOut, postPrice };
    }
    case "usdcToNo": {
      const xNew = x + dIn;
      const yNew = yFromX(xNew, L);
      const grossOut = dIn + (y - yNew);
      const postPrice = Phi((yNew - xNew) / L);
      return { grossOut, postPrice };
    }
    case "yesToUsdc": {
      const zNew = clampZ((y - x - dIn) / L);
      const grossOut = y - L * base(zNew);
      return { grossOut, postPrice: Phi(zNew) };
    }
    case "noToUsdc": {
      const zNew = clampZ((y - x + dIn) / L);
      const grossOut = x - L * (base(zNew) - zNew);
      return { grossOut, postPrice: Phi(zNew) };
    }
    case "yesToNo": {
      const xNew = x + dIn;
      const yNew = yFromX(xNew, L);
      const grossOut = y - yNew;
      return { grossOut, postPrice: Phi((yNew - xNew) / L) };
    }
    case "noToYes": {
      const yNew = y + dIn;
      const xNew = xFromY(yNew, L);
      const grossOut = x - xNew;
      return { grossOut, postPrice: Phi((yNew - xNew) / L) };
    }
  }
}

/**
 * Exact swap quote reproducing the on-chain pm-AMM swap math, accrual decay,
 * Z_CLAMP = 5.9, and 2% protocol fee on the USDC leg.
 *
 * `amountIn` is in raw 6-dp units (5_000_000 = 5 mUSDC or 5 shares).
 */
export function quotePmAmmSwap(
  state: PmAmmState,
  direction: SwapDirection,
  amountIn: number,
  options: { allowExpiredPreview?: boolean; feeBps?: number } = {},
): PmAmmSwapQuote {
  const { allowExpiredPreview = false, feeBps = PM_AMM_FEE_BPS } = options;

  if (!allowExpiredPreview && (state.resolved || state.expired)) {
    throw new Error("Market is resolved or expired: swaps are disabled");
  }
  if (amountIn < 0 || !Number.isFinite(amountIn)) {
    throw new Error("amountIn must be a finite non-negative number");
  }
  if (amountIn === 0) {
    return {
      direction,
      amountIn: 0,
      amountOut: 0,
      fee: 0,
      avgPrice: 0,
      effectiveSharePrice: direction === "usdcToNo" || direction === "noToUsdc" ? state.noPrice : state.price,
      spotPriceBefore: state.price,
      spotPriceAfter: state.price,
      priceImpactBps: 0,
    };
  }

  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";

  const feeIn = usdcIn ? Math.floor((amountIn * feeBps) / 10_000) : 0;
  const { grossOut, postPrice } = curveOutAndPostState(state, direction, amountIn - feeIn);
  const gross = Math.max(Math.floor(grossOut), 0);
  const feeOut = usdcOut ? Math.floor((gross * feeBps) / 10_000) : 0;
  const amountOut = Math.max(gross - feeOut, 0);

  const avgPrice = amountIn > 0 ? amountOut / amountIn : 0;
  let effectiveSharePrice = avgPrice;
  if (usdcIn) {
    effectiveSharePrice = amountOut > 0 ? amountIn / amountOut : 1;
  } else if (usdcOut) {
    effectiveSharePrice = amountIn > 0 ? amountOut / amountIn : 0;
  }

  const priceImpactBps = Math.round(Math.abs(postPrice - state.price) * 10_000);

  return {
    direction,
    amountIn,
    amountOut,
    fee: feeIn + feeOut,
    avgPrice,
    effectiveSharePrice,
    spotPriceBefore: state.price,
    spotPriceAfter: postPrice,
    priceImpactBps,
  };
}

/** Compute slippage-protected minOutput for `client.send.swap(..., minOutput)`. */
export function minOutputWithSlippage(quote: Pick<PmAmmSwapQuote, "amountOut">, slippageBps = 100): number {
  return Math.floor((quote.amountOut * (10_000 - slippageBps)) / 10_000);
}

/**
 * Invert `quotePmAmmSwap` via bisection: find the exact raw USDC input needed to receive
 * at least `desiredSharesRaw` YES or NO shares (including the 2% fee and curve impact).
 */
export function usdcCostForShares(
  state: PmAmmState,
  side: "yes" | "no",
  desiredSharesRaw: number,
  feeBps = PM_AMM_FEE_BPS,
): { usdcInRaw: number; quote: PmAmmSwapQuote } {
  if (desiredSharesRaw <= 0) {
    const dir: SwapDirection = side === "yes" ? "usdcToYes" : "usdcToNo";
    return {
      usdcInRaw: 0,
      quote: quotePmAmmSwap(state, dir, 0, { allowExpiredPreview: true, feeBps }),
    };
  }

  const direction: SwapDirection = side === "yes" ? "usdcToYes" : "usdcToNo";
  const feeMult = 1 - feeBps / 10_000;
  // Upper bound: buying shares cannot cost more than $1/share + fee (plus small rounding buffer)
  let lo = 0;
  let hi = Math.ceil(desiredSharesRaw / feeMult) + 1000;

  // Ensure hi achieves >= desiredSharesRaw
  while (
    quotePmAmmSwap(state, direction, hi, { allowExpiredPreview: true, feeBps }).amountOut <
      desiredSharesRaw &&
    hi < desiredSharesRaw * 10
  ) {
    hi *= 2;
  }

  for (let i = 0; i < 60; i++) {
    const mid = Math.floor(0.5 * (lo + hi));
    const q = quotePmAmmSwap(state, direction, mid, { allowExpiredPreview: true, feeBps });
    if (q.amountOut < desiredSharesRaw) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const quote = quotePmAmmSwap(state, direction, hi, { allowExpiredPreview: true, feeBps });
  return { usdcInRaw: hi, quote };
}

export interface EdgeSizingResult {
  /** P_fair - P_amm (signed). */
  edgeProb: number;
  /** Signed edge in basis points (positive = YES underpriced, negative = NO underpriced). */
  edgeBps: number;
  /** Gaussian Z-score discrepancy: d2 - z_amm. */
  zEdge: number;
  /** Recommended action after accounting for the 2% USDC protocol fee. */
  direction: "usdcToYes" | "usdcToNo" | "none";
  /** Fee-adjusted optimal USDC spend in raw 6-dp units maximizing expected PnL. */
  optimalUsdcRaw: number;
  /** Expected net profit in raw 6-dp units (strictly > 0 when direction != "none"). */
  expectedProfitRaw: number;
  /** Expected ROI in basis points on optimalUsdcRaw. */
  expectedRoiBps: number;
  /** Pool YES price after executing the optimal trade. */
  postTradePrice: number;
  /** Human-readable explanation when no +EV trade exists after fees. */
  reason?: string;
}

/**
 * Exploit the Gaussian duality between Black-Scholes Φ(d2) and pm-AMM Φ((y-x)/L_eff).
 * Finds the exact optimal USDC trade size maximizing E[PnL] = shares(u) * P_fair - u
 * via concave golden-section search, respecting the 2% protocol fee deadband.
 */
export function computeEdgeAndOptimalTrade(
  state: PmAmmState,
  fairProbYes: number,
  options: { maxBudgetRaw?: number; feeBps?: number } = {},
): EdgeSizingResult {
  const { maxBudgetRaw = 10_000 * USDC_UNIT, feeBps = PM_AMM_FEE_BPS } = options;
  const pFair = clamp(fairProbYes, 1e-6, 1 - 1e-6);
  const feeRate = feeBps / 10_000;

  const edgeProb = pFair - state.price;
  const edgeBps = Math.round(edgeProb * 10_000);
  const zEdge = invPhi(pFair) - state.z;

  if (state.resolved || state.expired || state.lEff <= 0) {
    return {
      edgeProb,
      edgeBps,
      zEdge,
      direction: "none",
      optimalUsdcRaw: 0,
      expectedProfitRaw: 0,
      expectedRoiBps: 0,
      postTradePrice: state.price,
      reason: "Pool is expired, resolved, or has zero effective liquidity",
    };
  }

  // Marginal EV > 0 condition for buying YES: (1 - fee) * P_fair > P_amm
  const yesMarginalEv = (1 - feeRate) * pFair - state.price;
  const noMarginalEv = (1 - feeRate) * (1 - pFair) - (1 - state.price);

  let direction: "usdcToYes" | "usdcToNo" | "none" = "none";
  let sideFairProb = pFair;
  if (yesMarginalEv > 0 && yesMarginalEv >= noMarginalEv) {
    direction = "usdcToYes";
    sideFairProb = pFair;
  } else if (noMarginalEv > 0) {
    direction = "usdcToNo";
    sideFairProb = 1 - pFair;
  }

  if (direction === "none") {
    return {
      edgeProb,
      edgeBps,
      zEdge,
      direction: "none",
      optimalUsdcRaw: 0,
      expectedProfitRaw: 0,
      expectedRoiBps: 0,
      postTradePrice: state.price,
      reason: `Edge (${Math.abs(edgeBps)} bps) inside ${(feeRate * 100).toFixed(1)}% fee deadband`,
    };
  }

  const evalEv = (usdcRaw: number): number => {
    if (usdcRaw <= 0) return 0;
    const q = quotePmAmmSwap(state, direction, Math.round(usdcRaw), { feeBps });
    return q.amountOut * sideFairProb - q.amountIn;
  };

  // Golden-section search on concave objective E[PnL](u) over [0, upper]
  let a = 0;
  let b = Math.min(maxBudgetRaw, Math.max(state.lEff * 4, 100 * USDC_UNIT));
  const invPhiGold = (Math.sqrt(5) - 1) / 2;
  let c = b - invPhiGold * (b - a);
  let d = a + invPhiGold * (b - a);
  let fc = evalEv(c);
  let fd = evalEv(d);

  for (let i = 0; i < 60 && b - a > 1000; i++) {
    if (fc < fd) {
      a = c;
      c = d;
      fc = fd;
      d = a + invPhiGold * (b - a);
      fd = evalEv(d);
    } else {
      b = d;
      d = c;
      fd = fc;
      c = b - invPhiGold * (b - a);
      fc = evalEv(c);
    }
  }

  const optimalUsdcRaw = Math.max(0, Math.round(0.5 * (a + b)));
  const finalQuote = quotePmAmmSwap(state, direction, optimalUsdcRaw, { feeBps });
  const expectedProfitRaw = finalQuote.amountOut * sideFairProb - finalQuote.amountIn;

  if (expectedProfitRaw <= 0 || optimalUsdcRaw === 0) {
    return {
      edgeProb,
      edgeBps,
      zEdge,
      direction: "none",
      optimalUsdcRaw: 0,
      expectedProfitRaw: 0,
      expectedRoiBps: 0,
      postTradePrice: state.price,
      reason: "Expected net profit <= 0 after fee rounding",
    };
  }

  return {
    edgeProb,
    edgeBps,
    zEdge,
    direction,
    optimalUsdcRaw,
    expectedProfitRaw,
    expectedRoiBps: Math.round((expectedProfitRaw / optimalUsdcRaw) * 10_000),
    postTradePrice: finalQuote.spotPriceAfter,
  };
}

export interface LpHedgingMetrics {
  /** Pool invariant value owned by this LP share (USD). */
  lpValueUsd: number;
  /** LP sensitivity to binary YES probability: ∂V/∂P = x - y (in USD per 1.0 prob move). */
  deltaVsProbUsd: number;
  /** LP gamma vs binary probability: ∂²V/∂P² = -L_eff / φ(z) (always <= 0, short gamma). */
  gammaVsProbUsd: number;
  /** LP sensitivity to underlying spot price F (in base asset units, e.g. SOL). */
  deltaUnderlyingBase: number;
  /** Recommended Phoenix perp hedge size in base units (-deltaUnderlyingBase). */
  recommendedPerpHedgeBase: number;
  /** Recommended Phoenix perp hedge notional (USD, signed: +long, -short). */
  recommendedPerpHedgeNotionalUsd: number;
  /** LP gamma with respect to underlying price F (base units per $1 spot move). */
  gammaUnderlying: number;
  /** Instantaneous Loss-Versus-Rebalancing (LVR) rate in USD per hour. */
  lvrPerHourUsd: number;
  /** Annualized LVR as % of LP pool value. */
  lvrAnnualizedPct: number;
}

/**
 * Compute exact pm-AMM LP Delta, Gamma, LVR, and required Phoenix perpetual hedge size.
 *
 * By Paradigm's pm-AMM identity:
 *   V(u) = L_eff * φ(u),  P = Φ(u)
 *   => ∂V/∂P = -L_eff * u = x - y
 *   => ∂²V/∂P² = -L_eff / φ(u)
 * Combining with Black-Scholes binary Greeks gives the exact perp delta hedge.
 */
export function computeLpHedgingMetrics(
  state: PmAmmState,
  barrier: DigitalBarrierOutput,
  markPrice: number,
  lpShareFraction = 1.0,
): LpHedgingMetrics {
  const frac = clamp(lpShareFraction, 0, 1);
  const lpValueUsd = state.poolValueUsd * frac;
  const pdf = Math.max(phi(state.z), 1e-6);

  // Convert raw 6-dp reserves / L_eff to human USD
  const xUsd = (state.x / USDC_UNIT) * frac;
  const yUsd = (state.y / USDC_UNIT) * frac;
  const lEffUsd = (state.lEff / USDC_UNIT) * frac;

  const deltaVsProbUsd = xUsd - yUsd;
  const gammaVsProbUsd = -lEffUsd / pdf;

  const deltaUnderlyingBase = deltaVsProbUsd * barrier.delta;
  const recommendedPerpHedgeBase = -deltaUnderlyingBase;
  const recommendedPerpHedgeNotionalUsd = recommendedPerpHedgeBase * markPrice;

  const gammaUnderlying =
    gammaVsProbUsd * barrier.delta * barrier.delta + deltaVsProbUsd * barrier.gamma;

  // Instantaneous probability volatility σ_P = |Δ_bin| * F * σ (per sqrt(year))
  const probVolAnnual = Math.abs(barrier.delta) * markPrice * barrier.effectiveVol;
  // LVR_annual = 0.5 * |∂²V/∂P²| * σ_P²
  const lvrAnnualUsd = 0.5 * Math.abs(gammaVsProbUsd) * probVolAnnual * probVolAnnual;
  const lvrPerHourUsd = lvrAnnualUsd / (365.25 * 24);
  const lvrAnnualizedPct = lpValueUsd > 0 ? (lvrAnnualUsd / lpValueUsd) * 100 : 0;

  return {
    lpValueUsd,
    deltaVsProbUsd,
    gammaVsProbUsd,
    deltaUnderlyingBase,
    recommendedPerpHedgeBase,
    recommendedPerpHedgeNotionalUsd,
    gammaUnderlying,
    lvrPerHourUsd,
    lvrAnnualizedPct,
  };
}
