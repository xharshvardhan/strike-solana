/**
 * Multi-Outcome Coherence Arbitrage Solver (Fee-Aware Dutch-Book Optimizer).
 *
 * For a group of m >= 2 mutually exclusive binary pm-AMM pools (e.g. a 4-bucket
 * price-range group created via `flows.createGroup`):
 *   - If Σ p_i < 1: buy q YES shares in every leg -> guaranteed payout = $q
 *   - If Σ p_i > 1: buy q NO shares in every leg  -> guaranteed payout = $(m - 1) * q
 *
 * Optimizes bundle size q* accounting for the exact 2% USDC protocol fee and
 * nonlinear Gaussian curve impact on EVERY leg. Explicitly fail-closed: refuses
 * execution whenever net guaranteed profit <= minProfitUsd.
 */
import {
  PM_AMM_FEE_BPS,
  type PmAmmState,
  type SwapDirection,
  USDC_UNIT,
  usdcCostForShares,
} from "./pm-amm.js";

export interface CoherenceLegInput {
  id: string;
  label: string;
  state: PmAmmState;
  /** Optional perp-implied fair probability Φ(d2) for diagnostics. */
  fairProb?: number;
}

export interface CoherenceTradeLeg {
  id: string;
  label: string;
  direction: SwapDirection;
  usdcInRaw: number;
  usdcInUsd: number;
  expectedSharesOutRaw: number;
  expectedSharesOut: number;
  prePrice: number;
  postPrice: number;
  fairProb?: number;
}

export interface CoherenceArbResult {
  strategy: "buy_all_yes" | "buy_all_no" | "none";
  /** Whether a strictly positive risk-free profit exists after 2% fees & slippage. */
  executable: boolean;
  /** Explicit fail-closed reason when executable is false. */
  refusalReason?: string;
  /** Sum of pre-trade YES prices Σ p_i. */
  sumProbBefore: number;
  /** Sum of post-trade YES prices Σ p_i'. */
  sumProbAfter: number;
  /** Signed coherence violation (Σ p_i - 1) in basis points. */
  coherenceViolationBps: number;
  /** Optimal bundle share size q* (human shares per leg). */
  optimalBundleShares: number;
  /** Total USDC capital deployed across all legs. */
  totalCapitalUsd: number;
  /** Guaranteed settlement payout in mUSDC regardless of which bucket wins. */
  guaranteedPayoutUsd: number;
  /** Guaranteed net risk-free profit after 2% pm-AMM fees and price impact. */
  netProfitUsd: number;
  /** Net risk-free ROI in basis points. */
  netRoiBps: number;
  /** Exact per-leg trade vector ready for atomic execution. */
  tradeVector: CoherenceTradeLeg[];
}

export interface CoherenceSolverOptions {
  /** Minimum net guaranteed profit (USD) required to execute (default $0.05). */
  minProfitUsd?: number;
  /** Max bundle share size to search (human shares, default 50_000). */
  maxBundleShares?: number;
  /** Protocol fee bps on USDC leg (default 200 = 2%). */
  feeBps?: number;
}

/**
 * Solve the exact fee-aware Dutch-book coherence arbitrage across m mutually exclusive legs.
 */
export function solveCoherenceArb(
  legs: readonly CoherenceLegInput[],
  options: CoherenceSolverOptions = {},
): CoherenceArbResult {
  const { minProfitUsd = 0.05, maxBundleShares = 50_000, feeBps = PM_AMM_FEE_BPS } = options;

  if (legs.length < 2) {
    throw new Error("Coherence solver requires at least 2 mutually exclusive legs");
  }

  const m = legs.length;
  const sumProbBefore = legs.reduce((acc, l) => acc + l.state.price, 0);
  const coherenceViolationBps = Math.round((sumProbBefore - 1) * 10_000);

  // Check if any leg is untradeable
  const blocked = legs.find((l) => l.state.resolved || l.state.expired || l.state.lEff <= 0);
  if (blocked) {
    return {
      strategy: "none",
      executable: false,
      refusalReason: `Leg "${blocked.label}" is resolved, expired, or has zero liquidity`,
      sumProbBefore,
      sumProbAfter: sumProbBefore,
      coherenceViolationBps,
      optimalBundleShares: 0,
      totalCapitalUsd: 0,
      guaranteedPayoutUsd: 0,
      netProfitUsd: 0,
      netRoiBps: 0,
      tradeVector: [],
    };
  }

  const feeRate = feeBps / 10_000;
  // Marginal unit cost of 1 bundle before slippage:
  //   Buy all YES: cost = (Σ p_i) / (1 - fee), payout = 1
  //   Buy all NO:  cost = (m - Σ p_i) / (1 - fee), payout = m - 1
  const buyYesMarginalCost = sumProbBefore / (1 - feeRate);
  const buyNoMarginalCost = (m - sumProbBefore) / (1 - feeRate);

  const buyYesEdge = 1 - buyYesMarginalCost;
  const buyNoEdge = m - 1 - buyNoMarginalCost;

  let strategy: "buy_all_yes" | "buy_all_no" | "none" = "none";
  let side: "yes" | "no" = "yes";
  let payoutPerShare = 1;

  if (buyYesEdge > 0 && buyYesEdge >= buyNoEdge) {
    strategy = "buy_all_yes";
    side = "yes";
    payoutPerShare = 1;
  } else if (buyNoEdge > 0) {
    strategy = "buy_all_no";
    side = "no";
    payoutPerShare = m - 1;
  }

  if (strategy === "none") {
    const needed =
      sumProbBefore < 1
        ? `Σp=${sumProbBefore.toFixed(4)} must be < ${(1 - feeRate).toFixed(4)}`
        : `Σp=${sumProbBefore.toFixed(4)} must be > ${(1 + (m - 1) * feeRate).toFixed(4)}`;
    return {
      strategy: "none",
      executable: false,
      refusalReason: `Fee deadband (${(feeRate * 100).toFixed(1)}% pm-AMM fee) absorbs coherence gap (${needed}) — fail-closed refusal`,
      sumProbBefore,
      sumProbAfter: sumProbBefore,
      coherenceViolationBps,
      optimalBundleShares: 0,
      totalCapitalUsd: 0,
      guaranteedPayoutUsd: 0,
      netProfitUsd: 0,
      netRoiBps: 0,
      tradeVector: [],
    };
  }

  const evalBundle = (sharesRaw: number) => {
    const q = Math.max(0, Math.round(sharesRaw));
    if (q === 0) {
      return { profitRaw: 0, costRaw: 0, payoutRaw: 0, quotes: [] as ReturnType<typeof usdcCostForShares>[] };
    }
    const quotes = legs.map((leg) => usdcCostForShares(leg.state, side, q, feeBps));
    const costRaw = quotes.reduce((sum, item) => sum + item.usdcInRaw, 0);
    // Conservative guaranteed payout uses minimum shares received across legs
    const minShares = quotes.reduce(
      (min, item) => Math.min(min, item.quote.amountOut),
      Number.POSITIVE_INFINITY,
    );
    const payoutRaw = payoutPerShare * minShares;
    return { profitRaw: payoutRaw - costRaw, costRaw, payoutRaw, quotes };
  };

  // Scale upper search bound to pool liquidity so search converges fast and accurately
  const minLEff = legs.reduce((min, l) => Math.min(min, l.state.lEff), Number.POSITIVE_INFINITY);
  let a = 0;
  let b = Math.min(maxBundleShares * USDC_UNIT, Math.max(minLEff * 4, 100 * USDC_UNIT));
  const invPhiGold = (Math.sqrt(5) - 1) / 2;
  let c = b - invPhiGold * (b - a);
  let d = a + invPhiGold * (b - a);
  let fc = evalBundle(c).profitRaw;
  let fd = evalBundle(d).profitRaw;

  for (let i = 0; i < 45 && b - a > 5_000; i++) {
    if (fc < fd) {
      a = c;
      c = d;
      fc = fd;
      d = a + invPhiGold * (b - a);
      fd = evalBundle(d).profitRaw;
    } else {
      b = d;
      d = c;
      fd = fc;
      c = b - invPhiGold * (b - a);
      fc = evalBundle(c).profitRaw;
    }
  }

  const optimalSharesRaw = Math.max(0, Math.round(0.5 * (a + b)));
  const best = evalBundle(optimalSharesRaw);

  const totalCapitalUsd = best.costRaw / USDC_UNIT;
  const guaranteedPayoutUsd = best.payoutRaw / USDC_UNIT;
  const netProfitUsd = best.profitRaw / USDC_UNIT;
  const netRoiBps = totalCapitalUsd > 0 ? Math.round((netProfitUsd / totalCapitalUsd) * 10_000) : 0;

  const direction: SwapDirection = side === "yes" ? "usdcToYes" : "usdcToNo";
  const tradeVector: CoherenceTradeLeg[] = legs.map((leg, idx) => {
    const item = best.quotes[idx];
    return {
      id: leg.id,
      label: leg.label,
      direction,
      usdcInRaw: item ? item.usdcInRaw : 0,
      usdcInUsd: item ? item.usdcInRaw / USDC_UNIT : 0,
      expectedSharesOutRaw: item ? item.quote.amountOut : 0,
      expectedSharesOut: item ? item.quote.amountOut / USDC_UNIT : 0,
      prePrice: leg.state.price,
      postPrice: item ? item.quote.spotPriceAfter : leg.state.price,
      fairProb: leg.fairProb,
    };
  });

  const sumProbAfter = tradeVector.reduce((sum, leg) => sum + leg.postPrice, 0);
  const executable = netProfitUsd >= minProfitUsd && optimalSharesRaw > 0;

  return {
    strategy,
    executable,
    refusalReason: executable
      ? undefined
      : `Net guaranteed profit $${netProfitUsd.toFixed(4)} below minimum threshold $${minProfitUsd.toFixed(2)} — fail-closed refusal`,
    sumProbBefore,
    sumProbAfter,
    coherenceViolationBps,
    optimalBundleShares: optimalSharesRaw / USDC_UNIT,
    totalCapitalUsd,
    guaranteedPayoutUsd,
    netProfitUsd,
    netRoiBps,
    tradeVector: executable ? tradeVector : [],
  };
}
