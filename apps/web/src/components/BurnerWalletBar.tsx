"use client";

import type { BurnerWalletHandle } from "@/hooks/useBurnerWallet";
import {
  Check,
  Copy,
  Droplets,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { useState } from "react";

interface Props {
  wallet: BurnerWalletHandle;
  livePerpsFeed: boolean;
  totalPhoenixMarkets: number;
  activeDevnetPoolsCount: number;
}

export function BurnerWalletBar({
  wallet,
  livePerpsFeed,
  totalPhoenixMarkets,
  activeDevnetPoolsCount,
}: Props) {
  const [copied, setCopied] = useState(false);

  const shortAddr = wallet.address
    ? `${wallet.address.slice(0, 5)}...${wallet.address.slice(-4)}`
    : "initializing...";

  const handleCopy = async () => {
    if (!wallet.address) return;
    await navigator.clipboard.writeText(wallet.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <header className="sticky top-0 z-30 border-b border-ink-700/80 bg-ink-950/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
        {/* Brand & Telemetry */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-signal-mint/40 bg-signal-mint/10 text-signal-mint">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-base font-bold tracking-wider text-white">
                  STRIKE
                </span>
                <span className="rounded border border-signal-mint/30 bg-signal-mint/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-signal-mint">
                  Solana Devnet
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Perp-Implied Binary Barriers · Liquidation Shield · Oracle pm-AMM
              </p>
            </div>
          </div>

          <div className="hidden items-center gap-2 border-l border-ink-700 pl-4 lg:flex">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${
                livePerpsFeed
                  ? "border-signal-mint/30 bg-signal-mint/10 text-signal-mint"
                  : "border-signal-amber/30 bg-signal-amber/10 text-signal-amber"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  livePerpsFeed ? "animate-pulse bg-signal-mint" : "bg-signal-amber"
                }`}
              />
              Phoenix Live ({totalPhoenixMarkets} perps)
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-signal-cyan/30 bg-signal-cyan/10 px-2.5 py-0.5 font-mono text-[11px] text-signal-cyan">
              <ShieldCheck className="h-3 w-3" />
              PREDICT pm-AMM ({activeDevnetPoolsCount} pools)
            </span>
          </div>
        </div>

        {/* 1-Tap Auto-Funded Devnet Burner Wallet */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900 px-3 py-1.5">
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span
                  className={`h-2 w-2 rounded-full ${
                    wallet.status === "ready"
                      ? "bg-signal-mint"
                      : wallet.status === "funding" || wallet.status === "loading"
                        ? "animate-pulse bg-signal-amber"
                        : "bg-signal-crimson"
                  }`}
                />
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wide text-slate-300">
                  {wallet.status === "funding"
                    ? "Auto-Funding Burner..."
                    : wallet.status === "loading"
                      ? "Creating Burner..."
                      : "1-Tap Devnet Burner"}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 font-mono text-xs tabular-nums">
                <span className="text-signal-mint font-semibold">
                  {wallet.balances ? `${wallet.balances.usdc.toFixed(2)} mUSDC` : "-- mUSDC"}
                </span>
                <span className="text-slate-600">|</span>
                <span className="text-slate-300">
                  {wallet.balances ? `${wallet.balances.sol.toFixed(4)} SOL` : "-- SOL"}
                </span>
              </div>
            </div>

            <div className="ml-2 flex items-center gap-1 border-l border-ink-700 pl-2">
              <button
                onClick={handleCopy}
                title="Copy Devnet Burner Public Key"
                className="inline-flex items-center gap-1 rounded border border-ink-700 bg-ink-850 px-2 py-1 font-mono text-[11px] text-slate-300 hover:border-slate-500 hover:text-white"
              >
                {shortAddr}
                {copied ? (
                  <Check className="h-3 w-3 text-signal-mint" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>

              {wallet.solscanAddressUrl && (
                <a
                  href={wallet.solscanAddressUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="View Burner Wallet on Solscan Devnet"
                  className="rounded border border-ink-700 bg-ink-850 p-1.5 text-slate-400 hover:border-signal-cyan/50 hover:text-signal-cyan"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}

              <button
                onClick={() => void wallet.requestFaucet()}
                disabled={wallet.status === "funding"}
                title="Request 1,000 mUSDC + 0.02 SOL from PREDICT Devnet Faucet"
                className="rounded border border-ink-700 bg-ink-850 p-1.5 text-signal-mint hover:border-signal-mint/50 disabled:opacity-50"
              >
                <Droplets className="h-3.5 w-3.5" />
              </button>

              <button
                onClick={() => void wallet.refresh()}
                title="Refresh Devnet Balances"
                className="rounded border border-ink-700 bg-ink-850 p-1.5 text-slate-400 hover:border-slate-500 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              <button
                onClick={wallet.resetWallet}
                title="Generate Fresh Auto-Funded Burner Wallet"
                className="rounded border border-ink-700 bg-ink-850 p-1.5 text-slate-400 hover:border-signal-amber/50 hover:text-signal-amber"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {wallet.error && (
        <div className="border-t border-signal-amber/30 bg-signal-amber/10 px-4 py-1.5 text-center font-mono text-xs text-signal-amber">
          Burner Faucet Notice: {wallet.error} (You can still inspect live pricing, payoff curves, unsigned Phoenix Flight orders & Ed25519 oracle proofs.)
        </div>
      )}
    </header>
  );
}
