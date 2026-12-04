"use client";

import type { BurnerWalletHandle } from "@/hooks/useBurnerWallet";
import type { CompactPerpMarket, CreatedBurnerMarket } from "@/lib/types";
import { PublicKey } from "@solana/web3.js";
import {
  type BarrierComparator,
  type SignedOracleAttestation,
  solscanAccountUrl,
  solscanTxUrl,
  verifyOracleAttestation,
} from "@strike/chain/browser";
import {
  CheckCircle2,
  ExternalLink,
  Fingerprint,
  KeyRound,
  Loader2,
  Receipt,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useState } from "react";

interface Props {
  allPerpMarkets: CompactPerpMarket[];
  createdMarkets: CreatedBurnerMarket[];
  wallet: BurnerWalletHandle;
}

export function OracleResolverPanel({ allPerpMarkets, createdMarkets, wallet }: Props) {
  const [symbol, setSymbol] = useState("SOL");
  const selectedPerp = allPerpMarkets.find((m) => m.symbol === symbol) ?? allPerpMarkets[0];
  const [strikeInput, setStrikeInput] = useState<string>("");
  const [comparator, setComparator] = useState<BarrierComparator>("gt");
  const [targetMarketPda, setTargetMarketPda] = useState<string>(
    createdMarkets[0]?.marketPda ?? "",
  );

  const [signing, setSigning] = useState(false);
  const [attestations, setAttestations] = useState<SignedOracleAttestation[]>([]);
  const [verifyMap, setVerifyMap] = useState<Record<string, { valid: boolean; reason?: string }>>({});
  const [error, setError] = useState<string | null>(null);

  const [resolvingPda, setResolvingPda] = useState<string | null>(null);
  const [resolveNote, setResolveNote] = useState<{
    type: "ok" | "err";
    text: string;
    solscanUrl?: string;
  } | null>(null);

  const effectiveStrike =
    Number(strikeInput) > 0
      ? Number(strikeInput)
      : Number(((selectedPerp?.markPrice ?? 68) * 0.995).toFixed(2));

  const handleCaptureAndSign = async () => {
    setSigning(true);
    setError(null);
    try {
      const res = await fetch("/api/oracle/attest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "binary",
          symbol,
          strike: effectiveStrike,
          comparator,
          marketPda:
            targetMarketPda.trim() ||
            wallet.address ||
            "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Oracle attestation failed");
      const att = json.attestation as SignedOracleAttestation;
      setAttestations((prev) => [att, ...prev]);

      // Immediately run independent client-side Ed25519 + SHA-256 verification in browser!
      const localCheck = await verifyOracleAttestation(att);
      setVerifyMap((prev) => ({ ...prev, [att.sha256Hex]: localCheck }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSigning(false);
    }
  };

  const handleResolveBurnerMarket = async (m: CreatedBurnerMarket, side: "yes" | "no") => {
    if (!wallet.client) return;
    setResolvingPda(m.marketPda);
    setResolveNote(null);
    try {
      const sig = await wallet.client.send.resolveMarket(new PublicKey(m.marketPda), side);
      const url = solscanTxUrl(sig, "devnet");
      wallet.pushReceipt({
        action: "resolve",
        label: `Oracle Resolved "${m.name}" -> ${side.toUpperCase()}`,
        signature: sig,
      });
      setResolveNote({
        type: "ok",
        text: `Resolved ${m.name} on-chain to ${side.toUpperCase()}!`,
        solscanUrl: url,
      });
    } catch (err) {
      setResolveNote({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setResolvingPda(null);
    }
  };

  const handleClaimWinnings = async (m: CreatedBurnerMarket) => {
    if (!wallet.client) return;
    setResolvingPda(m.marketPda);
    setResolveNote(null);
    try {
      const sig = await wallet.client.send.claimWinnings(new PublicKey(m.marketPda));
      const url = solscanTxUrl(sig, "devnet");
      wallet.pushReceipt({
        action: "claim",
        label: `Claimed mUSDC winnings on "${m.name}"`,
        signature: sig,
      });
      setResolveNote({
        type: "ok",
        text: `Claimed winning mUSDC payout on "${m.name}"!`,
        solscanUrl: url,
      });
      await wallet.refresh();
    } catch (err) {
      setResolveNote({
        type: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setResolvingPda(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left 5 cols: Multi-Source Oracle Signer + Burner-Owned Market Settlement */}
      <div className="xl:col-span-5 flex flex-col gap-4">
        <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
          <div className="flex items-center gap-2 font-mono text-sm font-bold text-white">
            <Fingerprint className="h-4 w-4 text-signal-mint" />
            Deterministic Multi-Source Ed25519 Oracle
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Captures live settlement snapshots across Phoenix Oracle, Phoenix Mark, Pacifica
            Oracle &amp; Binance Spot, enforces cross-venue dispersion circuit breakers, computes a
            canonical SHA-256 digest, and signs with Ed25519.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <div>
              <label className="font-mono text-[11px] text-slate-400">Asset Symbol</label>
              <select
                value={symbol}
                onChange={(e) => {
                  setSymbol(e.target.value);
                  setStrikeInput("");
                }}
                className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-2.5 py-2 font-mono text-xs text-white"
              >
                {allPerpMarkets.slice(0, 40).map((m) => (
                  <option key={m.symbol} value={m.symbol}>
                    {m.symbol} (${m.markPrice.toFixed(2)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-mono text-[11px] text-slate-400">Barrier Condition</label>
              <select
                value={comparator}
                onChange={(e) => setComparator(e.target.value as BarrierComparator)}
                className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-2.5 py-2 font-mono text-xs text-white"
              >
                <option value="gt">Median &gt; Strike (YES)</option>
                <option value="gte">Median ≥ Strike (YES)</option>
                <option value="lt">Median &lt; Strike (YES)</option>
              </select>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <div>
              <label className="font-mono text-[11px] text-slate-400">
                Strike K (USD)
              </label>
              <input
                type="number"
                step="any"
                placeholder={effectiveStrike.toString()}
                value={strikeInput}
                onChange={(e) => setStrikeInput(e.target.value)}
                className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500"
              />
            </div>
            <div>
              <label className="font-mono text-[11px] text-slate-400">Market PDA (optional)</label>
              <input
                type="text"
                placeholder="Auto or paste Devnet PDA"
                value={targetMarketPda}
                onChange={(e) => setTargetMarketPda(e.target.value)}
                className="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500"
              />
            </div>
          </div>

          <button
            onClick={() => void handleCaptureAndSign()}
            disabled={signing}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-signal-mint px-4 py-2.5 font-mono text-xs font-bold uppercase text-ink-950 hover:brightness-110 disabled:opacity-50"
          >
            {signing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="h-4 w-4" />
            )}
            Capture Live Multi-Source Snapshot &amp; Sign Ed25519
          </button>

          {error && (
            <div className="mt-3 rounded-lg border border-signal-crimson/40 bg-signal-crimson/10 p-2.5 font-mono text-[11px] text-signal-crimson">
              {error}
            </div>
          )}
        </div>

        {/* Burner-Owned Markets (On-Chain Resolve & Claim) */}
        <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
          <div className="font-mono text-xs font-bold uppercase tracking-wider text-signal-cyan">
            Your Burner-Owned Devnet Markets (Resolve &amp; Claim)
          </div>
          {createdMarkets.length === 0 ? (
            <p className="mt-2 font-mono text-[11px] text-slate-500">
              Launch a 5-minute barrier market from the Markets Board tab to test on-chain{" "}
              <code className="text-slate-300">resolveMarket</code> +{" "}
              <code className="text-slate-300">claimWinnings</code> directly from your burner
              authority (or run <code className="text-signal-mint">node scripts/verify-e2e.mjs --full-lifecycle</code>).
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {createdMarkets.map((m) => (
                <div
                  key={m.marketPda}
                  className="rounded-lg border border-ink-800 bg-ink-950 p-3 font-mono text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">{m.name}</span>
                    <a
                      href={solscanAccountUrl(m.marketPda, "devnet")}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-signal-cyan hover:underline"
                    >
                      PDA <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      onClick={() => void handleResolveBurnerMarket(m, "yes")}
                      disabled={resolvingPda === m.marketPda}
                      className="rounded border border-signal-mint/40 bg-signal-mint/10 px-2.5 py-1 text-[11px] text-signal-mint hover:bg-signal-mint/20"
                    >
                      Resolve YES
                    </button>
                    <button
                      onClick={() => void handleResolveBurnerMarket(m, "no")}
                      disabled={resolvingPda === m.marketPda}
                      className="rounded border border-signal-crimson/40 bg-signal-crimson/10 px-2.5 py-1 text-[11px] text-signal-crimson hover:bg-signal-crimson/20"
                    >
                      Resolve NO
                    </button>
                    <button
                      onClick={() => void handleClaimWinnings(m)}
                      disabled={resolvingPda === m.marketPda}
                      className="rounded border border-signal-amber/40 bg-signal-amber/10 px-2.5 py-1 text-[11px] text-signal-amber hover:bg-signal-amber/20"
                    >
                      Claim mUSDC
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {resolveNote && (
            <div
              className={`mt-3 rounded-lg border p-2.5 font-mono text-[11px] ${
                resolveNote.type === "ok"
                  ? "border-signal-mint/40 bg-signal-mint/10 text-signal-mint"
                  : "border-signal-crimson/40 bg-signal-crimson/10 text-signal-crimson"
              }`}
            >
              <div>{resolveNote.text}</div>
              {resolveNote.solscanUrl && (
                <a
                  href={resolveNote.solscanUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-center gap-1 font-semibold underline"
                >
                  View on Solscan Devnet <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right 7 cols: Signed Attestation Audit Log + Session Solscan Receipt Tape */}
      <div className="xl:col-span-7 flex flex-col gap-4">
        <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-white">
              <ShieldCheck className="h-4 w-4 text-signal-mint" />
              Cryptographically Verified Ed25519 Attestation Log
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {attestations.length} signed proof{attestations.length === 1 ? "" : "s"}
            </span>
          </div>

          {attestations.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed border-ink-700 p-6 text-center font-mono text-xs text-slate-500">
              Click &quot;Capture Live Multi-Source Snapshot &amp; Sign Ed25519&quot; to pull live
              Phoenix + Pacifica + Binance feeds, sign an attestation, and verify it client-side in
              your browser.
            </div>
          ) : (
            <div className="mt-3 space-y-3">
              {attestations.map((att) => {
                const check = verifyMap[att.sha256Hex];
                return (
                  <div
                    key={att.sha256Hex}
                    className="rounded-lg border border-ink-700 bg-ink-950 p-3 font-mono text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white">
                          {att.payload.symbol} {att.payload.comparator === "lt" ? "<" : ">"}{" "}
                          ${att.payload.strike}
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                            att.payload.outcome === "yes"
                              ? "bg-signal-mint/15 text-signal-mint"
                              : "bg-signal-crimson/15 text-signal-crimson"
                          }`}
                        >
                          OUTCOME: {att.payload.outcome}
                        </span>
                      </div>

                      {check && (
                        <span
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold ${
                            check.valid
                              ? "bg-signal-mint/15 text-signal-mint"
                              : "bg-signal-crimson/15 text-signal-crimson"
                          }`}
                        >
                          {check.valid ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <XCircle className="h-3 w-3" />
                          )}
                          {check.valid ? "BROWSER ED25519 VERIFIED" : `INVALID: ${check.reason}`}
                        </span>
                      )}
                    </div>

                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                      <div>
                        <span className="text-slate-500">Median Price</span>
                        <div className="font-bold text-signal-cyan">
                          ${att.payload.medianPrice.toFixed(4)}
                        </div>
                      </div>
                      <div>
                        <span className="text-slate-500">Venue Dispersion</span>
                        <div className="text-signal-mint">{att.payload.dispersionBps} bps (OK)</div>
                      </div>
                      <div className="col-span-2">
                        <span className="text-slate-500">Sources ({att.payload.sources.length})</span>
                        <div className="truncate text-slate-300">
                          {att.payload.sources
                            .map((s) => `${s.venue}=$${s.price.toFixed(2)}`)
                            .join(" · ")}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2 space-y-1 border-t border-ink-800 pt-2 text-[10px] text-slate-400">
                      <div className="truncate">
                        <span className="text-slate-500">Oracle Authority:</span>{" "}
                        {att.oracleAuthority}
                      </div>
                      <div className="truncate">
                        <span className="text-slate-500">SHA-256 Digest:</span> {att.sha256Hex}
                      </div>
                      <div className="truncate">
                        <span className="text-slate-500">Ed25519 Sig:</span> {att.signatureBase58}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Live Session Solscan Devnet Receipt Tape */}
        <div className="rounded-xl border border-ink-700 bg-ink-900 p-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-white">
              <Receipt className="h-4 w-4 text-signal-cyan" />
              Verified Solana Devnet Transaction Receipts
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {wallet.receipts.length} confirmed tx{wallet.receipts.length === 1 ? "" : "s"}
            </span>
          </div>

          {wallet.receipts.length === 0 ? (
            <div className="mt-3 font-mono text-xs text-slate-500">
              Your auto-funded burner wallet transactions (faucet, pm-AMM swaps, atomic arb bundles,
              oracle resolutions) appear here with direct Solscan Devnet links.
            </div>
          ) : (
            <div className="mt-3 divide-y divide-ink-800">
              {wallet.receipts.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 font-mono text-xs"
                >
                  <div>
                    <span className="mr-2 rounded bg-ink-800 px-1.5 py-0.5 text-[10px] uppercase text-signal-cyan">
                      {r.action}
                    </span>
                    <span className="text-slate-200">{r.label}</span>
                  </div>
                  <a
                    href={r.solscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-signal-mint hover:underline"
                  >
                    {r.signature.slice(0, 10)}...
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
