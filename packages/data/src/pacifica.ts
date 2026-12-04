/**
 * Zero-auth live market data adapter for Pacifica Perps (`api.pacifica.fi`).
 * Used for cross-venue Solana funding/basis comparison and multi-oracle settlement.
 */
import { fetchJsonWithTimeout } from "./cache.js";
import type { PacificaPrice } from "./types.js";

export const PACIFICA_API_BASE = "https://api.pacifica.fi";

interface RawPacificaResponse {
  success: boolean;
  data: Array<{
    symbol: string;
    mark: string;
    mid: string;
    oracle: string;
    funding: string;
    next_funding: string;
    open_interest: string;
    volume_24h: string;
    yesterday_price: string;
    timestamp: number;
  }>;
}

export async function fetchPacificaPrices(
  baseUrl = PACIFICA_API_BASE,
  fetchImpl: typeof fetch = fetch,
): Promise<PacificaPrice[]> {
  const res = await fetchJsonWithTimeout<RawPacificaResponse>(
    `${baseUrl}/api/v1/info/prices`,
    8_000,
    fetchImpl,
  );

  if (!res.success || !Array.isArray(res.data)) {
    throw new Error("Pacifica /api/v1/info/prices returned unsuccessful payload");
  }

  return res.data.map((item) => {
    const fundingRate = Number(item.funding ?? 0);
    // Pacifica reports hourly funding rate (e.g. 0.0000125/hr -> ~10.96% APR)
    const annualizedFundingRate = fundingRate * 24 * 365.25;
    return {
      symbol: item.symbol.toUpperCase(),
      markPrice: Number(item.mark ?? 0),
      midPrice: Number(item.mid ?? item.mark ?? 0),
      oraclePrice: Number(item.oracle ?? item.mark ?? 0),
      fundingRate,
      nextFundingRate: Number(item.next_funding ?? fundingRate),
      annualizedFundingRate,
      openInterest: Number(item.open_interest ?? 0),
      volume24h: Number(item.volume_24h ?? 0),
      yesterdayPrice: Number(item.yesterday_price ?? 0),
      timestampMs: Number(item.timestamp ?? Date.now()),
    };
  });
}
