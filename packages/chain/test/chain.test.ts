import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  PHOENIX_MAINNET_KEYS,
  buildUnsignedPhoenixFlightOrder,
  evaluateBinaryBarrier,
  evaluateRangeBucket,
  signBinaryOracleAttestation,
  signGroupOracleAttestation,
  verifyOracleAttestation,
} from "../src/index.js";

describe("Deterministic Multi-Source Ed25519 Oracle Resolver", () => {
  it("signs and cryptographically verifies a binary barrier attestation, and detects tampering", async () => {
    const oracleKp = Keypair.generate();
    const marketPda = Keypair.generate().publicKey.toBase58();

    const attestation = await signBinaryOracleAttestation({
      marketPda,
      symbol: "SOL",
      strike: 67.5,
      comparator: "gt",
      endTs: 1_800_000_000,
      oracleKeypair: oracleKp,
      snapshot: {
        symbol: "SOL",
        capturedAtMs: 1_800_000_001_000,
        sources: [
          { venue: "phoenix_oracle", price: 67.84, timestampMs: 1_800_000_000_500 },
          { venue: "phoenix_mark", price: 67.86, timestampMs: 1_800_000_000_600 },
          { venue: "pacifica_oracle", price: 67.85, timestampMs: 1_800_000_000_400 },
        ],
        medianPrice: 67.85,
        minPrice: 67.84,
        maxPrice: 67.86,
        dispersionBps: 3,
        healthy: true,
      },
    });

    expect(attestation.payload.outcome).toBe("yes");
    expect(attestation.sha256Hex).toHaveLength(64);
    expect(attestation.oracleAuthority).toBe(oracleKp.publicKey.toBase58());

    const check = await verifyOracleAttestation(attestation);
    expect(check.valid).toBe(true);

    // Tamper with medianPrice -> verification MUST fail
    const tampered = {
      ...attestation,
      payload: { ...attestation.payload, medianPrice: 60.0 },
    };
    const badCheck = await verifyOracleAttestation(tampered);
    expect(badCheck.valid).toBe(false);
  });

  it("refuses unhealthy high-dispersion oracle snapshots (fail-closed circuit breaker)", async () => {
    const oracleKp = Keypair.generate();
    await expect(
      signBinaryOracleAttestation({
        marketPda: Keypair.generate().publicKey.toBase58(),
        symbol: "SOL",
        strike: 68,
        endTs: 1_800_000_000,
        oracleKeypair: oracleKp,
        snapshot: {
          symbol: "SOL",
          capturedAtMs: Date.now(),
          sources: [
            { venue: "phoenix_oracle", price: 68.0, timestampMs: Date.now() },
            { venue: "pacifica_oracle", price: 75.0, timestampMs: Date.now() },
          ],
          medianPrice: 71.5,
          minPrice: 68.0,
          maxPrice: 75.0,
          dispersionBps: 979,
          healthy: false,
          healthReason: "Cross-venue dispersion exceeded limit",
        },
      }),
    ).rejects.toThrow("circuit-breaker");
  });

  it("signs and verifies a 4-bucket range group attestation", async () => {
    const oracleKp = Keypair.generate();
    expect(evaluateBinaryBarrier(68, 68, "gt")).toBe("no");
    expect(evaluateBinaryBarrier(68, 68, "gte")).toBe("yes");
    expect(evaluateRangeBucket(66.5, [67, 68, 69])).toBe(0);
    expect(evaluateRangeBucket(67.5, [67, 68, 69])).toBe(1);
    expect(evaluateRangeBucket(68.5, [67, 68, 69])).toBe(2);
    expect(evaluateRangeBucket(70.0, [67, 68, 69])).toBe(3);

    const groupAtt = await signGroupOracleAttestation({
      groupPda: Keypair.generate().publicKey.toBase58(),
      symbol: "SOL",
      thresholds: [67, 68, 69],
      endTs: 1_800_000_000,
      oracleKeypair: oracleKp,
      snapshot: {
        symbol: "SOL",
        capturedAtMs: Date.now(),
        sources: [{ venue: "phoenix_oracle", price: 68.42, timestampMs: Date.now() }],
        medianPrice: 68.42,
        minPrice: 68.42,
        maxPrice: 68.42,
        dispersionBps: 0,
        healthy: true,
      },
    });
    expect(groupAtt.payload.winningLegIndex).toBe(2);
    expect(groupAtt.payload.outcome).toBe("bucket-2");
    expect((await verifyOracleAttestation(groupAtt)).valid).toBe(true);
  });
});

describe("Unsigned Phoenix Flight Tx Builder (@ellipsis-labs/rise)", () => {
  it("builds a real unsigned Phoenix PlaceMarketOrder wrapped in Flight builder proxy", async () => {
    const trader = Keypair.generate().publicKey.toBase58();
    const order = await buildUnsignedPhoenixFlightOrder({
      traderPubkey: trader,
      symbol: "SOL",
      side: "long",
      baseSize: 10,
      markPrice: 68.0,
      marketPubkey: "9JJrvzpzTp5BrnuiGdUNkYZ8veRPgruR61RLmPhcPC8i",
      splinePubkey: "31jNHKvekkbzaJ4Ew5ZdJ2o4bBHTHhVvcqcFZmbcRBLs",
      tickSize: 10,
      baseLotsDecimals: 3,
      wrapWithFlight: true,
      builderFeeBps: 2,
    });

    expect(order.status).toBe("unsigned_preview");
    expect(order.flightWrapped).toBe(true);
    expect(order.outerProgramId).toBe(PHOENIX_MAINNET_KEYS.flightProgramAddress);
    expect(order.phoenixProgramId).toBe(PHOENIX_MAINNET_KEYS.phoenixProgramAddress);
    expect(order.orderPacket.side).toBe("Bid");
    expect(order.orderPacket.numBaseLots).toBe("10000");
    expect(order.accountsCount).toBeGreaterThan(8);
    expect(order.instructionByteLength).toBeGreaterThan(20);
    expect(order.unsignedTxBase64.length).toBeGreaterThan(100);
  });
});
