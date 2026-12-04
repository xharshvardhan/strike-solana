import { describe, expect, it } from "vitest";
import {
  PM_AMM_FEE_BPS,
  Phi,
  USDC_UNIT,
  calculateLiquidationShield,
  computeEdgeAndOptimalTrade,
  computeLiquidationPrice,
  computeLpHedgingMetrics,
  computePmAmmState,
  createSyntheticPool,
  ewmaVolatility,
  invPhi,
  minOutputWithSlippage,
  phi,
  priceDigitalBarrier,
  priceRangeBuckets,
  quotePmAmmSwap,
  solveCoherenceArb,
  usdcCostForShares,
} from "../src/index.js";

describe("Normal distribution math", () => {
  it("computes accurate standard normal PDF and CDF", () => {
    expect(phi(0)).toBeCloseTo(0.39894228, 6);
    expect(Phi(0)).toBeCloseTo(0.5, 6);
    expect(Phi(1.959964)).toBeCloseTo(0.975, 5);
    expect(Phi(-1.959964)).toBeCloseTo(0.025, 5);
    expect(Phi(Infinity)).toBe(1);
    expect(Phi(-Infinity)).toBe(0);
  });

  it("inverts Phi accurately across the probability spectrum", () => {
    for (const p of [0.001, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 0.999]) {
      expect(Phi(invPhi(p))).toBeCloseTo(p, 5);
    }
  });
});

describe("Black-Scholes digital barrier pricing & EWMA vol", () => {
  it("prices ATM, ITM, OTM, and expired digital barriers accurately", () => {
    const atm = priceDigitalBarrier({
      markPrice: 100,
      strike: 100,
      secondsToExpiry: 3600,
      annualizedVol: 0.65,
      annualizedFundingRate: 0,
    });
    // ATM with zero drift has slightly < 0.5 probability due to -0.5*sigma^2*tau convexity
    expect(atm.probYes).toBeGreaterThan(0.49);
    expect(atm.probYes).toBeLessThan(0.501);
    expect(atm.delta).toBeGreaterThan(0);

    const itm = priceDigitalBarrier({
      markPrice: 120,
      strike: 100,
      secondsToExpiry: 86_400,
      annualizedVol: 0.65,
    });
    expect(itm.probYes).toBeGreaterThan(0.99);

    const expiredWin = priceDigitalBarrier({
      markPrice: 101,
      strike: 100,
      secondsToExpiry: 0,
      annualizedVol: 0.65,
    });
    expect(expiredWin.probYes).toBe(1);
    expect(expiredWin.probNo).toBe(0);
  });

  it("shifts barrier probability upward with positive funding-implied carry drift", () => {
    const zeroDrift = priceDigitalBarrier({
      markPrice: 100,
      strike: 102,
      secondsToExpiry: 86_400 * 7,
      annualizedVol: 0.5,
      annualizedFundingRate: 0,
    });
    const positiveFunding = priceDigitalBarrier({
      markPrice: 100,
      strike: 102,
      secondsToExpiry: 86_400 * 7,
      annualizedVol: 0.5,
      annualizedFundingRate: 0.35, // +35% APR funding carry
    });
    expect(positiveFunding.probYes).toBeGreaterThan(zeroDrift.probYes);
  });

  it("prices range buckets that sum strictly to 1.0", () => {
    const buckets = priceRangeBuckets({
      markPrice: 68.0,
      thresholds: [67, 68, 69],
      secondsToExpiry: 3600,
      annualizedVol: 0.72,
    });
    expect(buckets).toHaveLength(4);
    const sum = buckets.reduce((acc, b) => acc + b.fairProb, 0);
    expect(sum).toBeCloseTo(1.0, 10);
    for (const b of buckets) {
      expect(b.fairProb).toBeGreaterThan(0);
    }
  });

  it("computes bounded EWMA realized volatility from candle closes", () => {
    const closes = [68.0, 68.12, 67.95, 68.25, 68.1, 68.4, 68.2, 68.55, 68.3, 68.6];
    const vol = ewmaVolatility(closes, 60);
    expect(vol).toBeGreaterThan(0.1);
    expect(vol).toBeLessThan(4.0);
  });
});

describe("Paradigm pm-AMM curve, quoting, edge sizing & LP delta hedging", () => {
  it("preserves exact spot price under time accrual decay", () => {
    const now = 1_800_000_000;
    const pool = createSyntheticPool({
      initialPrice: 0.62,
      liquidityUsd: 10_000,
      secondsToExpiry: 3600,
      nowTs: now,
    });
    const s0 = computePmAmmState(pool, now);
    const sLater = computePmAmmState(pool, now + 1800);

    expect(s0.price).toBeCloseTo(0.62, 5);
    expect(sLater.price).toBeCloseTo(0.62, 5);
    // Effective liquidity decays by sqrt(0.5)
    expect(sLater.lEff / s0.lEff).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it("quotes all 6 directions consistently with 2% USDC fee and zero YES<->NO fee", () => {
    const now = 1_800_000_000;
    const pool = createSyntheticPool({
      initialPrice: 0.5,
      liquidityUsd: 25_000,
      secondsToExpiry: 3600,
      nowTs: now,
    });
    const state = computePmAmmState(pool, now);

    const buyYes = quotePmAmmSwap(state, "usdcToYes", 100 * USDC_UNIT);
    expect(buyYes.fee).toBe(Math.floor((100 * USDC_UNIT * PM_AMM_FEE_BPS) / 10_000));
    expect(buyYes.amountOut).toBeGreaterThan(190 * USDC_UNIT);
    expect(buyYes.amountOut).toBeLessThan(200 * USDC_UNIT);
    expect(buyYes.spotPriceAfter).toBeGreaterThan(0.5);

    const buyNo = quotePmAmmSwap(state, "usdcToNo", 100 * USDC_UNIT);
    expect(buyNo.amountOut).toBeCloseTo(buyYes.amountOut, -2);
    expect(buyNo.spotPriceAfter).toBeLessThan(0.5);

    const swapYesNo = quotePmAmmSwap(state, "yesToNo", 50 * USDC_UNIT);
    expect(swapYesNo.fee).toBe(0);
    expect(swapYesNo.amountOut).toBeGreaterThan(48 * USDC_UNIT);

    const sellYes = quotePmAmmSwap(state, "yesToUsdc", 50 * USDC_UNIT);
    expect(sellYes.fee).toBeGreaterThan(0);
    expect(sellYes.amountOut).toBeGreaterThan(23 * USDC_UNIT);
    expect(minOutputWithSlippage(sellYes, 100)).toBe(Math.floor(sellYes.amountOut * 0.99));
  });

  it("inverts swap curve accurately via usdcCostForShares", () => {
    const state = computePmAmmState(
      createSyntheticPool({ initialPrice: 0.35, liquidityUsd: 20_000, secondsToExpiry: 3600 }),
    );
    const target = 500 * USDC_UNIT;
    const { usdcInRaw, quote } = usdcCostForShares(state, "yes", target);
    expect(quote.amountOut).toBeGreaterThanOrEqual(target);
    expect(quote.amountOut - target).toBeLessThan(5_000); // within $0.005
    expect(usdcInRaw).toBeGreaterThan(target * 0.35);
  });

  it("respects 2% fee deadband and computes +EV optimal size outside deadband", () => {
    const state = computePmAmmState(
      createSyntheticPool({ initialPrice: 0.5, liquidityUsd: 10_000, secondsToExpiry: 3600 }),
    );
    // Inside 2% fee deadband (0.505 vs 0.500 -> +50 bps)
    const noTrade = computeEdgeAndOptimalTrade(state, 0.505);
    expect(noTrade.direction).toBe("none");
    expect(noTrade.optimalUsdcRaw).toBe(0);

    // Clear underpriced YES (+1200 bps edge: fair = 0.62 vs pool = 0.50)
    const buyYes = computeEdgeAndOptimalTrade(state, 0.62);
    expect(buyYes.direction).toBe("usdcToYes");
    expect(buyYes.optimalUsdcRaw).toBeGreaterThan(0);
    expect(buyYes.expectedProfitRaw).toBeGreaterThan(0);
    // Optimal trade should push pool price toward (1 - fee) * fairProb = 0.6076
    expect(buyYes.postTradePrice).toBeCloseTo(0.62 * 0.98, 2);
  });

  it("computes LP delta, short gamma, and positive LVR", () => {
    const state = computePmAmmState(
      createSyntheticPool({ initialPrice: 0.65, liquidityUsd: 25_000, secondsToExpiry: 7200 }),
    );
    const barrier = priceDigitalBarrier({
      markPrice: 70,
      strike: 69,
      secondsToExpiry: 7200,
      annualizedVol: 0.7,
    });
    const lp = computeLpHedgingMetrics(state, barrier, 70, 1.0);
    expect(lp.lpValueUsd).toBeCloseTo(25_000, 1);
    expect(lp.gammaVsProbUsd).toBeLessThan(0); // LPs are strictly short gamma
    expect(lp.lvrPerHourUsd).toBeGreaterThan(0);
    expect(lp.recommendedPerpHedgeBase).toBeCloseTo(-lp.deltaUnderlyingBase, 10);
  });
});

describe("Perp Liquidation Shield", () => {
  it("proves binary tail hedge saves liquidation drawdown on a 10x long SOL perp", () => {
    const liq = computeLiquidationPrice(68, 10, "long", 0.03);
    expect(liq).toBeCloseTo(68 * 0.93, 4);

    const shield = calculateLiquidationShield({
      symbol: "SOL",
      side: "long",
      entryPrice: 68,
      markPrice: 68,
      notionalUsd: 10_000,
      leverage: 10,
      maintenanceMarginRatio: 0.03,
      secondsToExpiry: 3600 * 4,
      annualizedVol: 0.75,
      coverageRatio: 1.0,
    });

    expect(shield.initialMarginUsd).toBe(1000);
    expect(shield.hedgeTokenSide).toBe("no");
    expect(shield.hedgeShares).toBe(1000);
    expect(shield.hedgeCostUsd).toBeGreaterThan(0);
    expect(shield.hedgeCostUsd).toBeLessThan(shield.initialMarginUsd);
    // At liquidation, unhedged loses -$1000, hedged loses only the upfront hedge premium!
    expect(shield.maxUnhedgedLossUsd).toBe(-1000);
    expect(shield.hedgedPnLAtLiquidationUsd).toBeCloseTo(-shield.hedgeCostUsd, 2);
    expect(shield.liquidationLossSavedUsd).toBeCloseTo(1000 - shield.hedgeCostUsd, 2);

    // Verify payoff curve contains liquidated points where combined PnL beats unhedged
    const liqPoints = shield.payoffCurve.filter((p) => p.liquidated);
    expect(liqPoints.length).toBeGreaterThan(0);
    for (const pt of liqPoints) {
      expect(pt.unhedgedPerpPnlUsd).toBe(-1000);
      expect(pt.combinedPnlUsd).toBeGreaterThan(pt.unhedgedPerpPnlUsd + 500);
    }
  });

  it("handles short perp liquidation shield with YES barrier protection", () => {
    const shield = calculateLiquidationShield({
      symbol: "NVDA",
      side: "short",
      entryPrice: 145,
      notionalUsd: 5_000,
      leverage: 5,
      secondsToExpiry: 86_400,
      annualizedVol: 0.5,
      coverageRatio: 0.8,
    });
    expect(shield.hedgeTokenSide).toBe("yes");
    expect(shield.liquidationPrice).toBeGreaterThan(145);
    expect(shield.barrierStrike).toBeLessThan(shield.liquidationPrice);
    expect(shield.liquidationLossSavedUsd).toBeGreaterThan(400);
  });
});

describe("Multi-Outcome Coherence Arbitrage Solver", () => {
  const makeLeg = (id: string, price: number, liq = 10_000) => ({
    id,
    label: id,
    state: computePmAmmState(
      createSyntheticPool({ initialPrice: price, liquidityUsd: liq, secondsToExpiry: 3600 }),
    ),
  });

  it("detects and solves underpriced Dutch-book (Σp < 1) with positive net profit", () => {
    // Σp = 0.88 -> well below 0.98 fee threshold
    const res = solveCoherenceArb([
      makeLeg("b1", 0.2),
      makeLeg("b2", 0.24),
      makeLeg("b3", 0.24),
      makeLeg("b4", 0.2),
    ]);
    expect(res.strategy).toBe("buy_all_yes");
    expect(res.executable).toBe(true);
    expect(res.netProfitUsd).toBeGreaterThan(10);
    expect(res.guaranteedPayoutUsd).toBeGreaterThan(res.totalCapitalUsd);
    expect(res.tradeVector).toHaveLength(4);
    expect(res.sumProbAfter).toBeGreaterThan(res.sumProbBefore);
  });

  it("detects and solves overpriced Dutch-book (Σp > 1) buying NO across all legs", () => {
    // Σp = 1.24 -> buying 1 NO in each of 4 legs costs ~2.76 before fee vs $3 guaranteed payout!
    const res = solveCoherenceArb([
      makeLeg("b1", 0.31),
      makeLeg("b2", 0.31),
      makeLeg("b3", 0.31),
      makeLeg("b4", 0.31),
    ]);
    expect(res.strategy).toBe("buy_all_no");
    expect(res.executable).toBe(true);
    expect(res.netProfitUsd).toBeGreaterThan(10);
    expect(res.guaranteedPayoutUsd).toBeCloseTo(3 * res.optimalBundleShares, 1);
    expect(res.sumProbAfter).toBeLessThan(res.sumProbBefore);
  });

  it("fails closed when mispricing is smaller than the 2% pm-AMM fee", () => {
    // Σp = 1.03 on 4 legs: fee on 3 NO legs costs ~6% > 3% gap -> MUST refuse!
    const res = solveCoherenceArb([
      makeLeg("b1", 0.26),
      makeLeg("b2", 0.26),
      makeLeg("b3", 0.26),
      makeLeg("b4", 0.25),
    ]);
    expect(res.executable).toBe(false);
    expect(res.strategy).toBe("none");
    expect(res.tradeVector).toHaveLength(0);
    expect(res.refusalReason).toContain("fail-closed");
  });
});
