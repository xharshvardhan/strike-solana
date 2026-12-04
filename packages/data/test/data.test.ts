import { describe, expect, it } from "vitest";
import {
  MarketDataEngine,
  TtlCache,
  estimateFallbackVolatility,
  fetchPacificaPrices,
  fetchPhoenixMarkets,
  fetchPhoenixOrderbook,
  fetchPhoenixStats,
} from "../src/index.js";

describe("packages/data unit tests (mocked & cache)", () => {
  it("deduplicates in-flight cache loads and falls back to stale data on error", async () => {
    const cache = new TtlCache<number>(50);
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return 42;
    };

    const [a, b] = await Promise.all([
      cache.getOrLoad("k", loader),
      cache.getOrLoad("k", loader),
    ]);
    expect(a).toBe(42);
    expect(b).toBe(42);
    expect(calls).toBe(1);

    // Expire and fail: must return stale value 42 instead of throwing
    await new Promise((r) => setTimeout(r, 60));
    const fallback = await cache.getOrLoad("k", async () => {
      throw new Error("upstream down");
    });
    expect(fallback).toBe(42);
  });

  it("estimates bounded fallback volatility by asset class", () => {
    const eq = estimateFallbackVolatility("equities", 2.5);
    expect(eq.realizedVol).toBeGreaterThan(0.2);
    expect(eq.realizedVol).toBeLessThan(1.5);
    const crypto = estimateFallbackVolatility("crypto", 0);
    expect(crypto.volSource).toBe("asset_class_default");
    expect(crypto.realizedVol).toBeCloseTo(0.72, 2);
  });

  it("enriches Phoenix + Pacifica payloads via injected fetchImpl", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/v1/view/exchange/markets")) {
        return new Response(
          JSON.stringify([
            {
              symbol: "SOL",
              assetId: 1,
              marketStatus: "active",
              marketPubkey: "SolMarketPubkey111",
              metadata: { name: "Solana", assetClass: "crypto" },
              leverageTiers: [{ maxLeverage: 20, maxSizeBaseLots: 100000, limitOrderRiskFactorBps: 10000 }],
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/v1/markets/stats/latest")) {
        return new Response(
          JSON.stringify({
            markets: [
              {
                symbol: "SOL",
                timestamp_ms: String(Date.now()),
                mark_price: 68.0,
                oracle_price: 67.95,
                prev_day_mark_price: 66.0,
                open_interest: 10000,
                day_volume_usd: 5_000_000,
                day_volume_base: 73500,
                current_funding_rate: 0.001,
                eight_hour_funding_rate: 0.008,
                annualized_funding_rate: 12.0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("pacifica.fi")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                symbol: "SOL",
                mark: "67.90",
                mid: "67.91",
                oracle: "67.93",
                funding: "0.0000125",
                next_funding: "0.0000125",
                open_interest: "5000",
                volume_24h: "2000000",
                yesterday_price: "66.0",
                timestamp: Date.now(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      // Binance klines 404 fallback test
      return new Response("not found", { status: 404 });
    };

    const engine = new MarketDataEngine({ fetchImpl: mockFetch });
    const res = await engine.getEnrichedMarkets({ volSymbols: ["SOL"] });
    expect(res.live).toBe(true);
    expect(res.markets).toHaveLength(1);
    const sol = res.markets[0];
    expect(sol.symbol).toBe("SOL");
    expect(sol.markPrice).toBe(68);
    expect(sol.annualizedFundingRate).toBeCloseTo(0.12, 4);
    expect(sol.pacifica?.venueBasisBps).toBe(Math.round(((68 - 67.9) / 67.9) * 10_000));

    const snap = await engine.captureMultiSourcePrice("SOL");
    expect(snap.healthy).toBe(true);
    expect(snap.sources.length).toBe(3); // phoenix_oracle, phoenix_mark, pacifica_oracle
    expect(snap.medianPrice).toBeCloseTo(67.95, 2);
  });
});

describe.runIf(process.env.RUN_LIVE_TESTS === "1")("packages/data live API integration", () => {
  it("fetches live Phoenix markets, stats, SOL orderbook, and Pacifica prices", async () => {
    const [markets, stats, ob, pacifica] = await Promise.all([
      fetchPhoenixMarkets(),
      fetchPhoenixStats(),
      fetchPhoenixOrderbook("SOL"),
      fetchPacificaPrices(),
    ]);

    expect(markets.length).toBeGreaterThan(50);
    expect(stats.length).toBeGreaterThan(50);
    expect(ob.bids.length).toBeGreaterThan(0);
    expect(ob.asks.length).toBeGreaterThan(0);
    expect(pacifica.length).toBeGreaterThan(20);

    const engine = new MarketDataEngine();
    const enriched = await engine.getEnrichedMarkets({ volSymbols: ["SOL", "BTC"] });
    expect(enriched.live).toBe(true);
    const sol = enriched.markets.find((m) => m.symbol === "SOL");
    expect(sol).toBeDefined();
    expect(sol!.markPrice).toBeGreaterThan(1);
    expect(sol!.realizedVol).toBeGreaterThan(0.05);

    const oracleSnap = await engine.captureMultiSourcePrice("SOL");
    expect(oracleSnap.healthy).toBe(true);
    expect(oracleSnap.sources.length).toBeGreaterThanOrEqual(2);
  });
});
