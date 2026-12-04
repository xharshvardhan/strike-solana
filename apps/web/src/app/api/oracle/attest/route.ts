import { Keypair } from "@solana/web3.js";
import {
  type BarrierComparator,
  type SignedOracleAttestation,
  signBinaryOracleAttestation,
  signGroupOracleAttestation,
  verifyOracleAttestation,
} from "@strike/chain";
import { defaultMarketDataEngine } from "@strike/data";
import bs58 from "bs58";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Deterministic session Oracle Authority keypair (optionally seeded via env)
const oracleKeypair: Keypair = (() => {
  const secret = process.env.STRIKE_ORACLE_SECRET_BASE58;
  if (secret) {
    try {
      return Keypair.fromSecretKey(bs58.decode(secret));
    } catch {
      // fall through
    }
  }
  return Keypair.generate();
})();

const attestationLog: SignedOracleAttestation[] = [];

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "SOL").toUpperCase();
    const snapshot = await defaultMarketDataEngine.captureMultiSourcePrice(symbol);

    return NextResponse.json({
      oracleAuthority: oracleKeypair.publicKey.toBase58(),
      snapshot,
      auditLog: attestationLog.slice(0, 25),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to capture oracle snapshot" },
      { status: 500 },
    );
  }
}

interface AttestRequestBody {
  kind?: "binary" | "range_group";
  symbol: string;
  marketPda: string;
  strike?: number;
  comparator?: BarrierComparator;
  thresholds?: number[];
  endTs?: number;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as AttestRequestBody;
    const symbol = (body.symbol ?? "SOL").toUpperCase();
    const marketPda = body.marketPda || Keypair.generate().publicKey.toBase58();
    const endTs = body.endTs ?? Math.floor(Date.now() / 1000);

    const snapshot = await defaultMarketDataEngine.captureMultiSourcePrice(symbol);
    if (!snapshot.healthy) {
      return NextResponse.json(
        {
          error: snapshot.healthReason ?? "Oracle feed unhealthy (fail-closed circuit breaker)",
          snapshot,
        },
        { status: 422 },
      );
    }

    let attestation: SignedOracleAttestation;
    if (body.kind === "range_group" && Array.isArray(body.thresholds) && body.thresholds.length > 0) {
      attestation = await signGroupOracleAttestation({
        groupPda: marketPda,
        symbol,
        thresholds: body.thresholds.map(Number),
        endTs,
        snapshot,
        oracleKeypair,
      });
    } else {
      const strike = Number(body.strike ?? snapshot.medianPrice);
      attestation = await signBinaryOracleAttestation({
        marketPda,
        symbol,
        strike,
        comparator: body.comparator ?? "gt",
        endTs,
        snapshot,
        oracleKeypair,
      });
    }

    const verified = await verifyOracleAttestation(attestation);
    attestationLog.unshift(attestation);
    if (attestationLog.length > 50) attestationLog.length = 50;

    return NextResponse.json({
      attestation,
      verified,
      snapshot,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to sign oracle attestation" },
      { status: 500 },
    );
  }
}
