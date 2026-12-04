# STRIKE — Perp-Implied Binary Barrier Markets, Liquidation Shield & Oracle-Resolved pm-AMM on Solana

> **One-sentence wedge:** STRIKE turns any live Solana perpetual (115 Phoenix markets across crypto, US equities, commodities & pre-IPO) into an oracle-resolved binary barrier market on PREDICT's pm-AMM — priced continuously against $\Phi(d_2)$ perp-implied probabilities, with one-tap wick-liquidation hedging and fail-closed coherence arbitrage.

- **Hackathon:** Solana Foundation — Perps & Prediction Markets (`hackathons.solana.com/hackathons/perps-and-prediction-markets`)
- **Live Demo (1-Tap Auto-Funded Devnet Burner):** [https://strike-solana.vercel.app](https://strike-solana.vercel.app)
- **GitHub Repository:** [https://github.com/xharshvardhan/strike-solana](https://github.com/xharshvardhan/strike-solana)
- **Solana Devnet Program (PREDICT pm-AMM):** [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet)
- **Verified Devnet Solscan Proof (Auto-Funded Burner Faucet):** [`3vqX5LTS5z...7pabNn`](https://solscan.io/tx/3vqX5LTS5znikFeZs9EMdwzsMupwhy2PCEXLojry4ATNjGpd9sydd9S2LzGVT7sfo1xFhuWr3m9QfwZPh37pabNn?cluster=devnet) · Live sampled SOL pool: [`7AdFzEqPCu...re8vd`](https://solscan.io/account/7AdFzEqPCuGn8BzqEX4aCwLzbsoY11wgte9y7Tjre8vd?cluster=devnet)

---

## Core Mathematical Thesis — Gaussian Duality

Paradigm's **pm-AMM** prices binary YES tokens via the standard normal CDF with time-decaying effective liquidity $L_{\text{eff}}(t) = L_0\sqrt{T - t}$:

$$P_{\text{amm}} = \Phi\!\left(\frac{y - x}{L_0\sqrt{T - t}}\right)$$

Meanwhile, a Black-Scholes binary price-barrier contract paying $\$1$ iff $S_T > K$, driven by a live Solana perpetual's mark price $F_t$, funding-implied carry drift $\mu_{\text{carry}}$, and EWMA realized volatility $\sigma$, has risk-neutral fair value:

$$P_{\text{fair}}(S_T > K) = \Phi(d_2), \qquad d_2 = \frac{\ln(F_t / K) + \left(\mu_{\text{carry}} - \frac{1}{2}\sigma^2\right)\tau}{\sigma\sqrt{\tau}}$$

Because both curves live in Gaussian $\Phi(\cdot)$ space, comparing $d_2$ directly against $z_{\text{amm}} = (y - x) / L_{\text{eff}}$ delivers:

1. **Exact Mispricing Edge & Fee-Aware Optimal Sizing:** Accounts for pm-AMM's 2% USDC fee (`200 bps`) and accrual decay $L_{\text{eff}}(t)$ to identify strictly `+EV` trades and zero-slippage quotes.
2. **Perp Liquidation Shield:** Pairs a leveraged Phoenix perpetual with an out-of-the-money pm-AMM binary tail hedge (`K` cushioned inside liquidation), creating a hard drawdown floor that neutralizes stop-loss wick-outs. Includes real unsigned **Phoenix Flight** (`@ellipsis-labs/rise@0.12.1`) transaction previews.
3. **Closed-Form pm-AMM LP Delta / Gamma / LVR Hedging:** Uses Paradigm's exact identities $\frac{\partial V}{\partial P} = x - y$ and $\frac{\partial^2 V}{\partial P^2} = -L_{\text{eff}}/\phi(z)$ chained with binary $\Delta_{\text{bin}}$ to size delta-neutral Phoenix perp hedges.
4. **Fail-Closed Multi-Outcome Coherence Arbitrage:** Detects $\sum p_i \neq 1$ Dutch-book opportunities across mutually exclusive range-bucket pools, solves the optimal bundle via golden-section search, and explicitly **refuses execution** inside the 2% fee deadband.
5. **Deterministic Multi-Source Ed25519 Oracle Settlement:** Aggregates live **Phoenix Oracle + Phoenix Mark + Pacifica Oracle + Binance Spot** medians, enforces cross-venue dispersion circuit breakers, signs canonical SHA-256 attestations with Ed25519, and verifies signatures client-side before executing `resolveMarket` / `resolveGroup`.

---

## Architecture

```text
strike-solana/
├── packages/
│   ├── quant/       # Pure TS math (zero deps): Normal PDF/CDF/invCDF, Black-Scholes Φ(d2),
│   │                # accrual-aware pm-AMM 6-dir quoting, LP Delta/Gamma/LVR, Liquidation Shield, Coherence Arb
│   ├── data/        # Live zero-auth market data: Phoenix (115 perps), Pacifica (81 perps),
│   │                # Binance 1m EWMA realized vol, TTL cache + stale-on-error fallback
│   └── chain/       # PREDICT pm-AMM (@pm-amm/sdk@0.2.0) on Solana Devnet, atomic multi-leg swap ix builder,
│                    # unsigned Phoenix Flight tx builder (@ellipsis-labs/rise@0.12.1), Ed25519 Oracle Resolver
├── apps/
│   └── web/         # Next.js 15 App Router + Tailwind + Recharts terminal + 1-Tap Devnet Burner Wallet
└── scripts/
    └── verify-e2e.mjs  # Reproducible "Verify It Yourself" Devnet + Solscan proof script
```

---

## Quickstart & Testing

```bash
npm install
npm run build            # Compiles @strike/quant, @strike/data, @strike/chain + Next.js production bundle
npm run typecheck        # tsc --noEmit across all 4 workspaces
npm test                 # Unit test suite (23 unit tests across quant, data, chain)
npm run test:live        # Full unit + live Phoenix/Pacifica/Binance integration tests (24/24)
npm run dev              # Local terminal at http://localhost:3000
```

## Verify It Yourself (Solana Devnet Solscan Proof)

> **Network Safety:** All on-chain execution runs strictly on **Solana Devnet** using auto-funded burner wallets (`1,000 mUSDC + SOL` via PREDICT's devnet faucet). Phoenix Mainnet orders are strictly **unsigned previews** wrapped via `@ellipsis-labs/rise` Flight proxy (`F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W`) — zero mainnet funds are ever signed or spent.

```bash
# 1. Read-only live check (Phoenix 115 markets + Pacifica + Devnet pm-AMM reads + Ed25519 attestation + unsigned Flight tx):
node scripts/verify-e2e.mjs --read-only

# 2. Live Solana Devnet burner run (auto-funds via faucet, executes pm-AMM swap & outputs Solscan Devnet links):
node scripts/verify-e2e.mjs

# 3. Full 5-minute lifecycle (createMarket seeded at Φ(d2) -> swap -> wait 300s -> Ed25519 resolveMarket -> claimWinnings):
node scripts/verify-e2e.mjs --wallet /path/to/devnet-keypair.json --full-lifecycle
```

## Open-Source & SDK Disclosures

- [`@pm-amm/sdk@0.2.0`](https://www.npmjs.com/package/@pm-amm/sdk) — PREDICT pm-AMM Solana program SDK
- [`@ellipsis-labs/rise@0.12.1`](https://www.npmjs.com/package/@ellipsis-labs/rise) — Phoenix Perpetuals & Flight builder code SDK
- Live zero-auth public APIs: `perp-api.phoenix.trade`, `api.pacifica.fi`, `api.binance.com`
