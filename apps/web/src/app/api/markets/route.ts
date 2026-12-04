import { Connection } from "@solana/web3.js";
import {
  type DecodedOnChainMarket,
  PREDICT_DEVNET,
  createReadOnlyDevnetPmAmmClient,
  fetchActiveDevnetMarkets,
} from "@strike/chain";
import { defaultMarketDataEngine } from "@strike/data";
import {
  computeEdgeAndOptimalTrade,
  computeLpHedgingMetrics,
  computePmAmmState,
  createSyntheticPool,
  priceDigitalBarrier,
} from "@strike/quant";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

let cachedDevnetPools: { data: DecodedOnChainMarket[]; expiresAt: number } | null = null;

async function getCachedDevnetPools(): Promise<DecodedOnChainMarket[]> {
  const now = Date.now();
  if (cachedDevnetPools && now < cachedDevnetPools.expiresAt) {
    return cachedDevnetPools.data;
  }
  try {
    const conn = new Connection(PREDICT_DEVNET.rpc, "confirmed");
    const ro = createReadOnlyDevnetPmAmmClient(conn);
    const pools = await fetchActiveDevnetMarkets(ro, { limit: 20 });
    cachedDevnetPools = { data: pools, expiresAt: now + 12_000 };
    return pools;
  } catch {
    return cachedDevnetPools?.data ?? [];
  }
}

const FLAGSHIP_SYMBOLS = [
  "SOL",
  "BTC",
  "ETH",
  "NVDA",
  "TSLA",
  "SPCX",
  "OPEN",
  "ANT",
  "AAPL",
  "SUI",
  "HYPE",
  "XRP",
  "GOLD",
  "SILVER",
];

function niceStrike(markPrice: number, offsetPct: number): number {
  const raw = markPrice * (1 + offsetPct);
  if (raw >= 10_000) return Math.round(raw / 100) * 100;
  if (raw >= 1000) return Math.round(raw / 10) * 10;
  if (raw >= 100) return Math.round(raw * 2) / 2;
  if (raw >= 10) return Math.round(raw * 10) / 10;
  if (raw >= 1) return Math.round(raw * 100) / 100;
  return Number(raw.toPrecision(4));
}

export async function GET() {
  try {
    const [enrichedRes, devnetPools] = await Promise.all([
      defaultMarketDataEngine.getEnrichedMarkets({
        volSymbols: ["SOL", "BTC", "ETH", "SUI", "HYPE", "XRP", "DOGE"],
        allowFallback: true,
      }),
      getCachedDevnetPools(),
    ]);

    const allMarkets = enrichedRes.markets;
    const bySymbol = new Map(allMarkets.map((m) => [m.symbol.toUpperCase(), m]));

    // Pick flagship symbols first, then top volume markets up to 16 featured barrier boards
    const featuredSymbols: string[] = [];
    for (const sym of FLAGSHIP_SYMBOLS) {
      if (bySymbol.has(sym)) featuredSymbols.push(sym);
    }
    for (const m of allMarkets) {
      if (featuredSymbols.length >= 16) break;
      if (!featuredSymbols.includes(m.symbol)) featuredSymbols.push(m.symbol);
    }

    const nowTs = Math.floor(Date.now() / 1000);
    const strikeOffsets = [0.008, -0.006, 0.012, 0.01, -0.01, 0.015];
    const horizons = [3600, 3600, 14_400, 86_400, 86_400, 86_400];

    const barrierBoards = featuredSymbols.map((sym, idx) => {
      const perp = bySymbol.get(sym)!;
      const offset = strikeOffsets[idx % strikeOffsets.length];
      const horizonSecs = horizons[idx % horizons.length];
      const strike = niceStrike(perp.markPrice, offset);

      const barrier = priceDigitalBarrier({
        markPrice: perp.markPrice,
        strike,
        secondsToExpiry: horizonSecs,
        annualizedVol: perp.realizedVol,
        annualizedFundingRate: perp.annualizedFundingRate,
        isAfterHours: perp.isAfterHours,
      });

      // Pair with a real live Solana Devnet pm-AMM pool when available so judges can execute 1-tap swaps immediately
      const livePool = devnetPools.length > 0 ? devnetPools[idx % devnetPools.length] : null;
      const poolState =
        livePool?.state ??
        computePmAmmState(
          createSyntheticPool({
            // Slight realistic retail flow skew for preview if RPC has zero active pools
            initialPrice: Math.min(0.92, Math.max(0.08, barrier.probYes + (idx % 2 === 0 ? -0.055 : 0.048))),
            liquidityUsd: 12_000,
            secondsToExpiry: horizonSecs,
            nowTs,
          }),
          nowTs,
        );

      const edge = computeEdgeAndOptimalTrade(poolState, barrier.probYes);
      const lpMetrics = computeLpHedgingMetrics(poolState, barrier, perp.markPrice, 1.0);

      return {
        id: `${sym}-${horizonSecs}`,
        symbol: sym,
        name: perp.name,
        assetClass: perp.assetClass,
        question: `${sym} > $${strike.toLocaleString("en-US", { maximumFractionDigits: 4 })} in ${horizonSecs >= 86_400 ? "24h" : `${Math.round(horizonSecs / 3600)}h`}`,
        strike,
        horizonSecs,
        perp,
        barrier,
        pmAmm: {
          liveOnDevnet: livePool !== null,
          marketPda: livePool?.publicKey ?? null,
          onChainName: livePool?.name ?? null,
          solscanUrl: livePool?.solscanUrl ?? null,
          endTs: livePool?.endTs ?? nowTs + horizonSecs,
          state: poolState,
        },
        edge,
        lpMetrics,
      };
    });

    return NextResponse.json({
      livePerpsFeed: enrichedRes.live,
      sourceErrors: enrichedRes.sourceErrors,
      totalPhoenixMarkets: allMarkets.length,
      activeDevnetPoolsCount: devnetPools.length,
      devnetPools: devnetPools.slice(0, 12),
      barrierBoards,
      allPerpMarkets: allMarkets.map((m) => ({
        symbol: m.symbol,
        name: m.name,
        assetClass: m.assetClass,
        markPrice: m.markPrice,
        oraclePrice: m.oraclePrice,
        change24hPct: m.change24hPct,
        dayVolumeUsd: m.dayVolumeUsd,
        openInterestUsd: m.openInterestUsd,
        annualizedFundingRate: m.annualizedFundingRate,
        maxLeverage: m.maxLeverage,
        maintenanceMarginRatio: m.maintenanceMarginRatio,
        realizedVol: m.realizedVol,
        volSource: m.volSource,
        isAfterHours: m.isAfterHours,
        pacifica: m.pacifica,
      })),
      generatedAtMs: Date.now(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load market data" },
      { status: 500 },
    );
  }
}
