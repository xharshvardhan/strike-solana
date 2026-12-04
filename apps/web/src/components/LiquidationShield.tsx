"use client";

import type { BurnerWalletHandle } from "@/hooks/useBurnerWallet";
import type { CompactPerpMarket } from "@/lib/types";
import { PublicKey } from "@solana/web3.js";
import type { DecodedOnChainMarket } from "@strike/chain/browser";
import { executeDevnetSwap } from "@strike/chain/browser";
import { type PerpSide, USDC_UNIT, calculateLiquidationShield } from "@strike/quant";
import {
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  Loader2,
  Shield,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

interface Props {
  allPerpMarkets: CompactPerpMarket[];
  devnetPools: DecodedOnChainMarket[];
  wallet: BurnerWalletHandle;
  initialSymbol?: string;
}

interface FlightTxPreview {
  network: string;
  status: string;
  symbol: string;
  side: string;
  flightWrapped: boolean;
  outerProgramId: string;
  phoenixProgramId: string;
  flightProgramId: string;
  builderAuthority: string;
  builderFeeBps: number;
  traderAccountPda: string;
  marketPubkey: string;
  orderPacket: {
    side: string;
    numBaseLots: string;
    priceInTicks: string;
    slippageBps: number;
    reduceOnly: boolean;
    clientOrderId: string;
  };
  accountsCount: number;
  instructionByteLength: number;
  unsignedTxBase64: string;
}

const PRESETS = [
  { label: "10x Long $10k SOL", symbol: "SOL", side: "long" as PerpSide, notional: 10_000, leverage: 10 },
  { label: "10x Long $10k NVDA", symbol: "NVDA", side: "long" as PerpSide, notional: 10_000, leverage: 10 },
  { label: "5x Short $10k BTC", symbol: "BTC", side: "short" as PerpSide, notional: 10_000, leverage: 5 },
  { label: "5x Long $5k SPCX (Pre-IPO)", symbol: "SPCX", side: "long" as PerpSide, notional: 5_000, leverage: 5 },
];

export function LiquidationShield({
  allPerpMarkets,
  devnetPools,
  wallet,
  initialSymbol = "SOL",
}: Props) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [side, setSide] = useState<PerpSide>("long");
  const [notionalUsd, setNotionalUsd] = useState<number>(10_000);
  const [leverage, setLeverage] = useState<number>(10);
  const [horizonSecs, setHorizonSecs] = useState<number>(14_400);
  const [coverageRatio, setCoverageRatio] = useState<number>(1.0);
  const [customStrike, setCustomStrike] = useState<string>("");

  const [execLoading, setExecLoading] = useState(false);
  const [execResult, setExecResult] = useState<{
    type: "ok" | "err";
    text: string;
    solscanUrl?: string;
  } | null>(null);

  const [flightLoading, setFlightLoading] = useState(false);
  const [flightPreview, setFlightPreview] = useState<FlightTxPreview | null>(null);
  const [flightError, setFlightError] = useState<string | null>(null);
  const [copiedTx, setCopiedTx] = useState(false);

  const selectedMarket = useMemo(() => {
    return (
      allPerpMarkets.find((m) => m.symbol === symbol) ??
      allPerpMarkets.find((m) => m.symbol === "SOL") ??
      allPerpMarkets[0]
    );
  }, [allPerpMarkets, symbol]);

  const shield = useMemo(() => {
    if (!selectedMarket) return null;
    const parsedStrike = Number(customStrike);
    return calculateLiquidationShield({
      symbol: selectedMarket.symbol,
      side,
      entryPrice: selectedMarket.markPrice,
      markPrice: selectedMarket.markPrice,
      notionalUsd,
      leverage: Math.min(leverage, Math.max(selectedMarket.maxLeverage, 2)),
      maintenanceMarginRatio: selectedMarket.maintenanceMarginRatio,
      barrierStrike: parsedStrike > 0 ? parsedStrike : undefined,
      secondsToExpiry: horizonSecs,
      annualizedVol: selectedMarket.realizedVol,
      annualizedFundingRate: selectedMarket.annualizedFundingRate,
      coverageRatio,
    });
  }, [selectedMarket, side, notionalUsd, leverage, horizonSecs, coverageRatio, customStrike]);

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    const exists = allPerpMarkets.find((m) => m.symbol === p.symbol);
    setSymbol(exists ? p.symbol : allPerpMarkets[0]?.symbol ?? "SOL");
    setSide(p.side);
    setNotionalUsd(p.notional);
    setLeverage(p.leverage);
    setCustomStrike("");
    setFlightPreview(null);
    setExecResult(null);
  };

  const handleExecuteDevnetHedge = async () => {
    if (!shield || !wallet.client) return;
    const targetPool = devnetPools[0];
    if (!targetPool) {
      setExecResult({ type: "err", text: "No active Devnet pm-AMM pool available to execute hedge." });
      return;
    }
    setExecLoading(true);
    setExecResult(null);
    try {
      // Scale demo hedge execution to affordable burner size (capped at $25 mUSDC so burner can run many demos)
      const demoUsdc = Math.max(5, Math.min(25, Math.round(shield.hedgeCostUsd)));
      const res = await executeDevnetSwap(
        wallet.client,
        new PublicKey(targetPool.publicKey),
        shield.hedgeSwapDirection,
        demoUsdc * USDC_UNIT,
        250,
      );
      const shares = (res.quote.amountOut / USDC_UNIT).toFixed(2);
      wallet.pushReceipt({
        action: "swap",
        label: `Shield Hedge: ${shares} ${shield.hedgeTokenSide.toUpperCase()} for ${shield.symbol} ${side.toUpperCase()} ($${demoUsdc} mUSDC)`,
        signature: res.signature,
      });
      setExecResult({
        type: "ok",
        text: `Devnet hedge confirmed! Bought ${shares} ${shield.hedgeTokenSide.toUpperCase()} shares ($${demoUsdc} mUSDC demo ticket) on pool "${targetPool.name}".`,
        solscanUrl: res.solscanUrl,
      });
      await wallet.refresh();
    } catch (err) {
      setExecResult({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExecLoading(false);
    }
  };

  const handleBuildPhoenixFlightTx = async () => {
    if (!shield || !selectedMarket) return;
    setFlightLoading(true);
    setFlightError(null);
    try {
      const res = await fetch("/api/phoenix-flight", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          traderPubkey: wallet.address ?? "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ",
          symbol: selectedMarket.symbol,
          side,
          baseSize: shield.baseSize,
          markPrice: selectedMarket.markPrice,
          slippageBps: 150,
          wrapWithFlight: true,
          builderFeeBps: 2,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to build Phoenix Flight tx");
      setFlightPreview(json as FlightTxPreview);
    } catch (err) {
      setFlightError(err instanceof Error ? err.message : String(err));
    } finally {
      setFlightLoading(false);
    }
  };

  if (!shield || !selectedMarket) {
    return <div className="p-6 font-mono text-xs text-slate-400">Loading Phoenix perpetual markets...</div>;
  }

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left 4 cols: Position & Barrier Configurator */}
      <div className="xl:col-span-4 flex flex-col gap-4 rounded-xl border border-ink-700 bg-ink-900 p-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-sm font-bold text-white">
            <Shield className="h-4 w-4 text-signal-mint" />
            Perp Liquidation Shield
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Pair any Phoenix perpetual with a pm-AMM binary tail-hedge to put a hard floor under
            wick-liquidation wipeouts.
          </p>
        </div>

        {/* Presets */}
        <div className="grid grid-cols-2 gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              onClick={() => applyPreset(p)}
              className="rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-left font-mono text-[11px] text-slate-300 hover:border-signal-mint/50 hover:text-signal-mint"
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Phoenix Symbol Selector */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="font-mono text-[11px] text-slate-400">Phoenix Perp (115 live)</label>
            <select
              value={selectedMarket.symbol}
              onChange={(e) => {
                setSymbol(e.target.value);
                setCustomStrike("");
                setFlightPreview(null);
              }}
              className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-2.5 py-2 font-mono text-xs text-white"
            >
              {allPerpMarkets.slice(0, 60).map((m) => (
                <option key={m.symbol} value={m.symbol}>
                  {m.symbol} (${m.markPrice.toFixed(2)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="font-mono text-[11px] text-slate-400">Position Side</label>
            <div className="mt-1 grid grid-cols-2 gap-1">
              {(["long", "short"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    setSide(s);
                    setCustomStrike("");
                  }}
                  className={`rounded-lg border py-2 font-mono text-xs font-semibold uppercase ${
                    side === s
                      ? s === "long"
                        ? "border-signal-mint bg-signal-mint/15 text-signal-mint"
                        : "border-signal-crimson bg-signal-crimson/15 text-signal-crimson"
                      : "border-ink-700 bg-ink-950 text-slate-400"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Notional + Leverage */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="font-mono text-[11px] text-slate-400">Notional Size (USD)</label>
            <input
              type="number"
              min={500}
              step={500}
              value={notionalUsd}
              onChange={(e) => setNotionalUsd(Math.max(100, Number(e.target.value) || 0))}
              className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="font-mono text-[11px] text-slate-400">
              Leverage: <span className="text-white">{leverage}x</span> (max {selectedMarket.maxLeverage}x)
            </label>
            <input
              type="range"
              min={2}
              max={Math.min(20, Math.max(selectedMarket.maxLeverage, 2))}
              step={1}
              value={leverage}
              onChange={(e) => {
                setLeverage(Number(e.target.value));
                setCustomStrike("");
              }}
              className="mt-3 w-full accent-signal-mint"
            />
          </div>
        </div>

        {/* Barrier Strike + Coverage + Horizon */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="font-mono text-[11px] text-slate-400">
              Barrier Strike K (auto ${shield.barrierStrike.toFixed(2)})
            </label>
            <input
              type="number"
              step="any"
              placeholder={shield.barrierStrike.toFixed(2)}
              value={customStrike}
              onChange={(e) => setCustomStrike(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500"
            />
          </div>
          <div>
            <label className="font-mono text-[11px] text-slate-400">Protection Horizon</label>
            <select
              value={horizonSecs}
              onChange={(e) => setHorizonSecs(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-2.5 py-2 font-mono text-xs text-white"
            >
              <option value={3600}>1 Hour</option>
              <option value={14_400}>4 Hours</option>
              <option value={86_400}>24 Hours</option>
            </select>
          </div>
        </div>

        <div>
          <div className="flex justify-between font-mono text-[11px] text-slate-400">
            <span>Margin Protection Coverage</span>
            <span className="text-signal-mint">{Math.round(coverageRatio * 100)}% of margin</span>
          </div>
          <input
            type="range"
            min={0.5}
            max={1.25}
            step={0.05}
            value={coverageRatio}
            onChange={(e) => setCoverageRatio(Number(e.target.value))}
            className="mt-1.5 w-full accent-signal-mint"
          />
        </div>

        {/* Hedge Recipe Summary */}
        <div className="rounded-lg border border-signal-mint/30 bg-signal-mint/5 p-3 font-mono text-xs tabular-nums">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-signal-mint">
            Recommended pm-AMM Tail Hedge
          </div>
          <div className="mt-1.5 text-slate-200">
            Buy{" "}
            <span className="font-bold text-white">
              {shield.hedgeShares.toFixed(0)} {shield.hedgeTokenSide.toUpperCase()}
            </span>{" "}
            on <span className="text-signal-cyan">&quot;{shield.symbol} &gt; ${shield.barrierStrike.toFixed(2)}&quot;</span>
          </div>
          <div className="mt-2 space-y-1 text-[11px] text-slate-400">
            <div className="flex justify-between">
              <span>Upfront Max Cost (incl. 2% fee)</span>
              <span className="text-white">
                ${shield.hedgeCostUsd.toFixed(2)} ({shield.hedgeCostPctOfMargin.toFixed(1)}% of margin)
              </span>
            </div>
            <div className="flex justify-between">
              <span>Trigger Probability Φ(d₂)</span>
              <span className="text-signal-amber">{(shield.triggerFairProb * 100).toFixed(1)}%</span>
            </div>
            <div className="flex justify-between">
              <span>Combined Breakeven</span>
              <span className="text-slate-200">${shield.breakevenSpotPrice.toFixed(2)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Right 8 cols: KPI Strip + Interactive Payoff Chart + Dual Execution */}
      <div className="xl:col-span-8 flex flex-col gap-4">
        {/* KPI Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Phoenix Liquidation</div>
            <div className="mt-1 text-lg font-bold text-signal-crimson">
              ${shield.liquidationPrice.toFixed(2)}
            </div>
            <div className="text-[10px] text-slate-500">
              {shield.distanceToLiqPct.toFixed(1)}% from mark (${shield.markPrice.toFixed(2)})
            </div>
          </div>

          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Unhedged Wipeout</div>
            <div className="mt-1 text-lg font-bold text-signal-crimson">
              -${shield.initialMarginUsd.toFixed(0)}
            </div>
            <div className="text-[10px] text-slate-500">-100% margin loss on wick</div>
          </div>

          <div className="rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-slate-400">Hedged PnL @ Liq</div>
            <div className="mt-1 text-lg font-bold text-signal-mint">
              {shield.hedgedPnLAtLiquidationUsd >= 0 ? "+" : "-"}$
              {Math.abs(shield.hedgedPnLAtLiquidationUsd).toFixed(0)}
            </div>
            <div className="text-[10px] text-slate-500">Hard binary drawdown floor</div>
          </div>

          <div className="rounded-xl border border-signal-mint/40 bg-signal-mint/10 p-3 font-mono tabular-nums">
            <div className="text-[11px] text-signal-mint">Liquidation Loss Saved</div>
            <div className="mt-1 text-lg font-bold text-white">
              +${shield.liquidationLossSavedUsd.toFixed(0)}
            </div>
            <div className="text-[10px] text-signal-mint/80">
              Zero stop-loss wick-outs
            </div>
          </div>
        </div>

        {/* Interactive Payoff Curve Chart */}
        <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                Combined PnL vs Spot Price at Expiry (USD)
              </h3>
              <p className="text-[11px] text-slate-400">
                Compare unhedged Phoenix perp liquidation cliff against STRIKE binary-shielded floor
              </p>
            </div>
            <div className="flex items-center gap-4 font-mono text-[11px]">
              <span className="flex items-center gap-1.5 text-signal-mint">
                <span className="h-2 w-4 rounded-sm bg-signal-mint" />
                STRIKE Hedged PnL
              </span>
              <span className="flex items-center gap-1.5 text-signal-crimson">
                <span className="h-0.5 w-4 border-t-2 border-dashed border-signal-crimson" />
                Unhedged Perp
              </span>
            </div>
          </div>

          <div className="h-[300px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={shield.payoffCurve}
                margin={{ top: 10, right: 20, left: 10, bottom: 8 }}
              >
                <defs>
                  <linearGradient id="hedgedFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#14F195" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#14F195" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis
                  dataKey="spotPrice"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(v: number) => `$${v.toFixed(v >= 100 ? 0 : 1)}`}
                  stroke="#64748B"
                  tick={{ fontSize: 11, fontFamily: "monospace" }}
                />
                <YAxis
                  tickFormatter={(v: number) => `$${v.toFixed(0)}`}
                  stroke="#64748B"
                  tick={{ fontSize: 11, fontFamily: "monospace" }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0C1017",
                    borderColor: "#223044",
                    borderRadius: 8,
                    fontFamily: "monospace",
                    fontSize: 11,
                  }}
                  labelFormatter={(val) => `Spot Price: $${Number(val).toFixed(2)}`}
                  formatter={(value, name) => [
                    `$${Number(value).toFixed(2)}`,
                    name === "combinedPnlUsd"
                      ? "STRIKE Hedged PnL"
                      : name === "unhedgedPerpPnlUsd"
                        ? "Unhedged Perp PnL"
                        : "Binary Hedge Leg",
                  ]}
                />
                <ReferenceLine y={0} stroke="#475569" strokeWidth={1} />
                <ReferenceLine
                  x={shield.entryPrice}
                  stroke="#38BDF8"
                  strokeDasharray="3 3"
                  label={{ value: "Entry", fill: "#38BDF8", fontSize: 10, position: "top" }}
                />
                <ReferenceLine
                  x={shield.liquidationPrice}
                  stroke="#FF5C77"
                  strokeDasharray="4 4"
                  label={{ value: "Liq", fill: "#FF5C77", fontSize: 10, position: "insideTopLeft" }}
                />
                <ReferenceLine
                  x={shield.barrierStrike}
                  stroke="#F5B742"
                  strokeDasharray="4 4"
                  label={{ value: "Barrier K", fill: "#F5B742", fontSize: 10, position: "insideBottomRight" }}
                />
                <Area
                  type="linear"
                  dataKey="combinedPnlUsd"
                  stroke="#14F195"
                  strokeWidth={2.5}
                  fill="url(#hedgedFill)"
                  dot={false}
                />
                <Line
                  type="linear"
                  dataKey="unhedgedPerpPnlUsd"
                  stroke="#FF5C77"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Dual Execution Panel */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Leg 1: Live Devnet pm-AMM Hedge */}
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
            <div className="font-mono text-xs font-bold uppercase tracking-wider text-signal-mint">
              Leg 1 · Live Devnet pm-AMM Hedge
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Executes a real slippage-protected `client.send.swap` on Solana Devnet PREDICT pm-AMM
              with your auto-funded burner wallet.
            </p>
            <button
              onClick={() => void handleExecuteDevnetHedge()}
              disabled={execLoading || !wallet.client}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-signal-mint px-4 py-2.5 font-mono text-xs font-bold uppercase text-ink-950 hover:brightness-110 disabled:opacity-50"
            >
              {execLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              Execute {shield.hedgeTokenSide.toUpperCase()} Hedge on Devnet
            </button>
            {execResult && (
              <div
                className={`mt-3 rounded-lg border p-2.5 font-mono text-[11px] ${
                  execResult.type === "ok"
                    ? "border-signal-mint/40 bg-signal-mint/10 text-signal-mint"
                    : "border-signal-crimson/40 bg-signal-crimson/10 text-signal-crimson"
                }`}
              >
                <div>{execResult.text}</div>
                {execResult.solscanUrl && (
                  <a
                    href={execResult.solscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex items-center gap-1 font-semibold underline"
                  >
                    View Hedge Tx on Solscan Devnet <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Leg 2: Unsigned Phoenix Flight Mainnet Order Preview */}
          <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-signal-amber">
                Leg 2 · Phoenix Flight Tx (@ellipsis-labs/rise)
              </span>
              <span className="rounded bg-signal-amber/15 px-1.5 py-0.5 font-mono text-[10px] text-signal-amber">
                UNSIGNED PREVIEW
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Builds a real Flight-wrapped Phoenix IOC market order (`wrapInstructionWithFlight`)
              for wallet signing — zero mainnet funds spent.
            </p>
            <button
              onClick={() => void handleBuildPhoenixFlightTx()}
              disabled={flightLoading}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-signal-amber/50 bg-signal-amber/15 px-4 py-2.5 font-mono text-xs font-bold uppercase text-signal-amber hover:bg-signal-amber/25 disabled:opacity-50"
            >
              {flightLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileCode2 className="h-4 w-4" />
              )}
              Build Unsigned Phoenix Flight Tx
            </button>

            {flightError && (
              <div className="mt-3 rounded-lg border border-signal-crimson/40 bg-signal-crimson/10 p-2 font-mono text-[11px] text-signal-crimson">
                {flightError}
              </div>
            )}

            {flightPreview && (
              <div className="mt-3 space-y-1.5 rounded-lg border border-ink-700 bg-ink-950 p-2.5 font-mono text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-500">Flight Program</span>
                  <span className="text-signal-amber">{flightPreview.outerProgramId.slice(0, 14)}...</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Phoenix Perp Program</span>
                  <span className="text-slate-300">{flightPreview.phoenixProgramId.slice(0, 14)}...</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Trader Account PDA</span>
                  <span className="text-slate-300">{flightPreview.traderAccountPda.slice(0, 14)}...</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Packet (Lots / Ticks)</span>
                  <span className="text-white">
                    {flightPreview.orderPacket.side} · {flightPreview.orderPacket.numBaseLots} lots @{" "}
                    {flightPreview.orderPacket.priceInTicks}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Accounts / Ix Bytes</span>
                  <span className="text-signal-cyan">
                    {flightPreview.accountsCount} accts · {flightPreview.instructionByteLength} B (2bp Flight)
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-ink-800 pt-1.5">
                  <span className="truncate pr-2 text-[10px] text-slate-500">
                    Tx B64: {flightPreview.unsignedTxBase64.slice(0, 32)}...
                  </span>
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(flightPreview.unsignedTxBase64);
                      setCopiedTx(true);
                      setTimeout(() => setCopiedTx(false), 1500);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-ink-700 bg-ink-900 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
                  >
                    {copiedTx ? <Check className="h-3 w-3 text-signal-mint" /> : <Copy className="h-3 w-3" />}
                    Copy B64
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
