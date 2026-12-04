import type {
  DigitalBarrierOutput,
  EdgeSizingResult,
  LpHedgingMetrics,
  PmAmmState,
} from "@strike/quant";
import type { AssetClass, EnrichedPerpMarket } from "@strike/data";
import type { DecodedOnChainMarket } from "@strike/chain/browser";

export interface BarrierBoardItem {
  id: string;
  symbol: string;
  name: string;
  assetClass: AssetClass;
  question: string;
  strike: number;
  horizonSecs: number;
  perp: EnrichedPerpMarket;
  barrier: DigitalBarrierOutput;
  pmAmm: {
    liveOnDevnet: boolean;
    marketPda: string | null;
    onChainName: string | null;
    solscanUrl: string | null;
    endTs: number;
    state: PmAmmState;
  };
  edge: EdgeSizingResult;
  lpMetrics: LpHedgingMetrics;
}

export interface CompactPerpMarket {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  markPrice: number;
  oraclePrice: number;
  change24hPct: number;
  dayVolumeUsd: number;
  openInterestUsd: number;
  annualizedFundingRate: number;
  maxLeverage: number;
  maintenanceMarginRatio: number;
  realizedVol: number;
  volSource: string;
  isAfterHours: boolean;
  pacifica: EnrichedPerpMarket["pacifica"];
}

export interface MarketsApiResponse {
  livePerpsFeed: boolean;
  sourceErrors: string[];
  totalPhoenixMarkets: number;
  activeDevnetPoolsCount: number;
  devnetPools: DecodedOnChainMarket[];
  barrierBoards: BarrierBoardItem[];
  allPerpMarkets: CompactPerpMarket[];
  generatedAtMs: number;
}

export interface CreatedBurnerMarket {
  marketPda: string;
  name: string;
  symbol: string;
  strike: number;
  endTs: number;
  createTx: string;
}
