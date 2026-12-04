/**
 * Deterministic Multi-Source Ed25519 Oracle Resolver.
 *
 * Aggregates multi-venue settlement prices (Phoenix Oracle, Phoenix Mark, Pacifica Oracle,
 * Binance Spot), enforces cross-venue dispersion circuit breakers, constructs a canonical
 * SHA-256 attestation digest, signs it with the Oracle Authority Ed25519 key, verifies the
 * signature locally, and settles PREDICT pm-AMM binary markets or multi-leg range groups
 * on Solana Devnet via `resolveMarket` / `flows.resolveGroup`.
 */
import type { PmAmmClient } from "@pm-amm/sdk";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  MarketDataEngine,
  type MultiSourcePriceSnapshot,
  type OraclePriceObservation,
} from "@strike/data";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { solscanTxUrl } from "./constants.js";

export type BarrierComparator = "gt" | "gte" | "lt" | "lte";

export interface OracleAttestationPayload {
  version: "strike-oracle-v1";
  kind: "binary" | "range_group";
  marketPda: string;
  symbol: string;
  /** Strike price for binary barriers, or sorted thresholds for range groups. */
  strike?: number;
  comparator?: BarrierComparator;
  thresholds?: number[];
  endTs: number;
  capturedAtMs: number;
  medianPrice: number;
  dispersionBps: number;
  sources: OraclePriceObservation[];
  outcome: "yes" | "no" | `bucket-${number}`;
  winningLegIndex?: number;
}

export interface SignedOracleAttestation {
  payload: OracleAttestationPayload;
  /** Canonical UTF-8 JSON string that was hashed and signed. */
  canonicalPayload: string;
  /** Hex-encoded SHA-256 digest of `canonicalPayload`. */
  sha256Hex: string;
  /** Base58 Ed25519 public key of the signing Oracle Authority. */
  oracleAuthority: string;
  /** Base58 Ed25519 detached signature over UTF-8 bytes of `canonicalPayload`. */
  signatureBase58: string;
  /** Optional on-chain Devnet resolution transaction signature. */
  txSignature?: string;
  solscanUrl?: string;
}

/** Deterministic sorted-key JSON canonicalizer so both signer & verifier hash identical bytes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** Cross-runtime SHA-256 hex digest (works identically in Node 18+/26 and browsers). */
export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function evaluateBinaryBarrier(
  medianPrice: number,
  strike: number,
  comparator: BarrierComparator = "gt",
): "yes" | "no" {
  switch (comparator) {
    case "gt":
      return medianPrice > strike ? "yes" : "no";
    case "gte":
      return medianPrice >= strike ? "yes" : "no";
    case "lt":
      return medianPrice < strike ? "yes" : "no";
    case "lte":
      return medianPrice <= strike ? "yes" : "no";
  }
}

export function evaluateRangeBucket(medianPrice: number, thresholds: readonly number[]): number {
  const sorted = [...thresholds].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    if (medianPrice <= sorted[i]) return i;
  }
  return sorted.length;
}

/** Sign a deterministic multi-source binary price-barrier oracle attestation using Ed25519. */
export async function signBinaryOracleAttestation(params: {
  marketPda: string;
  symbol: string;
  strike: number;
  comparator?: BarrierComparator;
  endTs: number;
  snapshot: MultiSourcePriceSnapshot;
  oracleKeypair: Keypair;
}): Promise<SignedOracleAttestation> {
  const {
    marketPda,
    symbol,
    strike,
    comparator = "gt",
    endTs,
    snapshot,
    oracleKeypair,
  } = params;

  if (!snapshot.healthy || snapshot.sources.length === 0) {
    throw new Error(
      `Oracle circuit-breaker refusal for ${symbol}: ${snapshot.healthReason ?? "unhealthy feed"}`,
    );
  }

  const outcome = evaluateBinaryBarrier(snapshot.medianPrice, strike, comparator);
  const payload: OracleAttestationPayload = {
    version: "strike-oracle-v1",
    kind: "binary",
    marketPda,
    symbol: symbol.toUpperCase(),
    strike,
    comparator,
    endTs,
    capturedAtMs: snapshot.capturedAtMs,
    medianPrice: snapshot.medianPrice,
    dispersionBps: snapshot.dispersionBps,
    sources: [...snapshot.sources].sort((a, b) => a.venue.localeCompare(b.venue)),
    outcome,
  };

  const canonicalPayload = canonicalJson(payload);
  const bytes = new TextEncoder().encode(canonicalPayload);
  const digestHex = await sha256Hex(bytes);
  const sig = nacl.sign.detached(bytes, oracleKeypair.secretKey);

  return {
    payload,
    canonicalPayload,
    sha256Hex: digestHex,
    oracleAuthority: oracleKeypair.publicKey.toBase58(),
    signatureBase58: bs58.encode(sig),
  };
}

/** Sign a deterministic multi-source range-group oracle attestation using Ed25519. */
export async function signGroupOracleAttestation(params: {
  groupPda: string;
  symbol: string;
  thresholds: number[];
  endTs: number;
  snapshot: MultiSourcePriceSnapshot;
  oracleKeypair: Keypair;
}): Promise<SignedOracleAttestation> {
  const { groupPda, symbol, thresholds, endTs, snapshot, oracleKeypair } = params;

  if (!snapshot.healthy || snapshot.sources.length === 0) {
    throw new Error(
      `Oracle circuit-breaker refusal for ${symbol}: ${snapshot.healthReason ?? "unhealthy feed"}`,
    );
  }

  const sortedThresholds = [...thresholds].sort((a, b) => a - b);
  const winningLegIndex = evaluateRangeBucket(snapshot.medianPrice, sortedThresholds);
  const payload: OracleAttestationPayload = {
    version: "strike-oracle-v1",
    kind: "range_group",
    marketPda: groupPda,
    symbol: symbol.toUpperCase(),
    thresholds: sortedThresholds,
    endTs,
    capturedAtMs: snapshot.capturedAtMs,
    medianPrice: snapshot.medianPrice,
    dispersionBps: snapshot.dispersionBps,
    sources: [...snapshot.sources].sort((a, b) => a.venue.localeCompare(b.venue)),
    outcome: `bucket-${winningLegIndex}`,
    winningLegIndex,
  };

  const canonicalPayload = canonicalJson(payload);
  const bytes = new TextEncoder().encode(canonicalPayload);
  const digestHex = await sha256Hex(bytes);
  const sig = nacl.sign.detached(bytes, oracleKeypair.secretKey);

  return {
    payload,
    canonicalPayload,
    sha256Hex: digestHex,
    oracleAuthority: oracleKeypair.publicKey.toBase58(),
    signatureBase58: bs58.encode(sig),
  };
}

/** Cryptographically verify an Ed25519 signed oracle attestation & its SHA-256 digest. */
export async function verifyOracleAttestation(
  attestation: SignedOracleAttestation,
): Promise<{ valid: boolean; reason?: string }> {
  try {
    const expectedCanonical = canonicalJson(attestation.payload);
    if (expectedCanonical !== attestation.canonicalPayload) {
      return { valid: false, reason: "Canonical payload mismatch" };
    }
    const bytes = new TextEncoder().encode(expectedCanonical);
    const expectedHash = await sha256Hex(bytes);
    if (expectedHash !== attestation.sha256Hex) {
      return { valid: false, reason: "SHA-256 digest mismatch" };
    }
    const pubkeyBytes = new PublicKey(attestation.oracleAuthority).toBytes();
    const sigBytes = bs58.decode(attestation.signatureBase58);
    const ok = nacl.sign.detached.verify(bytes, sigBytes, pubkeyBytes);
    return ok ? { valid: true } : { valid: false, reason: "Invalid Ed25519 signature" };
  } catch (err) {
    return {
      valid: false,
      reason: `Verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * End-to-end deterministic binary oracle resolution:
 * captures live multi-source prices -> signs Ed25519 proof -> verifies locally ->
 * executes `client.send.resolveMarket(marketPda, "yes" | "no")` on Solana Devnet.
 */
export async function resolveBinaryMarketWithOracle(params: {
  client: PmAmmClient;
  marketPda: PublicKey;
  symbol: string;
  strike: number;
  comparator?: BarrierComparator;
  endTs: number;
  oracleKeypair: Keypair;
  marketData?: MarketDataEngine;
  snapshotOverride?: MultiSourcePriceSnapshot;
  dryRun?: boolean;
}): Promise<SignedOracleAttestation> {
  const {
    client,
    marketPda,
    symbol,
    strike,
    comparator = "gt",
    endTs,
    oracleKeypair,
    marketData = new MarketDataEngine(),
    snapshotOverride,
    dryRun = false,
  } = params;

  const snapshot = snapshotOverride ?? (await marketData.captureMultiSourcePrice(symbol));
  const attestation = await signBinaryOracleAttestation({
    marketPda: marketPda.toBase58(),
    symbol,
    strike,
    comparator,
    endTs,
    snapshot,
    oracleKeypair,
  });

  const verification = await verifyOracleAttestation(attestation);
  if (!verification.valid) {
    throw new Error(`Self-verification failed: ${verification.reason}`);
  }

  if (!dryRun) {
    const side = attestation.payload.outcome === "yes" ? "yes" : "no";
    const txSignature = await client.send.resolveMarket(marketPda, side);
    attestation.txSignature = txSignature;
    attestation.solscanUrl = solscanTxUrl(txSignature, "devnet");
  }

  return attestation;
}

/**
 * End-to-end deterministic multi-outcome group oracle resolution:
 * captures live multi-source prices -> signs Ed25519 proof -> calls `client.flows.resolveGroup`.
 */
export async function resolveGroupWithOracle(params: {
  client: PmAmmClient;
  groupPda: PublicKey;
  legMarkets: (PublicKey | null)[];
  symbol: string;
  thresholds: number[];
  endTs: number;
  oracleKeypair: Keypair;
  marketData?: MarketDataEngine;
  snapshotOverride?: MultiSourcePriceSnapshot;
  dryRun?: boolean;
}): Promise<SignedOracleAttestation> {
  const {
    client,
    groupPda,
    legMarkets,
    symbol,
    thresholds,
    endTs,
    oracleKeypair,
    marketData = new MarketDataEngine(),
    snapshotOverride,
    dryRun = false,
  } = params;

  const snapshot = snapshotOverride ?? (await marketData.captureMultiSourcePrice(symbol));
  const attestation = await signGroupOracleAttestation({
    groupPda: groupPda.toBase58(),
    symbol,
    thresholds,
    endTs,
    snapshot,
    oracleKeypair,
  });

  const verification = await verifyOracleAttestation(attestation);
  if (!verification.valid) {
    throw new Error(`Self-verification failed: ${verification.reason}`);
  }

  if (!dryRun) {
    await client.flows.resolveGroup({
      group: groupPda,
      legMarkets,
      winningLeg: attestation.payload.winningLegIndex ?? null,
    });
  }

  return attestation;
}
