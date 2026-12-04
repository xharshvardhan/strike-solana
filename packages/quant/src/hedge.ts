/**
 * Perp Liquidation Shield Calculator.
 *
 * Quantifies how pairing a leveraged Phoenix perpetual position with a binary
 * pm-AMM tail hedge eliminates stop-loss wick-outs and puts a hard floor under
 * liquidation drawdown.
 */
import { priceDigitalBarrier } from "./black-scholes.js";
import { clamp } from "./normal.js";
import {
  type PmAmmState,
  USDC_UNIT,
  computePmAmmState,
  createSyntheticPool,
  usdcCostForShares,
} from "./pm-amm.js";

export type PerpSide = "long" | "short";

export interface LiquidationShieldInput {
  symbol: string;
  side: PerpSide;
  /** Perp entry price (USD). */
  entryPrice: number;
  /** Current mark price (USD). Defaults to entryPrice if omitted. */
  markPrice?: number;
  /** Perp position notional value (USD), e.g. 10_000. */
  notionalUsd: number;
  /** Position leverage, e.g. 10 for 10x. */
  leverage: number;
  /** Maintenance margin ratio (e.g. 0.03 = 3%). Defaults to min(0.05, 0.5 / leverage). */
  maintenanceMarginRatio?: number;
  /**
   * Optional binary barrier strike K for the `"Price > K"` market.
   * If omitted, defaults to a 2% cushion inside the liquidation price so the
   * binary barrier pays out BEFORE liquidation hits.
   */
  barrierStrike?: number;
  /** Seconds until barrier expiry (e.g. 3600 = 1h, 86400 = 24h). */
  secondsToExpiry: number;
  /** Annualized volatility σ of the underlying. */
  annualizedVol: number;
  /** Annualized funding rate (decimal, e.g. 0.15 = 15% APR). */
  annualizedFundingRate?: number;
  /** Fraction of initial margin to protect via binary payout (default 1.0 = 100%). */
  coverageRatio?: number;
  /** Optional live on-chain pm-AMM pool state; otherwise uses a synthetic pool at Φ(d2). */
  livePoolState?: PmAmmState;
  /** Liquidity (USD) for synthetic pool fallback if livePoolState is omitted (default 25_000). */
  syntheticLiquidityUsd?: number;
  /** Number of spot grid points for the payoff curve (default 61). */
  curvePoints?: number;
}

export interface PayoffCurvePoint {
  spotPrice: number;
  pctMoveFromEntry: number;
  unhedgedPerpPnlUsd: number;
  binaryHedgePnlUsd: number;
  combinedPnlUsd: number;
  liquidated: boolean;
  barrierTriggered: boolean;
}

export interface LiquidationShieldResult {
  symbol: string;
  side: PerpSide;
  entryPrice: number;
  markPrice: number;
  notionalUsd: number;
  baseSize: number;
  leverage: number;
  initialMarginUsd: number;
  maintenanceMarginRatio: number;
  liquidationPrice: number;
  distanceToLiqPct: number;
  barrierStrike: number;
  /** Which token to buy on the "Price > K" market: NO protects Longs, YES protects Shorts. */
  hedgeTokenSide: "yes" | "no";
  hedgeSwapDirection: "usdcToYes" | "usdcToNo";
  /** Fair probability of the barrier triggering (losing side of the perp). */
  triggerFairProb: number;
  /** Current pm-AMM spot price of the hedge token. */
  hedgeSpotPrice: number;
  /** Effective average execution price per hedge share (incl. 2% fee + slippage). */
  hedgeAvgExecPrice: number;
  /** Number of binary shares to buy (each pays $1.00 mUSDC on trigger). */
  hedgeShares: number;
  /** Upfront mUSDC cost of the hedge (human USDC). */
  hedgeCostUsd: number;
  /** Upfront hedge cost in raw 6-dp units for `client.send.swap`. */
  hedgeCostRaw: number;
  /** Hedge cost as % of initial margin. */
  hedgeCostPctOfMargin: number;
  /** Max loss of the unhedged perp (liquidation wipeout = -initialMarginUsd). */
  maxUnhedgedLossUsd: number;
  /** Worst-case combined PnL at or past liquidation (hard drawdown floor). */
  hedgedPnLAtLiquidationUsd: number;
  /** Dollar loss prevented if a wick triggers liquidation. */
  liquidationLossSavedUsd: number;
  /** Combined breakeven spot price after paying the hedge premium. */
  breakevenSpotPrice: number;
  /** Interactive payoff curve vs spot price proving wick-liquidation protection. */
  payoffCurve: PayoffCurvePoint[];
}

/**
 * Compute exact Phoenix perp liquidation price given entry, leverage, side, and MMR.
 */
export function computeLiquidationPrice(
  entryPrice: number,
  leverage: number,
  side: PerpSide,
  maintenanceMarginRatio: number,
): number {
  const imr = 1 / leverage;
  const mmr = clamp(maintenanceMarginRatio, 0.005, Math.max(imr * 0.85, 0.005));
  if (side === "long") {
    return Math.max(entryPrice * (1 - imr + mmr), entryPrice * 0.01);
  }
  return entryPrice * (1 + imr - mmr);
}

/**
 * Calculate the optimal pm-AMM binary tail-hedge for a leveraged perpetual position
 * and generate the full combined PnL vs spot payoff curve.
 */
export function calculateLiquidationShield(
  input: LiquidationShieldInput,
): LiquidationShieldResult {
  const {
    symbol,
    side,
    entryPrice,
    markPrice = entryPrice,
    notionalUsd,
    leverage,
    secondsToExpiry,
    annualizedVol,
    annualizedFundingRate = 0,
    coverageRatio = 1.0,
    livePoolState,
    syntheticLiquidityUsd = 25_000,
    curvePoints = 61,
  } = input;

  if (entryPrice <= 0 || markPrice <= 0 || notionalUsd <= 0 || leverage <= 0) {
    throw new Error("entryPrice, markPrice, notionalUsd, and leverage must be > 0");
  }

  const maintenanceMarginRatio =
    input.maintenanceMarginRatio ?? clamp(0.5 / leverage, 0.01, 0.05);
  const initialMarginUsd = notionalUsd / leverage;
  const baseSize = notionalUsd / entryPrice;
  const liquidationPrice = computeLiquidationPrice(
    entryPrice,
    leverage,
    side,
    maintenanceMarginRatio,
  );
  const distanceToLiqPct = (Math.abs(markPrice - liquidationPrice) / markPrice) * 100;

  // Place protective barrier slightly inside liquidation price by default so it triggers before wipeout
  const defaultStrike =
    side === "long" ? liquidationPrice * 1.02 : liquidationPrice * 0.98;
  const barrierStrike = input.barrierStrike ?? Number(defaultStrike.toPrecision(5));

  const barrier = priceDigitalBarrier({
    markPrice,
    strike: barrierStrike,
    secondsToExpiry,
    annualizedVol,
    annualizedFundingRate,
  });

  // For a LONG perp, downside is S_T <= K => buy NO on "Price > K".
  // For a SHORT perp, upside is S_T > K => buy YES on "Price > K".
  const hedgeTokenSide: "yes" | "no" = side === "long" ? "no" : "yes";
  const hedgeSwapDirection: "usdcToYes" | "usdcToNo" =
    hedgeTokenSide === "yes" ? "usdcToYes" : "usdcToNo";
  const triggerFairProb = hedgeTokenSide === "yes" ? barrier.probYes : barrier.probNo;

  const poolState =
    livePoolState ??
    computePmAmmState(
      createSyntheticPool({
        initialPrice: barrier.probYes,
        liquidityUsd: syntheticLiquidityUsd,
        secondsToExpiry,
      }),
    );

  const hedgeShares = Math.max(0, initialMarginUsd * clamp(coverageRatio, 0, 2));
  const desiredSharesRaw = Math.round(hedgeShares * USDC_UNIT);

  const { usdcInRaw, quote } = usdcCostForShares(poolState, hedgeTokenSide, desiredSharesRaw);
  const hedgeCostRaw = usdcInRaw;
  const hedgeCostUsd = hedgeCostRaw / USDC_UNIT;
  const hedgeSpotPrice = hedgeTokenSide === "yes" ? poolState.price : poolState.noPrice;
  const hedgeAvgExecPrice =
    quote.amountOut > 0 ? hedgeCostRaw / quote.amountOut : hedgeSpotPrice;
  const hedgeCostPctOfMargin = initialMarginUsd > 0 ? (hedgeCostUsd / initialMarginUsd) * 100 : 0;

  // Generate payoff curve grid spanning liquidation and upside symmetrically
  const spanPct = Math.max((Math.abs(entryPrice - liquidationPrice) / entryPrice) * 1.85, 0.14);
  const minSpot = Math.max(entryPrice * (1 - spanPct), entryPrice * 0.1);
  const maxSpot = entryPrice * (1 + spanPct);

  const rawSpots = new Set<number>();
  const steps = Math.max(curvePoints, 21);
  for (let i = 0; i < steps; i++) {
    rawSpots.add(minSpot + ((maxSpot - minSpot) * i) / (steps - 1));
  }
  // Inject exact critical breakpoints around liquidation and barrier so the chart renders crisp cliffs
  const eps = entryPrice * 0.0005;
  for (const p of [
    liquidationPrice - eps,
    liquidationPrice,
    liquidationPrice + eps,
    barrierStrike - eps,
    barrierStrike,
    barrierStrike + eps,
    entryPrice,
    markPrice,
  ]) {
    if (p > 0 && p >= minSpot * 0.9 && p <= maxSpot * 1.1) {
      rawSpots.add(p);
    }
  }

  const sortedSpots = [...rawSpots].sort((a, b) => a - b);

  const evalPoint = (spotPrice: number): PayoffCurvePoint => {
    const liquidated =
      side === "long" ? spotPrice <= liquidationPrice : spotPrice >= liquidationPrice;
    const rawPerpPnl =
      side === "long"
        ? baseSize * (spotPrice - entryPrice)
        : baseSize * (entryPrice - spotPrice);
    // At or beyond liquidation, trader loses full initial margin (-initialMarginUsd)
    const unhedgedPerpPnlUsd = liquidated
      ? -initialMarginUsd
      : Math.max(rawPerpPnl, -initialMarginUsd);

    const barrierTriggered =
      hedgeTokenSide === "no" ? spotPrice <= barrierStrike : spotPrice > barrierStrike;
    const binaryPayoutUsd = barrierTriggered ? hedgeShares : 0;
    const binaryHedgePnlUsd = binaryPayoutUsd - hedgeCostUsd;
    const combinedPnlUsd = unhedgedPerpPnlUsd + binaryHedgePnlUsd;

    return {
      spotPrice,
      pctMoveFromEntry: ((spotPrice - entryPrice) / entryPrice) * 100,
      unhedgedPerpPnlUsd,
      binaryHedgePnlUsd,
      combinedPnlUsd,
      liquidated,
      barrierTriggered,
    };
  };

  const payoffCurve = sortedSpots.map(evalPoint);
  const atLiqSpot = side === "long" ? liquidationPrice - eps : liquidationPrice + eps;
  const atLiqPoint = evalPoint(atLiqSpot);

  const maxUnhedgedLossUsd = -initialMarginUsd;
  const hedgedPnLAtLiquidationUsd = atLiqPoint.combinedPnlUsd;
  const liquidationLossSavedUsd = hedgedPnLAtLiquidationUsd - maxUnhedgedLossUsd;

  const breakevenSpotPrice =
    side === "long"
      ? entryPrice + hedgeCostUsd / baseSize
      : Math.max(entryPrice - hedgeCostUsd / baseSize, 0);

  return {
    symbol,
    side,
    entryPrice,
    markPrice,
    notionalUsd,
    baseSize,
    leverage,
    initialMarginUsd,
    maintenanceMarginRatio,
    liquidationPrice,
    distanceToLiqPct,
    barrierStrike,
    hedgeTokenSide,
    hedgeSwapDirection,
    triggerFairProb,
    hedgeSpotPrice,
    hedgeAvgExecPrice,
    hedgeShares,
    hedgeCostUsd,
    hedgeCostRaw,
    hedgeCostPctOfMargin,
    maxUnhedgedLossUsd,
    hedgedPnLAtLiquidationUsd,
    liquidationLossSavedUsd,
    breakevenSpotPrice,
    payoffCurve,
  };
}
