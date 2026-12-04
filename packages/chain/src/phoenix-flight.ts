/**
 * Unsigned Phoenix Perpetuals + Flight Builder Code Transaction Builder
 * powered by `@ellipsis-labs/rise@0.12.1`.
 *
 * Strictly constructs UNSIGNED Solana transactions for mainnet inspection &
 * wallet signing (e.g. Solflare / Phantom). NEVER signs or broadcasts mainnet funds.
 */
import * as rise from "@ellipsis-labs/rise";
import {
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { PerpSide } from "@strike/quant";

/**
 * Verified Phoenix Mainnet exchange accounts (from `GET https://perp-api.phoenix.trade/v1/view/exchange`).
 */
export const PHOENIX_MAINNET_KEYS = {
  phoenixProgramAddress: "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih",
  logAuthorityAddress: "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS",
  globalConfigurationAddress: "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ",
  perpAssetMap: "2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC",
  globalTraderIndex: ["HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK"] as const,
  activeTraderBuffer: ["2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok"] as const,
  flightProgramAddress: rise.flight.FLIGHT_PROGRAM_ADDRESS as string,
  /** STRIKE demo Flight builder authority pubkey (can be overridden with registered Flight authority). */
  defaultFlightBuilderAuthority: "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ",
} as const;

export interface BuildPhoenixFlightOrderInput {
  /** Trader wallet public key (base58). */
  traderPubkey: string;
  /** Phoenix symbol (e.g. "SOL", "BTC", "NVDA"). */
  symbol: string;
  /** Position direction. */
  side: PerpSide;
  /** Order quantity in base asset units (e.g. 14.5 SOL). */
  baseSize: number;
  /** Reference mark price in USD (used for IOC aggressive limit tick calculation). */
  markPrice: number;
  /** Live Phoenix market account pubkey (from `perp-api.phoenix.trade/v1/view/exchange/markets`). */
  marketPubkey: string;
  /** Live Phoenix spline account pubkey. */
  splinePubkey: string;
  /** Market tickSize (default 10). */
  tickSize?: number;
  /** Market baseLotsDecimals (default 3 -> 1 base unit = 1000 base lots). */
  baseLotsDecimals?: number;
  /** Slippage tolerance in bps for IOC price limit (default 150 = 1.5%). */
  slippageBps?: number;
  /** Reduce-only flag (default false). */
  reduceOnly?: boolean;
  /** Wrap instruction through Phoenix Flight builder code proxy (default true). */
  wrapWithFlight?: boolean;
  /** Optional Flight builder authority pubkey (base58). */
  builderAuthority?: string;
  /** Optional Flight builder fee override in bps (default 2n = 2 bps). */
  builderFeeBps?: number;
  /** Optional recent blockhash for serialization (defaults to placeholder blockhash for unsigned preview). */
  recentBlockhash?: string;
}

export interface UnsignedPhoenixFlightOrder {
  network: "solana-mainnet-beta";
  status: "unsigned_preview";
  symbol: string;
  side: PerpSide;
  flightWrapped: boolean;
  outerProgramId: string;
  phoenixProgramId: string;
  flightProgramId: string;
  builderAuthority: string;
  builderFeeBps: number;
  traderPubkey: string;
  traderAccountPda: string;
  marketPubkey: string;
  splinePubkey: string;
  orderPacket: {
    side: "Bid" | "Ask";
    numBaseLots: string;
    priceInTicks: string;
    slippageBps: number;
    reduceOnly: boolean;
    clientOrderId: string;
  };
  accountsCount: number;
  accountKeysPreview: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  instructionByteLength: number;
  instructionDataHex: string;
  /** Base64-encoded unsigned legacy Solana Transaction ready for inspection or wallet signing. */
  unsignedTxBase64: string;
}

interface KitInstructionLike {
  programAddress: string;
  accounts?: ReadonlyArray<{ address: string; role: number }>;
  data?: Uint8Array;
}

function kitIxToWeb3Ix(ix: KitInstructionLike): TransactionInstruction {
  // @solana/kit AccountRole bitmask: 0=READONLY, 1=WRITABLE, 2=READONLY_SIGNER, 3=WRITABLE_SIGNER
  const keys = (ix.accounts ?? []).map((acc) => ({
    pubkey: new PublicKey(acc.address),
    isWritable: (acc.role & 1) === 1,
    isSigner: (acc.role & 2) === 2,
  }));
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys,
    data: Buffer.from(ix.data ?? new Uint8Array()),
  });
}

/**
 * Construct an authentic unsigned Phoenix Perpetuals IOC order instruction via
 * `@ellipsis-labs/rise`, optionally wrapped with Phoenix Flight builder-code routing.
 */
export async function buildUnsignedPhoenixFlightOrder(
  input: BuildPhoenixFlightOrderInput,
): Promise<UnsignedPhoenixFlightOrder> {
  const {
    traderPubkey,
    symbol,
    side,
    baseSize,
    markPrice,
    marketPubkey,
    splinePubkey,
    tickSize = 10,
    baseLotsDecimals = 3,
    slippageBps = 150,
    reduceOnly = false,
    wrapWithFlight = true,
    builderAuthority = PHOENIX_MAINNET_KEYS.defaultFlightBuilderAuthority,
    builderFeeBps = 2,
    recentBlockhash = "11111111111111111111111111111111",
  } = input;

  if (baseSize <= 0 || markPrice <= 0) {
    throw new Error("baseSize and markPrice must be strictly positive");
  }

  // Validate pubkeys cleanly up front
  const traderPk = new PublicKey(traderPubkey);
  const marketPk = new PublicKey(marketPubkey);
  const splinePk = new PublicKey(splinePubkey);
  const builderPk = new PublicKey(builderAuthority);

  const phoenixProgramAddr =
    PHOENIX_MAINNET_KEYS.phoenixProgramAddress as rise.PhoenixProgramAddress;

  // Derive deterministic trader subaccount PDA using @ellipsis-labs/rise
  const traderDerivations = rise.deriveTraderAddresses(
    traderPk.toBase58() as rise.Authority,
    0,
    0,
    phoenixProgramAddr,
  );
  const traderAccountPda = await traderDerivations.traderAccount();

  const lotsPerBase = Math.pow(10, Math.max(0, Math.min(baseLotsDecimals, 6)));
  const rawBaseLots = BigInt(Math.max(1, Math.round(baseSize * lotsPerBase)));

  // Calculate aggressive IOC limit tick with slippage protection
  const slippageMult =
    side === "long" ? 1 + slippageBps / 10_000 : Math.max(0.01, 1 - slippageBps / 10_000);
  const limitUsd = markPrice * slippageMult;
  // Convert USD price into integer ticks using market tickSize (quote lots per tick = 10^6 / tickSize)
  const rawTicks = BigInt(Math.max(1, Math.round((limitUsd * 1_000_000) / Math.max(tickSize, 1))));
  const clientOrderId = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 999));

  const orderPacket: rise.ImmediateOrCancelOrderPacket = {
    side: side === "long" ? rise.Side.Bid : rise.Side.Ask,
    priceInTicks: rise.ticks(rawTicks),
    numBaseLots: rise.baseLots(rawBaseLots),
    numQuoteLots: null,
    minBaseLotsToFill: rise.baseLots(0n),
    minQuoteLotsToFill: rise.quoteLots(0n),
    selfTradeBehavior: rise.SelfTradeBehavior.DecrementTake,
    matchLimit: 64n,
    clientOrderId,
    lastValidSlot: null,
    orderFlags: reduceOnly ? rise.OrderFlags.ReduceOnly : rise.OrderFlags.None,
    cancelExisting: false,
  };

  // Build authentic inner Phoenix PlaceMarketOrder instruction
  const innerIx = rise.buildPlaceMarketOrderIx({
    programAddress: phoenixProgramAddr,
    logAuthorityAddress: PHOENIX_MAINNET_KEYS.logAuthorityAddress as rise.LogAuthorityAddress,
    globalConfigurationAddress:
      PHOENIX_MAINNET_KEYS.globalConfigurationAddress as rise.GlobalConfigurationAddress,
    trader: traderPk.toBase58() as rise.Authority,
    traderAccount: traderAccountPda,
    perpAssetMap: PHOENIX_MAINNET_KEYS.perpAssetMap as rise.PerpAssetMapAddress,
    globalTraderIndex: [
      ...PHOENIX_MAINNET_KEYS.globalTraderIndex,
    ] as unknown as rise.GlobalTraderIndexAddressArray,
    activeTraderBuffer: [
      ...PHOENIX_MAINNET_KEYS.activeTraderBuffer,
    ] as unknown as rise.ActiveTraderBufferAddressArray,
    orderbook: marketPk.toBase58() as rise.MarketAddress,
    splineCollection: splinePk.toBase58() as rise.SplineCollectionAddress,
    orderPacket,
  });

  let finalIx: KitInstructionLike = innerIx as unknown as KitInstructionLike;
  let flightWrapped = false;

  if (wrapWithFlight) {
    const wrapped = await rise.flight.wrapInstructionWithFlight({
      phoenixInstruction: innerIx,
      signer: traderPk.toBase58() as rise.Authority,
      phoenixProgramAddress: phoenixProgramAddr,
      flight: {
        builderAuthority: builderPk.toBase58() as rise.Authority,
        builderPdaIndex: 0,
        builderSubaccountIndex: 0,
        feeBpsOverride: BigInt(Math.max(0, Math.round(builderFeeBps))),
      },
      resolveFeeCollectorTraderAddress: async (pdaIdx, subIdx) =>
        rise
          .deriveTraderAddresses(
            builderPk.toBase58() as rise.Authority,
            pdaIdx,
            subIdx,
            phoenixProgramAddr,
          )
          .traderAccount(),
    });
    finalIx = wrapped as unknown as KitInstructionLike;
    flightWrapped = true;
  }

  const web3Ix = kitIxToWeb3Ix(finalIx);
  const tx = new Transaction({
    feePayer: traderPk,
    recentBlockhash,
  });
  tx.add(web3Ix);

  const unsignedTxBase64 = tx
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString("base64");

  const dataHex = Buffer.from(web3Ix.data).toString("hex");

  return {
    network: "solana-mainnet-beta",
    status: "unsigned_preview",
    symbol: symbol.toUpperCase(),
    side,
    flightWrapped,
    outerProgramId: web3Ix.programId.toBase58(),
    phoenixProgramId: PHOENIX_MAINNET_KEYS.phoenixProgramAddress,
    flightProgramId: PHOENIX_MAINNET_KEYS.flightProgramAddress,
    builderAuthority: builderPk.toBase58(),
    builderFeeBps,
    traderPubkey: traderPk.toBase58(),
    traderAccountPda: String(traderAccountPda),
    marketPubkey: marketPk.toBase58(),
    splinePubkey: splinePk.toBase58(),
    orderPacket: {
      side: side === "long" ? "Bid" : "Ask",
      numBaseLots: rawBaseLots.toString(),
      priceInTicks: rawTicks.toString(),
      slippageBps,
      reduceOnly,
      clientOrderId: clientOrderId.toString(),
    },
    accountsCount: web3Ix.keys.length,
    accountKeysPreview: web3Ix.keys.slice(0, 10).map((k) => ({
      pubkey: k.pubkey.toBase58(),
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    instructionByteLength: web3Ix.data.length,
    instructionDataHex: dataHex,
    unsignedTxBase64,
  };
}
