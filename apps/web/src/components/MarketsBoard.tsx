"use client";

import type { BurnerWalletHandle } from "@/hooks/useBurnerWallet";
import type { BarrierBoardItem, CreatedBurnerMarket } from "@/lib/types";
import { PublicKey } from "@solana/web3.js";
import { executeDevnetSwap, solscanAccountUrl, solscanTxUrl } from "@strike/chain/browser";
import { USDC_UNIT, quotePmAmmSwap } from "@strike/quant";
import {
  Activity,
  ArrowUpRight,
  ExternalLink,
  Loader2,
  PlusCircle,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useMemo, useState } from "react";

interface Props {
  boards: BarrierBoardItem[];
  wallet: BurnerWalletHandle;
  onRefreshData: () => Promise<void>;
  onOpenShield: (symbol: string) => void;
  onMarketCreated: (m: CreatedBurnerMarket) => void;
}

const ASSET_FILTERS = [
  { key: "all", label: "All Markets" },
  { key: "crypto", label: "Crypto" },
  { key: "equities", label: "US Equities" },
  { key: "pre_ipo", label: "Pre-IPO" },
  { key: "commodities", label: "Commodities" },
] as const;

function fmtUsd(v: number): string {
  if (v >= 10_000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (v >= 100) return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(4)}`;
}

export function MarketsBoard({
  boards,
  wallet,
  onRefreshData,
  onOpenShield,
  onMarketCreated,
}: Props) {
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(boards[0]?.id ?? null);
  const [tradeSide, setTradeSide] = useState<"usdcToYes" | "usdcToNo">("usdcToYes");
  const [amountUsd, setAmountUsd] = useState<number>(10);
  const [submitting, setSubmitting] = useState(false);
  const [tradeMsg, setTradeMsg] = useState<{
    type: "ok" | "err";
    text: string;
    solscanUrl?: string;
  } | null>(null);

  // Market Launcher state
  const [launching, setLaunching] = useState(false);
  const [launchDuration, setLaunchDuration] = useState<number>(300);

  const filteredBoards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return boards.filter((b) => {
      if (filter !== "all" && b.assetClass !== filter) return false;
      if (q && !b.symbol.toLowerCase().includes(q) && !b.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [boards, filter, query]);

  const selected = useMemo(
    () => boards.find((b) => b.id === selectedId) ?? filteredBoards[0] ?? boards[0] ?? null,
    [boards, filteredBoards, selectedId],
  );

  const liveQuote = useMemo(() => {
    if (!selected || amountUsd <= 0) return null;
    try {
      return quotePmAmmSwap(
        selected.pmAmm.state,
        tradeSide,
        Math.round(amountUsd * USDC_UNIT),
        { allowExpiredPreview: true },
      );
    } catch {
      return null;
    }
  }, [selected, tradeSide, amountUsd]);

  const handleSwap = async () => {
    if (!selected) return;
    if (!wallet.client) {
      setTradeMsg({ type: "err", text: "Devnet burner wallet is still initializing." });
      return;
    }
    if (!selected.pmAmm.marketPda) {
      setTradeMsg({
        type: "err",
        text: "No live Devnet pool bound yet — click 'Launch 5m Market on Devnet' below first!",
      });
      return;
    }
    setSubmitting(true);
    setTradeMsg(null);
    try {
      const amountMicro = Math.round(amountUsd * USDC_UNIT);
      const res = await executeDevnetSwap(
        wallet.client,
        new PublicKey(selected.pmAmm.marketPda),
        tradeSide,
        amountMicro,
        200,
      );
      const shares = (res.quote.amountOut / USDC_UNIT).toFixed(2);
      const sideLabel = tradeSide === "usdcToYes" ? "YES" : "NO";
      wallet.pushReceipt({
        action: "swap",
        label: `Bought ${shares} ${sideLabel} on ${selected.symbol} ($${amountUsd} mUSDC)`,
        signature: res.signature,
      });
      setTradeMsg({
        type: "ok",
        text: `Filled ${shares} ${sideLabel} shares on Solana Devnet (fee $${(res.quote.fee / USDC_UNIT).toFixed(2)})`,
        solscanUrl: res.solscanUrl,
      });
      await Promise.all([wallet.refresh(), onRefreshData()]);
    } catch (err) {
      setTradeMsg({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleLaunchCustomMarket = async () => {
    if (!selected || !wallet.client) return;
    setLaunching(true);
    setTradeMsg(null);
    try {
      const seedBps = Math.max(500, Math.min(9500, Math.round(selected.barrier.probYes * 10_000)));
      const name = `STRIKE ${selected.symbol} > $${selected.strike}`.slice(0, 64);
      const created = await wallet.client.send.createMarket({
        name,
        durationSecs: launchDuration,
        initialPriceBps: seedBps,
        depositUsdc: 20,
      });
      const endTs = Math.floor(Date.now() / 1000) + launchDuration;
      wallet.pushReceipt({
        action: "create_market",
        label: `Launched "${name}" seeded @ ${(seedBps / 100).toFixed(1)}% Φ(d2)`,
        signature: created.signature,
      });
      onMarketCreated({
        marketPda: created.marketPda,
        name,
        symbol: selected.symbol,
        strike: selected.strike,
        endTs,
        createTx: created.signature,
      });
      setTradeMsg({
        type: "ok",
        text: `Launched live Devnet pm-AMM market "${name}" seeded at Φ(d2)=${(seedBps / 100).toFixed(1)}%!`,
        solscanUrl: solscanTxUrl(created.signature, "devnet"),
      });
      await Promise.all([wallet.refresh(), onRefreshData()]);
    } catch (err) {
      setTradeMsg({
        type: "err",
        text:
          err instanceof Error
            ? `Market creation requires ~0.04 devnet SOL rent: ${err.message}`
            : String(err),
      });
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left 8 cols: Live Markets Board */}
      <div className="xl:col-span-8 flex flex-col gap-4">
        {/* Filter + Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700 bg-ink-900 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {ASSET_FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`rounded-md px-2.5 py-1 font-mono text-xs transition ${
                  filter === f.key
                    ? "border border-signal-mint/50 bg-signal-mint/15 text-signal-mint"
                    : "border border-transparent text-slate-400 hover:bg-ink-800 hover:text-white"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search SOL, NVDA, SPCX..."
              className="w-full rounded-md border border-ink-700 bg-ink-950 py-1.5 pl-8 pr-3 font-mono text-xs text-white placeholder-slate-500 focus:border-signal-mint/60 focus:outline-none"
            />
          </div>
        </div>

        {/* Markets Table */}
        <div className="overflow-hidden rounded-xl border border-ink-700 bg-ink-900">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-ink-700 bg-ink-950/60 font-mono text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-3.5 py-2.5">Barrier Market</th>
                  <th className="px-3 py-2.5 text-right">Phoenix Mark</th>
                  <th className="px-3 py-2.5 text-right">Funding / Vol</th>
                  <th className="px-3 py-2.5 text-right">Φ(d2) Fair</th>
                  <th className="px-3 py-2.5 text-right">pm-AMM P</th>
                  <th className="px-3.5 py-2.5 text-right">Edge (bps)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800 text-xs">
                {filteredBoards.map((b) => {
                  const isSelected = selected?.id === b.id;
                  const edgePos = b.edge.edgeBps > 0;
                  const tradeableEdge = b.edge.direction !== "none";
                  return (
                    <tr
                      key={b.id}
                      onClick={() => {
                        setSelectedId(b.id);
                        setTradeSide(b.edge.direction === "usdcToNo" ? "usdcToNo" : "usdcToYes");
                        setTradeMsg(null);
                      }}
                      className={`cursor-pointer transition ${
                        isSelected
                          ? "bg-signal-mint/10"
                          : "hover:bg-ink-850/80"
                      }`}
                    >
                      <td className="px-3.5 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-white">{b.symbol}</span>
                          <span className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-400">
                            {b.assetClass.replace("_", "-")}
                          </span>
                          {b.pmAmm.liveOnDevnet && (
                            <span className="h-1.5 w-1.5 rounded-full bg-signal-mint" title="Bound to Live Devnet Pool" />
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {b.question}
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        <div className="font-semibold text-white">{fmtUsd(b.perp.markPrice)}</div>
                        <div
                          className={`text-[11px] ${
                            b.perp.change24hPct >= 0 ? "text-signal-mint" : "text-signal-crimson"
                          }`}
                        >
                          {b.perp.change24hPct >= 0 ? "+" : ""}
                          {b.perp.change24hPct.toFixed(2)}%
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        <div
                          className={`${
                            b.perp.annualizedFundingRate >= 0
                              ? "text-signal-amber"
                              : "text-signal-cyan"
                          }`}
                        >
                          {b.perp.annualizedFundingRate >= 0 ? "+" : ""}
                          {(b.perp.annualizedFundingRate * 100).toFixed(1)}% APR
                        </div>
                        <div className="text-[11px] text-slate-400">
                          σ={(b.perp.realizedVol * 100).toFixed(0)}%
                          {b.perp.pacifica
                            ? ` · Pac ${b.perp.pacifica.venueBasisBps >= 0 ? "+" : ""}${b.perp.pacifica.venueBasisBps}bp`
                            : ""}
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        <div className="font-semibold text-signal-cyan">
                          {(b.barrier.probYes * 100).toFixed(1)}%
                        </div>
                        <div className="text-[10px] text-slate-500">
                          d₂={b.barrier.d2.toFixed(2)}
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        <div className="font-semibold text-white">
                          {(b.pmAmm.state.price * 100).toFixed(1)}%
                        </div>
                        <div className="text-[10px] text-slate-500">
                          z={b.pmAmm.state.z.toFixed(2)}
                        </div>
                      </td>

                      <td className="px-3.5 py-3 text-right font-mono tabular-nums">
                        <span
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${
                            !tradeableEdge
                              ? "bg-ink-800 text-slate-400"
                              : edgePos
                                ? "bg-signal-mint/15 text-signal-mint"
                                : "bg-signal-crimson/15 text-signal-crimson"
                          }`}
                        >
                          {edgePos ? (
                            <TrendingUp className="h-3 w-3" />
                          ) : (
                            <TrendingDown className="h-3 w-3" />
                          )}
                          {b.edge.edgeBps >= 0 ? "+" : ""}
                          {b.edge.edgeBps} bps
                        </span>
                        <div className="mt-0.5 text-[10px] text-slate-500">
                          {b.edge.direction === "usdcToYes"
                            ? "BUY YES +EV"
                            : b.edge.direction === "usdcToNo"
                              ? "BUY NO +EV"
                              : "INSIDE 2% FEE"}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Right 4 cols: 1-Tap Trade Ticket + LP Delta Hedge + Market Launcher */}
      <div className="xl:col-span-4 flex flex-col gap-4">
        {selected && (
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold text-white">
                    {selected.question}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                  Gaussian Duality: Δz = {(selected.edge.zEdge >= 0 ? "+" : "") + selected.edge.zEdge.toFixed(3)} ·
                  {" "}Δ_bin = {selected.barrier.delta.toFixed(4)}
                </p>
              </div>
              <button
                onClick={() => onOpenShield(selected.symbol)}
                className="inline-flex items-center gap-1 rounded border border-signal-amber/40 bg-signal-amber/10 px-2 py-1 font-mono text-[11px] text-signal-amber hover:bg-signal-amber/20"
              >
                Shield
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>

            {selected.pmAmm.marketPda && (
              <div className="mt-3 flex items-center justify-between rounded-lg border border-ink-700/80 bg-ink-950/70 px-2.5 py-1.5 font-mono text-[11px]">
                <span className="truncate text-slate-400">
                  Devnet Pool: <span className="text-slate-200">{selected.pmAmm.onChainName ?? selected.pmAmm.marketPda.slice(0, 12)}</span>
                </span>
                <a
                  href={solscanAccountUrl(selected.pmAmm.marketPda, "devnet")}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-2 inline-flex shrink-0 items-center gap-1 text-signal-cyan hover:underline"
                >
                  Solscan <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}

            {/* Side selector */}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                onClick={() => setTradeSide("usdcToYes")}
                className={`rounded-lg border px-3 py-2.5 text-left font-mono transition ${
                  tradeSide === "usdcToYes"
                    ? "border-signal-mint bg-signal-mint/15 text-signal-mint"
                    : "border-ink-700 bg-ink-950 text-slate-400 hover:border-slate-600"
                }`}
              >
                <div className="text-[10px] uppercase tracking-wider">Buy YES</div>
                <div className="mt-0.5 text-base font-bold tabular-nums">
                  {(selected.pmAmm.state.price * 100).toFixed(1)}¢
                </div>
                <div className="text-[10px] opacity-80">
                  Fair {(selected.barrier.probYes * 100).toFixed(1)}¢
                </div>
              </button>

              <button
                onClick={() => setTradeSide("usdcToNo")}
                className={`rounded-lg border px-3 py-2.5 text-left font-mono transition ${
                  tradeSide === "usdcToNo"
                    ? "border-signal-crimson bg-signal-crimson/15 text-signal-crimson"
                    : "border-ink-700 bg-ink-950 text-slate-400 hover:border-slate-600"
                }`}
              >
                <div className="text-[10px] uppercase tracking-wider">Buy NO</div>
                <div className="mt-0.5 text-base font-bold tabular-nums">
                  {(selected.pmAmm.state.noPrice * 100).toFixed(1)}¢
                </div>
                <div className="text-[10px] opacity-80">
                  Fair {(selected.barrier.probNo * 100).toFixed(1)}¢
                </div>
              </button>
            </div>

            {/* Amount input */}
            <div className="mt-3">
              <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
                <span>Order Size (Devnet mUSDC)</span>
                <div className="flex gap-1">
                  {[5, 10, 25, 50].map((v) => (
                    <button
                      key={v}
                      onClick={() => setAmountUsd(v)}
                      className={`rounded px-1.5 py-0.5 ${
                        amountUsd === v
                          ? "bg-signal-mint/20 text-signal-mint"
                          : "bg-ink-800 text-slate-400 hover:text-white"
                      }`}
                    >
                      ${v}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="number"
                min={1}
                max={500}
                step={1}
                value={amountUsd}
                onChange={(e) => setAmountUsd(Math.max(1, Number(e.target.value) || 0))}
                className="mt-1.5 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-white focus:border-signal-mint focus:outline-none"
              />
            </div>

            {/* Accrual-aware Quote Breakdown */}
            {liveQuote && (
              <div className="mt-3 space-y-1.5 rounded-lg border border-ink-800 bg-ink-950/80 p-3 font-mono text-xs tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-400">Est. Shares Out (accrual-aware)</span>
                  <span className="font-semibold text-white">
                    {(liveQuote.amountOut / USDC_UNIT).toFixed(3)}{" "}
                    {tradeSide === "usdcToYes" ? "YES" : "NO"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Avg Exec Price (incl. 2% fee)</span>
                  <span className="text-slate-200">
                    {(liveQuote.effectiveSharePrice * 100).toFixed(2)}¢
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Protocol Fee (200 bps)</span>
                  <span className="text-slate-400">
                    ${(liveQuote.fee / USDC_UNIT).toFixed(2)} mUSDC
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Price Impact</span>
                  <span className="text-signal-amber">{liveQuote.priceImpactBps} bps</span>
                </div>
                <div className="flex justify-between border-t border-ink-800 pt-1.5">
                  <span className="text-slate-400">Max Settlement Payout</span>
                  <span className="font-semibold text-signal-mint">
                    ${(liveQuote.amountOut / USDC_UNIT).toFixed(2)} mUSDC
                  </span>
                </div>
              </div>
            )}

            <button
              onClick={() => void handleSwap()}
              disabled={submitting || !wallet.client}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-signal-mint px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-ink-950 transition hover:brightness-110 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Confirming on Solana Devnet...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  1-Tap Devnet Swap (${amountUsd} mUSDC)
                </>
              )}
            </button>

            {tradeMsg && (
              <div
                className={`mt-3 rounded-lg border p-2.5 font-mono text-[11px] ${
                  tradeMsg.type === "ok"
                    ? "border-signal-mint/40 bg-signal-mint/10 text-signal-mint"
                    : "border-signal-crimson/40 bg-signal-crimson/10 text-signal-crimson"
                }`}
              >
                <div>{tradeMsg.text}</div>
                {tradeMsg.solscanUrl && (
                  <a
                    href={tradeMsg.solscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex items-center gap-1 font-semibold underline"
                  >
                    Verify Tx on Solscan Devnet <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            )}

            {/* LP Delta / Gamma / LVR Hedging Panel */}
            <div className="mt-4 rounded-lg border border-ink-700/80 bg-ink-950/70 p-3">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-signal-cyan">
                <Activity className="h-3.5 w-3.5" />
                pm-AMM LP Delta/Gamma Hedge (Phoenix)
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                <div>
                  <div className="text-slate-500">Pool Value V(P)</div>
                  <div className="font-semibold text-white">
                    ${selected.lpMetrics.lpValueUsd.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Short Gamma ∂²V/∂P²</div>
                  <div className="font-semibold text-signal-crimson">
                    {selected.lpMetrics.gammaVsProbUsd.toFixed(1)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Phoenix Perp Hedge</div>
                  <div className="font-semibold text-signal-mint">
                    {selected.lpMetrics.recommendedPerpHedgeBase >= 0 ? "+" : ""}
                    {selected.lpMetrics.recommendedPerpHedgeBase.toFixed(3)} {selected.symbol}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Est. LVR / Hour</div>
                  <div className="font-semibold text-signal-amber">
                    ${selected.lpMetrics.lvrPerHourUsd.toFixed(3)}/hr
                  </div>
                </div>
              </div>
            </div>

            {/* 10-Second Custom Barrier Launcher */}
            <div className="mt-4 border-t border-ink-800 pt-3">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] text-slate-400">
                  Launch Your Own Oracle-Owned Market:
                </span>
                <select
                  value={launchDuration}
                  onChange={(e) => setLaunchDuration(Number(e.target.value))}
                  className="rounded border border-ink-700 bg-ink-950 px-2 py-0.5 font-mono text-[11px] text-slate-200"
                >
                  <option value={300}>5m cycle (demo)</option>
                  <option value={900}>15m cycle</option>
                  <option value={3600}>1h cycle</option>
                </select>
              </div>
              <button
                onClick={() => void handleLaunchCustomMarket()}
                disabled={launching || !wallet.client}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-signal-cyan/40 bg-signal-cyan/10 px-3 py-2 font-mono text-[11px] font-semibold text-signal-cyan hover:bg-signal-cyan/20 disabled:opacity-50"
              >
                {launching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlusCircle className="h-3.5 w-3.5" />
                )}
                Launch &quot;{selected.symbol} &gt; ${selected.strike}&quot; on Devnet (seed Φ(d₂))
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
