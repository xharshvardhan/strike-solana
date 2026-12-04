"use client";

import type { BurnerWalletHandle } from "@/hooks/useBurnerWallet";
import type { CompactPerpMarket } from "@/lib/types";
import { PublicKey } from "@solana/web3.js";
import {
  type DecodedOnChainMarket,
  buildAtomicCoherenceSwapIxs,
  solscanTxUrl,
} from "@strike/chain/browser";
import {
  USDC_UNIT,
  computePmAmmState,
  createSyntheticPool,
  minOutputWithSlippage,
  priceRangeBuckets,
  quotePmAmmSwap,
  solveCoherenceArb,
} from "@strike/quant";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Loader2,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";

interface Props {
  solMarket: CompactPerpMarket | null;
  devnetPools: DecodedOnChainMarket[];
  wallet: BurnerWalletHandle;
}

const SCENARIOS = [
  {
    key: "underpriced",
    label: "Underpriced Dutch-Book (Σp = 0.89)",
    prices: [0.2, 0.24, 0.25, 0.2],
  },
  {
    key: "overpriced",
    label: "Overpriced Dutch-Book (Σp = 1.24)",
    prices: [0.3, 0.32, 0.32, 0.3],
  },
  {
    key: "deadband",
    label: "2% Fee Deadband (Σp = 1.03 · Fail-Closed)",
    prices: [0.26, 0.26, 0.26, 0.25],
  },
] as const;

export function CoherenceArbPanel({ solMarket, devnetPools, wallet }: Props) {
  const [poolPrices, setPoolPrices] = useState<number[]>([0.2, 0.24, 0.25, 0.2]);
  const [poolLiquidityUsd, setPoolLiquidityUsd] = useState<number>(10_000);
  const [executing, setExecuting] = useState(false);
  const [arbResult, setArbResult] = useState<{
    type: "ok" | "err";
    text: string;
    solscanUrl?: string;
  } | null>(null);

  const markPrice = solMarket?.markPrice ?? 68.0;
  const vol = solMarket?.realizedVol ?? 0.72;
  const funding = solMarket?.annualizedFundingRate ?? 0.1;

  const thresholds = useMemo(() => {
    const step = Math.max(0.5, Number((markPrice * 0.015).toPrecision(2)));
    const center = Number(markPrice.toFixed(1));
    return [
      Number((center - step).toFixed(2)),
      center,
      Number((center + step).toFixed(2)),
    ];
  }, [markPrice]);

  const fairBuckets = useMemo(
    () =>
      priceRangeBuckets({
        markPrice,
        thresholds,
        secondsToExpiry: 3600,
        annualizedVol: vol,
        annualizedFundingRate: funding,
      }),
    [markPrice, thresholds, vol, funding],
  );

  const solved = useMemo(() => {
    const legs = fairBuckets.map((b, i) => ({
      id: b.id,
      label: `SOL ${b.label}`,
      fairProb: b.fairProb,
      state: computePmAmmState(
        createSyntheticPool({
          initialPrice: poolPrices[i] ?? 0.25,
          liquidityUsd: poolLiquidityUsd,
          secondsToExpiry: 3600,
        }),
      ),
    }));
    return solveCoherenceArb(legs, { minProfitUsd: 0.05 });
  }, [fairBuckets, poolPrices, poolLiquidityUsd]);

  const handleAtomicDevnetDemo = async () => {
    if (!wallet.client || !wallet.publicKey) return;
    if (!solved.executable) return;

    // Pair up to 2 live Devnet pools into a single atomic Solana transaction
    // (demonstrating real idempotent YES/NO ATA prepending + multi-leg `ix.swap` bundling!)
    const targetPools = devnetPools.slice(0, 2);
    if (targetPools.length === 0) {
      setArbResult({
        type: "err",
        text: "No active Devnet pm-AMM pools available right now for atomic multi-leg bundle.",
      });
      return;
    }

    setExecuting(true);
    setArbResult(null);
    try {
      const direction: "usdcToYes" | "usdcToNo" =
        solved.strategy === "buy_all_yes" ? "usdcToYes" : "usdcToNo";
      const demoPerLegMicro = 3 * USDC_UNIT;
      const specs = targetPools.map((pool) => {
        const q = quotePmAmmSwap(pool.state, direction, demoPerLegMicro);
        return {
          marketPda: new PublicKey(pool.publicKey),
          direction,
          amountInMicro: demoPerLegMicro,
          minOutputMicro: minOutputWithSlippage(q, 250),
          creatorAuthority: new PublicKey(pool.authority),
        };
      });

      const ixs = await buildAtomicCoherenceSwapIxs(wallet.client, wallet.publicKey, specs);
      const signature = await wallet.client.sendIxs(ixs);
      const url = solscanTxUrl(signature, "devnet");

      wallet.pushReceipt({
        action: "arb",
        label: `Atomic ${targetPools.length}-Leg Coherence Bundle (${direction}, ${ixs.length} ixs)`,
        signature,
      });
      setArbResult({
        type: "ok",
        text: `Executed atomic ${targetPools.length}-leg pm-AMM swap bundle (${ixs.length} instructions incl. idempotent YES/NO ATAs) in 1 Solana Devnet tx!`,
        solscanUrl: url,
      });
      await wallet.refresh();
    } catch (err) {
      setArbResult({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left 5 cols: Multi-Outcome Range Bucket Sliders & Presets */}
      <div className="xl:col-span-5 flex flex-col gap-4 rounded-xl border border-ink-700 bg-ink-900 p-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-sm font-bold text-white">
            <Layers className="h-4 w-4 text-signal-cyan" />
            Multi-Outcome Coherence Arb Solver
          </div>
          <p className="mt-1 text-xs text-slate-400">
            In a 4-leg mutually exclusive range group (`flows.createGroup`), each leg is its own
            pm-AMM pool. When retail flow pushes Σp ≠ 1 outside the 2% fee deadband, STRIKE solves
            the exact convex Dutch-book bundle.
          </p>
        </div>

        {/* Presets */}
        <div className="flex flex-col gap-1.5">
          {SCENARIOS.map((sc) => (
            <button
              key={sc.key}
              onClick={() => {
                setPoolPrices([...sc.prices]);
                setArbResult(null);
              }}
              className="rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-left font-mono text-xs text-slate-300 hover:border-signal-cyan/50 hover:text-white"
            >
              {sc.label}
            </button>
          ))}
        </div>

        {/* Pool Price Sliders */}
        <div className="space-y-3 border-t border-ink-800 pt-3">
          <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
            <span>Pool Liquidity per Leg</span>
            <span className="text-white">${poolLiquidityUsd.toLocaleString()}</span>
          </div>
          <input
            type="range"
            min={2000}
            max={50000}
            step={1000}
            value={poolLiquidityUsd}
            onChange={(e) => setPoolLiquidityUsd(Number(e.target.value))}
            className="w-full accent-signal-cyan"
          />

          {fairBuckets.map((bucket, idx) => (
            <div key={bucket.id} className="rounded-lg border border-ink-800 bg-ink-950 p-2.5">
              <div className="flex items-center justify-between font-mono text-xs">
                <span className="font-semibold text-white">SOL {bucket.label}</span>
                <span className="text-slate-400">
                  Φ(d₂) Fair:{" "}
                  <span className="text-signal-cyan">{(bucket.fairProb * 100).toFixed(1)}%</span>
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-3">
                <input
                  type="range"
                  min={0.05}
                  max={0.6}
                  step={0.01}
                  value={poolPrices[idx] ?? 0.25}
                  onChange={(e) => {
                    const next = [...poolPrices];
                    next[idx] = Number(e.target.value);
                    setPoolPrices(next);
                  }}
                  className="flex-1 accent-signal-mint"
                />
                <span className="w-14 text-right font-mono text-xs font-bold tabular-nums text-white">
                  {((poolPrices[idx] ?? 0.25) * 100).toFixed(0)}¢
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Right 7 cols: Convex Solver Output + Fail-Closed Status + Atomic Trade Vector */}
      <div className="xl:col-span-7 flex flex-col gap-4">
        {/* Status Banner */}
        <div
          className={`rounded-xl border p-4 ${
            solved.executable
              ? "border-signal-mint/40 bg-signal-mint/10"
              : "border-signal-amber/40 bg-signal-amber/10"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono text-sm font-bold">
              {solved.executable ? (
                <>
                  <CheckCircle2 className="h-5 w-5 text-signal-mint" />
                  <span className="text-signal-mint">
                    EXECUTABLE DUTCH-BOOK ARB ·{" "}
                    {solved.strategy === "buy_all_yes" ? "BUY ALL YES" : "BUY ALL NO"}
                  </span>
                </>
              ) : (
                <>
                  <ShieldAlert className="h-5 w-5 text-signal-amber" />
                  <span className="text-signal-amber">FAIL-CLOSED REFUSAL (NO +EV ARB)</span>
                </>
              )}
            </div>
            <span className="rounded bg-ink-950/70 px-2.5 py-1 font-mono text-xs tabular-nums text-white">
              Σp = {solved.sumProbBefore.toFixed(4)} ({solved.coherenceViolationBps >= 0 ? "+" : ""}
              {solved.coherenceViolationBps} bps)
            </span>
          </div>

          {solved.refusalReason && (
            <p className="mt-2 flex items-start gap-2 font-mono text-xs text-signal-amber">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {solved.refusalReason}
            </p>
          )}
        </div>

        {/* Metrics Grid */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Optimal Bundle q*</div>
            <div className="mt-1 text-lg font-bold text-white">
              {solved.optimalBundleShares.toFixed(1)} sh
            </div>
            <div className="text-[10px] text-slate-500">per leg (golden-section)</div>
          </div>
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Total Capital</div>
            <div className="mt-1 text-lg font-bold text-slate-200">
              ${solved.totalCapitalUsd.toFixed(2)}
            </div>
            <div className="text-[10px] text-slate-500">incl. 2% USDC fee</div>
          </div>
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Guaranteed Payout</div>
            <div className="mt-1 text-lg font-bold text-signal-cyan">
              ${solved.guaranteedPayoutUsd.toFixed(2)}
            </div>
            <div className="text-[10px] text-slate-500">regardless of winner</div>
          </div>
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Net Risk-Free Profit</div>
            <div
              className={`mt-1 text-lg font-bold ${
                solved.executable ? "text-signal-mint" : "text-slate-500"
              }`}
            >
              +${solved.netProfitUsd.toFixed(2)}
            </div>
            <div className="text-[10px] text-slate-500">
              +{solved.netRoiBps} bps · Σp&apos;={solved.sumProbAfter.toFixed(3)}
            </div>
          </div>
        </div>

        {/* Trade Vector Table */}
        <div className="overflow-hidden rounded-xl border border-ink-700 bg-ink-900">
          <div className="border-b border-ink-700 bg-ink-950/60 px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
            Exact Multi-Leg Trade Vector (Post-Fee &amp; Curve Impact)
          </div>
          {solved.tradeVector.length === 0 ? (
            <div className="p-6 text-center font-mono text-xs text-slate-500">
              Zero trades emitted — coherence spread is inside pm-AMM&apos;s 200 bps fee threshold.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-ink-800 text-[11px] text-slate-400">
                    <th className="px-4 py-2">Leg</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2 text-right">USDC In</th>
                    <th className="px-3 py-2 text-right">Shares Out</th>
                    <th className="px-4 py-2 text-right">Price Shift</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800">
                  {solved.tradeVector.map((leg) => (
                    <tr key={leg.id}>
                      <td className="px-4 py-2.5 font-semibold text-white">{leg.label}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            leg.direction === "usdcToYes"
                              ? "bg-signal-mint/15 text-signal-mint"
                              : "bg-signal-crimson/15 text-signal-crimson"
                          }`}
                        >
                          {leg.direction === "usdcToYes" ? "BUY YES" : "BUY NO"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-200">
                        ${leg.usdcInUsd.toFixed(2)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-signal-mint">
                        {leg.expectedSharesOut.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-400">
                        {(leg.prePrice * 100).toFixed(1)}¢ →{" "}
                        <span className="text-white">{(leg.postPrice * 100).toFixed(1)}¢</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Atomic Execution Button */}
        <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-mono text-xs font-bold text-white">
                Atomic Multi-Leg Solana Execution (`buildAtomicCoherenceSwapIxs`)
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Bundles idempotent YES/NO ATA initialization + multi-leg `ix.swap` into ONE atomic
                Solana Devnet transaction.
              </p>
            </div>
            <button
              onClick={() => void handleAtomicDevnetDemo()}
              disabled={!solved.executable || executing || !wallet.client}
              className="inline-flex items-center gap-2 rounded-lg bg-signal-cyan px-4 py-2.5 font-mono text-xs font-bold uppercase text-ink-950 hover:brightness-110 disabled:opacity-40"
            >
              {executing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Zap className="h-4 w-4" />
              )}
              Execute Atomic Bundle (Devnet)
            </button>
          </div>

          {arbResult && (
            <div
              className={`mt-3 rounded-lg border p-2.5 font-mono text-[11px] ${
                arbResult.type === "ok"
                  ? "border-signal-mint/40 bg-signal-mint/10 text-signal-mint"
                  : "border-signal-crimson/40 bg-signal-crimson/10 text-signal-crimson"
              }`}
            >
              <div>{arbResult.text}</div>
              {arbResult.solscanUrl && (
                <a
                  href={arbResult.solscanUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-center gap-1 font-semibold underline"
                >
                  Inspect Atomic Multi-Ix Tx on Solscan Devnet <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
