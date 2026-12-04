import { PublicKey } from "@solana/web3.js";

export const PREDICT_DEVNET = {
  rpc:
    process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC ??
    process.env.SOLANA_DEVNET_RPC ??
    "https://api.devnet.solana.com",
  programId: new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"),
  usdcMint: new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"),
  faucetUrl: "https://pm-amm-devnet.vercel.app/api/faucet",
  /** Filter size for current-version Market accounts (skips legacy layouts). */
  marketAccountDataSize: 443,
  /** Minimum market duration enforced by the on-chain pm-AMM program (seconds). */
  minMarketDurationSecs: 300,
  /** Maximum UTF-8 byte length for on-chain market names. */
  maxMarketNameBytes: 64,
} as const;

export const SOLSCAN_BASE = "https://solscan.io";

export function solscanTxUrl(signature: string, cluster: "devnet" | "mainnet-beta" = "devnet"): string {
  return cluster === "devnet"
    ? `${SOLSCAN_BASE}/tx/${signature}?cluster=devnet`
    : `${SOLSCAN_BASE}/tx/${signature}`;
}

export function solscanAccountUrl(address: string, cluster: "devnet" | "mainnet-beta" = "devnet"): string {
  return cluster === "devnet"
    ? `${SOLSCAN_BASE}/account/${address}?cluster=devnet`
    : `${SOLSCAN_BASE}/account/${address}`;
}
