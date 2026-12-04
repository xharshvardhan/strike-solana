import { buildUnsignedPhoenixFlightOrder } from "@strike/chain";
import { defaultMarketDataEngine } from "@strike/data";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

interface FlightOrderRequestBody {
  traderPubkey: string;
  symbol: string;
  side: "long" | "short";
  baseSize: number;
  markPrice: number;
  slippageBps?: number;
  reduceOnly?: boolean;
  wrapWithFlight?: boolean;
  builderFeeBps?: number;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as FlightOrderRequestBody;
    if (!body.traderPubkey || !body.symbol || !body.baseSize || !body.markPrice) {
      return NextResponse.json(
        { error: "Missing required fields: traderPubkey, symbol, baseSize, markPrice" },
        { status: 400 },
      );
    }

    const metas = await defaultMarketDataEngine.getPhoenixMeta();
    const meta = metas.find((m) => m.symbol.toUpperCase() === body.symbol.toUpperCase());

    if (!meta || !meta.marketPubkey || !meta.splinePubkey) {
      return NextResponse.json(
        { error: `Phoenix market metadata not found for symbol "${body.symbol}"` },
        { status: 404 },
      );
    }

    const order = await buildUnsignedPhoenixFlightOrder({
      traderPubkey: body.traderPubkey,
      symbol: meta.symbol,
      side: body.side === "short" ? "short" : "long",
      baseSize: Number(body.baseSize),
      markPrice: Number(body.markPrice),
      marketPubkey: meta.marketPubkey,
      splinePubkey: meta.splinePubkey,
      tickSize: meta.tickSize,
      baseLotsDecimals: meta.baseLotsDecimals,
      slippageBps: body.slippageBps ?? 150,
      reduceOnly: Boolean(body.reduceOnly),
      wrapWithFlight: body.wrapWithFlight ?? true,
      builderFeeBps: body.builderFeeBps ?? 2,
    });

    return NextResponse.json(order);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to build unsigned Phoenix Flight order" },
      { status: 500 },
    );
  }
}
