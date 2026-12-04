/**
 * Solana Devnet PREDICT pm-AMM client wrapper, burner faucet funding,
 * batched market reads, accrual-aware swap execution, and atomic multi-leg ix builder.
 */
import { AnchorProvider } from "@anchor-lang/core";
import {
  type MarketAccount,
  PmAmmClient,
  type SwapDirection,
  decodeName,
} from "@pm-amm/sdk";
import { i80f48ToNumber } from "@pm-amm/sdk/math";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  type TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  type PmAmmState,
  type PmAmmSwapQuote,
  computePmAmmState,
  minOutputWithSlippage,
  quotePmAmmSwap,
} from "@strike/quant";
import { PREDICT_DEVNET, solscanAccountUrl, solscanTxUrl } from "./constants.js";

export interface WalletBalances {
  sol: number;
  usdc: number;
}

export type FaucetFundResult =
  | { funded: true; signature: string; solscanUrl: string; usdc: number; sol: number }
  | { funded: false; reason: string; retryAfterSecs?: number };

export interface DecodedOnChainMarket {
  publicKey: string;
  name: string;
  authority: string;
  yesMint: string;
  noMint: string;
  endTs: number;
  lastAccrualTs: number;
  state: PmAmmState;
  solscanUrl: string;
}

/** Anchor Wallet adapter backed by an in-memory Solana Keypair (devnet burner / oracle / keeper). */
export function keypairWallet(kp: Keypair) {
  const sign = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if (tx instanceof VersionedTransaction) {
      tx.sign([kp]);
    } else {
      tx.partialSign(kp);
    }
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async <T extends Transaction | VersionedTransaction>(tx: T) => sign(tx),
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]) =>
      txs.map(sign),
  };
}

/** Create a signing PmAmmClient bound to Solana Devnet PREDICT pm-AMM. */
export function createDevnetPmAmmClient(connection: Connection, kp: Keypair): PmAmmClient {
  const provider = new AnchorProvider(connection, keypairWallet(kp), {
    commitment: "confirmed",
  });
  return PmAmmClient.fromProvider(provider, PREDICT_DEVNET.programId, PREDICT_DEVNET.usdcMint);
}

/** Create a read-only PmAmmClient bound to Solana Devnet PREDICT pm-AMM. */
export function createReadOnlyDevnetPmAmmClient(connection: Connection): PmAmmClient {
  return PmAmmClient.readOnly(connection, PREDICT_DEVNET.programId, PREDICT_DEVNET.usdcMint, {
    commitment: "confirmed",
  });
}

/** Read SOL and mUSDC (6-dp) balances for a devnet wallet. */
export async function getDevnetBalances(
  connection: Connection,
  owner: PublicKey,
): Promise<WalletBalances> {
  const usdcAta = getAssociatedTokenAddressSync(PREDICT_DEVNET.usdcMint, owner);
  const [lamports, usdc] = await Promise.all([
    connection.getBalance(owner, "confirmed"),
    connection
      .getTokenAccountBalance(usdcAta, "confirmed")
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0),
  ]);
  return {
    sol: lamports / LAMPORTS_PER_SOL,
    usdc,
  };
}

/**
 * Request 1,000 mUSDC + 0.02 devnet SOL from PREDICT's CORS-enabled devnet faucet.
 * Never throws; returns structured failure reason on rate limits or network errors.
 */
export async function fundDevnetWallet(
  connection: Connection,
  owner: PublicKey,
  role: "player" | "builder" = "player",
  fetchImpl: typeof fetch = fetch,
): Promise<FaucetFundResult> {
  try {
    const res = await fetchImpl(PREDICT_DEVNET.faucetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: owner.toBase58(), role }),
    });
    const body = (await res.json()) as {
      signature?: string;
      amount?: number;
      sol?: number;
      error?: string;
    };
    if (!res.ok || !body.signature) {
      const retry = Number(res.headers.get("Retry-After")) || undefined;
      return {
        funded: false,
        reason: body.error ?? `Faucet returned HTTP ${res.status}`,
        retryAfterSecs: retry,
      };
    }
    await connection.confirmTransaction(body.signature, "confirmed");
    return {
      funded: true,
      signature: body.signature,
      solscanUrl: solscanTxUrl(body.signature, "devnet"),
      usdc: Number(body.amount ?? 1000),
      sol: Number(body.sol ?? 0.02),
    };
  } catch (err) {
    return {
      funded: false,
      reason: `Faucet unreachable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export const LOW_BALANCE_THRESHOLDS = { sol: 0.003, usdc: 10 };

/** Ensure a devnet wallet has enough SOL and mUSDC, requesting faucet + devnet SOL airdrop fallback if low. */
export async function ensureDevnetFunded(
  connection: Connection,
  owner: PublicKey,
  role: "player" | "builder" = "player",
): Promise<{ balances: WalletBalances; fund: FaucetFundResult | null }> {
  const before = await getDevnetBalances(connection, owner);
  if (before.sol >= LOW_BALANCE_THRESHOLDS.sol && before.usdc >= LOW_BALANCE_THRESHOLDS.usdc) {
    return { balances: before, fund: null };
  }
  const fund = await fundDevnetWallet(connection, owner, role);
  let after = fund.funded ? await getDevnetBalances(connection, owner) : before;

  // If PREDICT faucet dripped mUSDC without SOL (e.g. faucet SOL reserve low), fall back to Solana Devnet airdrop
  if (after.sol < LOW_BALANCE_THRESHOLDS.sol) {
    try {
      const airdropSig = await connection.requestAirdrop(owner, Math.round(0.05 * LAMPORTS_PER_SOL));
      await connection.confirmTransaction(airdropSig, "confirmed");
      after = await getDevnetBalances(connection, owner);
    } catch {
      // Public devnet airdrop rate limit is non-fatal; caller sees actual balance
    }
  }

  return { balances: after, fund };
}

/** Decode an Anchor `MarketAccount` into our accrual-rescaled `@strike/quant` state. */
export function decodeOnChainMarket(
  pda: PublicKey,
  account: MarketAccount,
  client: PmAmmClient,
  nowTs = Math.floor(Date.now() / 1000),
): DecodedOnChainMarket {
  const endTs = account.endTs.toNumber();
  const lastAccrualTs = account.lastAccrualTs.toNumber();
  const state = computePmAmmState(
    {
      reserveYes: i80f48ToNumber(account.reserveYes),
      reserveNo: i80f48ToNumber(account.reserveNo),
      lZero: i80f48ToNumber(account.lZero),
      endTs,
      lastAccrualTs,
      resolved: account.resolved,
      winningSide: (account.winningSide as 0 | 1 | 2) ?? 0,
    },
    nowTs,
  );

  const address = pda.toBase58();
  return {
    publicKey: address,
    name: decodeName(account.name),
    authority: account.authority.toBase58(),
    yesMint: client.yesMint(pda).toBase58(),
    noMint: client.noMint(pda).toBase58(),
    endTs,
    lastAccrualTs,
    state,
    solscanUrl: solscanAccountUrl(address, "devnet"),
  };
}

/** Batch-fetch specific market PDAs in a single RPC call to avoid devnet 429s. */
export async function fetchDevnetMarketsByPda(
  client: PmAmmClient,
  pdas: PublicKey[],
  nowTs = Math.floor(Date.now() / 1000),
): Promise<(DecodedOnChainMarket | null)[]> {
  if (pdas.length === 0) return [];
  const ns = client.program.account as unknown as {
    market: { fetchMultiple(addresses: PublicKey[]): Promise<(MarketAccount | null)[]> };
  };
  const accounts = await ns.market.fetchMultiple(pdas);
  return accounts.map((acc, i) => (acc ? decodeOnChainMarket(pdas[i], acc, client, nowTs) : null));
}

/** Fetch current-layout (443-byte) markets on Devnet, preferring active non-expired pools. */
export async function fetchActiveDevnetMarkets(
  client: PmAmmClient,
  options: { limit?: number; includeExpired?: boolean; nowTs?: number } = {},
): Promise<DecodedOnChainMarket[]> {
  const { limit = 25, includeExpired = false, nowTs = Math.floor(Date.now() / 1000) } = options;
  const all = await client.fetchAllMarkets(PREDICT_DEVNET.marketAccountDataSize);
  const decoded = all.map(({ publicKey, account }) =>
    decodeOnChainMarket(publicKey, account, client, nowTs),
  );
  const filtered = includeExpired
    ? decoded
    : decoded.filter((m) => !m.state.resolved && !m.state.expired && m.state.lEff > 0);
  filtered.sort((a, b) => b.state.poolValueUsd - a.state.poolValueUsd);
  return filtered.slice(0, limit);
}

/** Quote a swap against a decoded on-chain market with accrual decay and 2% fee included. */
export function quoteOnChainMarketSwap(
  market: DecodedOnChainMarket,
  direction: SwapDirection,
  amountInMicro: number,
  slippageBps = 150,
): { quote: PmAmmSwapQuote; minOutput: number } {
  const quote = quotePmAmmSwap(market.state, direction, amountInMicro);
  return {
    quote,
    minOutput: minOutputWithSlippage(quote, slippageBps),
  };
}

/** Execute a slippage-protected swap on Solana Devnet PREDICT pm-AMM. */
export async function executeDevnetSwap(
  client: PmAmmClient,
  marketPda: PublicKey,
  direction: SwapDirection,
  amountInMicro: number,
  slippageBps = 150,
): Promise<{
  signature: string;
  solscanUrl: string;
  quote: PmAmmSwapQuote;
  minOutput: number;
}> {
  const account = await client.fetchMarket(marketPda);
  if (!account) {
    throw new Error(`Devnet pm-AMM market ${marketPda.toBase58()} not found`);
  }
  const decoded = decodeOnChainMarket(marketPda, account, client);
  const { quote, minOutput } = quoteOnChainMarketSwap(decoded, direction, amountInMicro, slippageBps);
  const signature = await client.send.swap(marketPda, direction, amountInMicro, minOutput);
  return {
    signature,
    solscanUrl: solscanTxUrl(signature, "devnet"),
    quote,
    minOutput,
  };
}

export interface MultiLegSwapSpec {
  marketPda: PublicKey;
  direction: SwapDirection;
  amountInMicro: number;
  minOutputMicro: number;
  creatorAuthority?: PublicKey;
}

/**
 * Build composable instructions for atomic multi-leg coherence arbitrage swaps.
 * Prepends idempotent ATA creation for BOTH YES and NO mints on every leg
 * (avoiding `AccountNotInitialized 3012` on raw `ix.swap` calls).
 */
export async function buildAtomicCoherenceSwapIxs(
  client: PmAmmClient,
  signer: PublicKey,
  legs: readonly MultiLegSwapSpec[],
): Promise<TransactionInstruction[]> {
  const ixs: TransactionInstruction[] = [];
  for (const leg of legs) {
    const yesMint = client.yesMint(leg.marketPda);
    const noMint = client.noMint(leg.marketPda);
    const yesAta = getAssociatedTokenAddressSync(yesMint, signer);
    const noAta = getAssociatedTokenAddressSync(noMint, signer);

    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(signer, yesAta, signer, yesMint),
      createAssociatedTokenAccountIdempotentInstruction(signer, noAta, signer, noMint),
    );

    const swapIx = await client.ix.swap({
      signer,
      market: leg.marketPda,
      direction: leg.direction,
      amountIn: leg.amountInMicro,
      minOutput: leg.minOutputMicro,
      creatorAuthority: leg.creatorAuthority,
    });
    ixs.push(swapIx);
  }
  return ixs;
}
