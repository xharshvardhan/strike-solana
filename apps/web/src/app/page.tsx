"use client";

import "@/lib/polyfills";

import { BurnerWalletBar } from "@/components/BurnerWalletBar";
import { CoherenceArbPanel } from "@/components/CoherenceArbPanel";
import { LiquidationShield } from "@/components/LiquidationShield";
import { MarketsBoard } from "@/components/MarketsBoard";
import { OracleResolverPanel } from "@/components/OracleResolverPanel";
import { useBurnerWallet } from "@/hooks/useBurnerWallet";
import type { CreatedBurnerMarket, MarketsApiResponse } from "@/lib/types";
import {
  Activity,
  ExternalLink,
  Fingerprint,
  Layers,
  Loader2,
  RefreshCw,
  Shield,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type TabId = "markets" | "shield" | "coherence" | "oracle";

const TABS: Array<{ id: TabId; label: string; subtitle: string; icon: typeof Activity }> = [
  {
    id: "markets",
    label: "Live Markets Board",
    subtitle: "Φ(d₂) vs pm-AMM Edge · 1-Tap Swap",
    icon: Activity,
  },
  {
    id: "shield",
    label: "Perp Liquidation Shield",
    subtitle: "Payoff Floor · Phoenix Flight Tx",
    icon: Shield,
  },
  {
    id: "coherence",
    label: "Coherence Arb Solver",
    subtitle: "Σp ≠ 1 Dutch-Book · Fail-Closed",
    icon: Layers,
  },
  {
    id: "oracle",
    label: "Ed25519 Oracle Resolver",
    subtitle: "Multi-Source Median · Solscan Audit",
    icon: Fingerprint,
  },
];

export default function StrikeTerminalPage() {
  const wallet = useBurnerWallet();
  const [activeTab, setActiveTab] = useState<TabId>("markets");
  const [shieldSymbol, setShieldSymbol] = useState<string>("SOL");
  const [data, setData] = useState<MarketsApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [createdMarkets, setCreatedMarkets] = useState<CreatedBurnerMarket[]>([]);

  const loadMarkets = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await fetch("/api/markets", { cache: "no-store" });
      if (!res.ok) throw new Error(`API HTTP ${res.status}`);
      const json = (await res.json()) as MarketsApiResponse;
      setData(json);
      setFetchError(null);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadMarkets(true);
    const id = setInterval(() => void loadMarkets(false), 15_000);
    return () => clearInterval(id);
  }, [loadMarkets]);

  const solMarket = data?.allPerpMarkets.find((m) => m.symbol === "SOL") ?? null;

  return (
    <div className="min-h-screen bg-ink-950 text-slate-100">
      <BurnerWalletBar
        wallet={wallet}
        livePerpsFeed={data?.livePerpsFeed ?? false}
        totalPhoenixMarkets={data?.totalPhoenixMarkets ?? 0}
        activeDevnetPoolsCount={data?.activeDevnetPoolsCount ?? 0}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
        {/* Top Navigation Tabs + Live Refresh */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2 text-left transition ${
                    active
                      ? "border-signal-mint/60 bg-signal-mint/10 text-white"
                      : "border-ink-700 bg-ink-900 text-slate-400 hover:border-slate-600 hover:text-white"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? "text-signal-mint" : "text-slate-500"}`}
                  />
                  <div>
                    <div className="font-mono text-xs font-bold">{tab.label}</div>
                    <div className="hidden font-mono text-[10px] text-slate-400 md:block">
                      {tab.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            {wallet.receipts.length > 0 && (
              <button
                onClick={() => setActiveTab("oracle")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-signal-mint/30 bg-signal-mint/10 px-2.5 py-1.5 font-mono text-[11px] text-signal-mint hover:bg-signal-mint/20"
              >
                <span>{wallet.receipts.length} Devnet Tx{wallet.receipts.length === 1 ? "" : "s"}</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={() => void loadMarkets(false)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-ink-700 bg-ink-900 px-3 py-1.5 font-mono text-xs text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Content Body */}
        {loading && !data ? (
          <div className="flex h-64 items-center justify-center gap-3 rounded-xl border border-ink-700 bg-ink-900 font-mono text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-signal-mint" />
            Streaming live Phoenix Perps, Pacifica basis &amp; Solana Devnet PREDICT pm-AMM pools...
          </div>
        ) : fetchError && !data ? (
          <div className="rounded-xl border border-signal-crimson/40 bg-signal-crimson/10 p-6 font-mono text-xs text-signal-crimson">
            Failed to load live market data: {fetchError}
          </div>
        ) : data ? (
          <>
            {activeTab === "markets" && (
              <MarketsBoard
                boards={data.barrierBoards}
                wallet={wallet}
                onRefreshData={() => loadMarkets(false)}
                onOpenShield={(sym) => {
                  setShieldSymbol(sym);
                  setActiveTab("shield");
                }}
                onMarketCreated={(m) => {
                  setCreatedMarkets((prev) => [m, ...prev]);
                }}
              />
            )}

            {activeTab === "shield" && (
              <LiquidationShield
                allPerpMarkets={data.allPerpMarkets}
                devnetPools={data.devnetPools}
                wallet={wallet}
                initialSymbol={shieldSymbol}
              />
            )}

            {activeTab === "coherence" && (
              <CoherenceArbPanel
                solMarket={solMarket}
                devnetPools={data.devnetPools}
                wallet={wallet}
              />
            )}

            {activeTab === "oracle" && (
              <OracleResolverPanel
                allPerpMarkets={data.allPerpMarkets}
                createdMarkets={createdMarkets}
                wallet={wallet}
              />
            )}
          </>
        ) : null}

        {/* Subtle Mathematical Footer */}
        <footer className="mt-8 border-t border-ink-800 pt-4 font-mono text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
          <div>
            Gaussian Duality: P_amm = Φ((y − x) / L₀√(T − t)) ↔ P_fair = Φ(d₂) · PREDICT pm-AMM
            Program GV1FMG...N16y (Devnet) · Phoenix Rise SDK v0.12.1 (Unsigned Flight Preview)
          </div>
          <div>Strictly Solana Devnet Execution · Zero Mainnet Funds Touched</div>
        </footer>
      </main>
    </div>
  );
}
