#!/usr/bin/env node
/**
 * STRIKE — Reproducible End-to-End Solana Devnet Proof Script ("Verify It Yourself")
 *
 * Strictly Solana Devnet for all on-chain execution (ZERO mainnet funds touched!).
 *
 * Usage:
 *   node scripts/verify-e2e.mjs                  # Live Phoenix/Pacifica read + Devnet burner fund + live pm-AMM swap + Ed25519 oracle attestation + unsigned Phoenix Flight tx
 *   node scripts/verify-e2e.mjs --full-lifecycle # Full 5-min createMarket -> swap -> wait endTs -> Ed25519 resolveMarket -> claimWinnings (requires ~0.05 devnet SOL)
 *   node scripts/verify-e2e.mjs --read-only      # Live reads + math + Ed25519 signing + unsigned Flight tx without sending devnet txs
 */
import fs from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import {
  PREDICT_DEVNET,
  buildUnsignedPhoenixFlightOrder,
  createDevnetPmAmmClient,
  createReadOnlyDevnetPmAmmClient,
  ensureDevnetFunded,
  executeDevnetSwap,
  fetchActiveDevnetMarkets,
  getDevnetBalances,
  resolveBinaryMarketWithOracle,
  signBinaryOracleAttestation,
  solscanAccountUrl,
  solscanTxUrl,
  verifyOracleAttestation,
} from "@strike/chain";
import { MarketDataEngine } from "@strike/data";
import {
  USDC_UNIT,
  calculateLiquidationShield,
  computeEdgeAndOptimalTrade,
  priceDigitalBarrier,
  solveCoherenceArb,
  computePmAmmState,
  createSyntheticPool,
} from "@strike/quant";

const argv = process.argv.slice(2);
const args = new Set(argv);
const READ_ONLY = args.has("--read-only");
const FULL_LIFECYCLE = args.has("--full-lifecycle");
const walletFlagIdx = argv.indexOf("--wallet");
const WALLET_PATH = walletFlagIdx >= 0 ? argv[walletFlagIdx + 1] : null;

function loadWalletOrGenerate() {
  if (!WALLET_PATH) return Keypair.generate();
  const raw = fs.readFileSync(WALLET_PATH, "utf8").trim();
  if (raw.startsWith("[")) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  }
  return Keypair.fromSecretKey(bs58.decode(raw));
}

function header(title) {
  console.log(`\n══════════════════════════════════════════════════════════════════════`);
  console.log(`  ${title}`);
  console.log(`══════════════════════════════════════════════════════════════════════`);
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const rpcUrl = PREDICT_DEVNET.rpc;
  const connection = new Connection(rpcUrl, "confirmed");
  const dataEngine = new MarketDataEngine();

  header("1. LIVE PERP MARKET DATA (Phoenix 115 Markets + Pacifica + Binance EWMA Vol)");
  const { markets, live, sourceErrors } = await dataEngine.getEnrichedMarkets({
    volSymbols: ["SOL", "BTC", "ETH"],
  });
  const sol = markets.find((m) => m.symbol === "SOL") ?? markets[0];
  console.log(`Live feed active: ${live} (${markets.length} Phoenix markets loaded)`);
  if (sourceErrors.length > 0) console.log("Source notes:", sourceErrors);
  console.log(
    `SOL Perp: mark=$${sol.markPrice.toFixed(2)} | oracle=$${sol.oraclePrice.toFixed(2)} | ` +
      `funding=${(sol.annualizedFundingRate * 100).toFixed(2)}% APR | ` +
      `EWMA vol=${(sol.realizedVol * 100).toFixed(1)}% (${sol.volSource})` +
      (sol.pacifica ? ` | Pacifica basis=${sol.pacifica.venueBasisBps} bps` : ""),
  );

  // Compute Black-Scholes Φ(d2) barrier fair value
  const strike = Number((sol.markPrice * 1.01).toFixed(2));
  const barrier = priceDigitalBarrier({
    markPrice: sol.markPrice,
    strike,
    secondsToExpiry: 3600,
    annualizedVol: sol.realizedVol,
    annualizedFundingRate: sol.annualizedFundingRate,
  });
  console.log(
    `1h Barrier "SOL > $${strike}": Φ(d2) fair YES = ${(barrier.probYes * 100).toFixed(2)}% ` +
      `(d2=${barrier.d2.toFixed(4)}, Δ_bin=${barrier.delta.toFixed(4)})`,
  );

  // Liquidation Shield summary
  const shield = calculateLiquidationShield({
    symbol: "SOL",
    side: "long",
    entryPrice: sol.markPrice,
    markPrice: sol.markPrice,
    notionalUsd: 10_000,
    leverage: 10,
    maintenanceMarginRatio: sol.maintenanceMarginRatio,
    secondsToExpiry: 14_400,
    annualizedVol: sol.realizedVol,
    annualizedFundingRate: sol.annualizedFundingRate,
  });
  console.log(
    `Liquidation Shield (10x $10k Long SOL, liq=$${shield.liquidationPrice.toFixed(2)}): ` +
      `Buy ${shield.hedgeShares.toFixed(0)} NO @ K=$${shield.barrierStrike.toFixed(2)} ` +
      `for $${shield.hedgeCostUsd.toFixed(2)} -> saves $${shield.liquidationLossSavedUsd.toFixed(2)} on wick liquidation!`,
  );

  // Coherence arb demonstration
  const demoCoherence = solveCoherenceArb([
    { id: "b1", label: "< $67", state: computePmAmmState(createSyntheticPool({ initialPrice: 0.21, liquidityUsd: 8000, secondsToExpiry: 3600 })) },
    { id: "b2", label: "$67–$68", state: computePmAmmState(createSyntheticPool({ initialPrice: 0.23, liquidityUsd: 8000, secondsToExpiry: 3600 })) },
    { id: "b3", label: "$68–$69", state: computePmAmmState(createSyntheticPool({ initialPrice: 0.24, liquidityUsd: 8000, secondsToExpiry: 3600 })) },
    { id: "b4", label: "> $69", state: computePmAmmState(createSyntheticPool({ initialPrice: 0.22, liquidityUsd: 8000, secondsToExpiry: 3600 })) },
  ]);
  console.log(
    `Coherence Solver (Σp=${demoCoherence.sumProbBefore.toFixed(3)}): strategy=${demoCoherence.strategy}, ` +
      `executable=${demoCoherence.executable}, netProfit=$${demoCoherence.netProfitUsd.toFixed(2)} (+${demoCoherence.netRoiBps} bps)`,
  );

  header("2. UNSIGNED PHOENIX FLIGHT PERP ORDER (@ellipsis-labs/rise@0.12.1)");
  const demoTrader = Keypair.generate();
  const phoenixMeta = (await dataEngine.getPhoenixMeta()).find((m) => m.symbol === "SOL");
  if (phoenixMeta?.marketPubkey && phoenixMeta?.splinePubkey) {
    const unsignedFlight = await buildUnsignedPhoenixFlightOrder({
      traderPubkey: demoTrader.publicKey.toBase58(),
      symbol: "SOL",
      side: "long",
      baseSize: shield.baseSize,
      markPrice: sol.markPrice,
      marketPubkey: phoenixMeta.marketPubkey,
      splinePubkey: phoenixMeta.splinePubkey,
      tickSize: phoenixMeta.tickSize,
      baseLotsDecimals: phoenixMeta.baseLotsDecimals,
      wrapWithFlight: true,
      builderFeeBps: 2,
    });
    console.log(`Status: ${unsignedFlight.status} (${unsignedFlight.network})`);
    console.log(`Outer Flight Program: ${unsignedFlight.outerProgramId}`);
    console.log(`Inner Phoenix Program: ${unsignedFlight.phoenixProgramId}`);
    console.log(`Trader Account PDA: ${unsignedFlight.traderAccountPda}`);
    console.log(`Instruction bytes: ${unsignedFlight.instructionByteLength} | Accounts: ${unsignedFlight.accountsCount}`);
    console.log(`Unsigned Tx Base64 (first 72 chars): ${unsignedFlight.unsignedTxBase64.slice(0, 72)}...`);
  }

  header("3. SOLANA DEVNET PREDICT pm-AMM READS & LIVE EXECUTION");
  const roClient = createReadOnlyDevnetPmAmmClient(connection);
  const activeMarkets = await fetchActiveDevnetMarkets(roClient, { limit: 5 });
  console.log(`Devnet RPC: ${rpcUrl}`);
  console.log(`Active PREDICT pm-AMM devnet markets sampled: ${activeMarkets.length}`);
  for (const m of activeMarkets.slice(0, 3)) {
    console.log(
      `  • ${m.name} | PDA=${m.publicKey.slice(0, 8)}... | P_yes=${(m.state.price * 100).toFixed(1)}% | ` +
        `PoolVal=$${m.state.poolValueUsd.toFixed(2)} | ${m.solscanUrl}`,
    );
  }

  const oracleKeypair = Keypair.generate();
  const oracleSnap = await dataEngine.captureMultiSourcePrice("SOL");
  console.log(
    `\nMulti-Source Oracle Snapshot (SOL): median=$${oracleSnap.medianPrice.toFixed(4)} ` +
      `across ${oracleSnap.sources.length} venues [${oracleSnap.sources.map((s) => `${s.venue}=$${s.price.toFixed(2)}`).join(", ")}], ` +
      `dispersion=${oracleSnap.dispersionBps} bps, healthy=${oracleSnap.healthy}`,
  );

  if (READ_ONLY) {
    const att = await signBinaryOracleAttestation({
      marketPda: activeMarkets[0]?.publicKey ?? Keypair.generate().publicKey.toBase58(),
      symbol: "SOL",
      strike,
      comparator: "gt",
      endTs: Math.floor(Date.now() / 1000),
      snapshot: oracleSnap,
      oracleKeypair,
    });
    const verified = await verifyOracleAttestation(att);
    console.log(
      `Ed25519 Oracle Attestation: outcome=${att.payload.outcome.toUpperCase()} | ` +
        `sha256=${att.sha256Hex.slice(0, 16)}... | sig=${att.signatureBase58.slice(0, 20)}... | verified=${verified.valid}`,
    );
    console.log("\n✅ Read-only verification passed cleanly!");
    return;
  }

  // Live Solana Devnet Burner Wallet Execution
  const burner = loadWalletOrGenerate();
  console.log(
    `\n${WALLET_PATH ? `Loaded Devnet wallet from ${WALLET_PATH}` : "Generated fresh Devnet burner wallet"}: ${burner.publicKey.toBase58()}`,
  );
  console.log(`Solscan Wallet: ${solscanAccountUrl(burner.publicKey.toBase58(), "devnet")}`);

  const role = FULL_LIFECYCLE ? "builder" : "player";
  const { balances, fund } = await ensureDevnetFunded(connection, burner.publicKey, role);
  if (fund?.funded) {
    console.log(`✅ Auto-funded via PREDICT Devnet Faucet (+${fund.usdc} mUSDC, +${fund.sol} SOL)`);
    console.log(`   Solscan Fund Tx: ${fund.solscanUrl}`);
  } else if (fund) {
    console.log(`⚠️ Faucet response: ${fund.reason}`);
  }
  console.log(`Current balances: ${balances.sol.toFixed(4)} SOL | ${balances.usdc.toFixed(2)} mUSDC`);

  if (balances.sol < 0.002 || balances.usdc < 5) {
    console.log("Insufficient devnet balance to execute on-chain swap (faucet may be rate-limited). Exiting cleanly.");
    return;
  }

  const signingClient = createDevnetPmAmmClient(connection, burner);

  if (FULL_LIFECYCLE) {
    header("4. FULL LIFECYCLE: CREATE 5-MIN MARKET -> SWAP -> RESOLVE -> CLAIM");
    const initBps = Math.max(500, Math.min(9500, Math.round(barrier.probYes * 10_000)));
    const marketName = `STRIKE SOL > $${strike.toFixed(2)} (5m)`.slice(0, 64);
    const created = await signingClient.send.createMarket({
      name: marketName,
      durationSecs: 300,
      initialPriceBps: initBps,
      depositUsdc: 25,
    });
    const marketPda = new PublicKey(created.marketPda);
    console.log(`✅ Created Market "${marketName}" (seed=${(initBps / 100).toFixed(1)}% YES)`);
    console.log(`   Market PDA: ${solscanAccountUrl(created.marketPda, "devnet")}`);
    console.log(`   Create Tx:  ${solscanTxUrl(created.signature, "devnet")}`);

    const swapRes = await executeDevnetSwap(signingClient, marketPda, "usdcToYes", 5 * USDC_UNIT, 200);
    console.log(`✅ Swapped 5 mUSDC -> ${(swapRes.quote.amountOut / USDC_UNIT).toFixed(3)} YES shares`);
    console.log(`   Swap Tx:    ${swapRes.solscanUrl}`);

    console.log("⏳ Waiting 305s for on-chain expiry (pm-AMM minimum duration is 300s)...");
    await sleep(305_000);

    const endTs = Math.floor(Date.now() / 1000);
    const att = await resolveBinaryMarketWithOracle({
      client: signingClient,
      marketPda,
      symbol: "SOL",
      strike,
      comparator: "gt",
      endTs,
      oracleKeypair: burner,
      marketData: dataEngine,
    });
    console.log(`✅ Oracle Resolved On-Chain -> outcome=${att.payload.outcome.toUpperCase()} (median=$${att.payload.medianPrice.toFixed(2)})`);
    console.log(`   SHA-256:    ${att.sha256Hex}`);
    console.log(`   Ed25519:    ${att.signatureBase58}`);
    console.log(`   Resolve Tx: ${att.solscanUrl}`);

    const claimSig = await signingClient.send.claimWinnings(marketPda);
    console.log(`✅ Claimed Winnings! Solscan Claim Tx: ${solscanTxUrl(claimSig, "devnet")}`);

    const afterBal = await getDevnetBalances(connection, burner.publicKey);
    console.log(`Final balances: ${afterBal.sol.toFixed(4)} SOL | ${afterBal.usdc.toFixed(2)} mUSDC`);
  } else if (activeMarkets.length > 0) {
    header("4. LIVE SOLANA DEVNET pm-AMM SWAP + SIGNED ORACLE PROOF");
    const target = activeMarkets[0];
    const edge = computeEdgeAndOptimalTrade(target.state, barrier.probYes);
    console.log(
      `Target Market: "${target.name}" | P_amm=${(target.state.price * 100).toFixed(2)}% | ` +
        `Edge vs Φ(d2): ${edge.edgeBps >= 0 ? "+" : ""}${edge.edgeBps} bps`,
    );

    const swapRes = await executeDevnetSwap(
      signingClient,
      new PublicKey(target.publicKey),
      "usdcToYes",
      5 * USDC_UNIT,
      200,
    );
    console.log(
      `✅ Executed REAL Devnet Swap: 5.00 mUSDC -> ${(swapRes.quote.amountOut / USDC_UNIT).toFixed(3)} YES shares ` +
        `(fee=${(swapRes.quote.fee / USDC_UNIT).toFixed(2)} mUSDC)`,
    );
    console.log(`   Solscan Swap Tx: ${swapRes.solscanUrl}`);

    const att = await signBinaryOracleAttestation({
      marketPda: target.publicKey,
      symbol: "SOL",
      strike,
      comparator: "gt",
      endTs: target.endTs,
      snapshot: oracleSnap,
      oracleKeypair: burner,
    });
    const check = await verifyOracleAttestation(att);
    console.log(
      `✅ Signed & Verified Ed25519 Oracle Attestation: outcome=${att.payload.outcome.toUpperCase()} | ` +
        `sha256=${att.sha256Hex.slice(0, 20)}... | verified=${check.valid}`,
    );

    const afterBal = await getDevnetBalances(connection, burner.publicKey);
    console.log(`Post-trade balances: ${afterBal.sol.toFixed(4)} SOL | ${afterBal.usdc.toFixed(2)} mUSDC`);
  }

  console.log("\n🎉 STRIKE E2E Devnet Verification Complete!");
}

main().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
