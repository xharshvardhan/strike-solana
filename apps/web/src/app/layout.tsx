import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "STRIKE · Perp-Implied Binary Barrier Markets & Liquidation Shield on Solana",
  description:
    "Live Phoenix Perpetuals + Paradigm pm-AMM Gaussian barrier pricing, Liquidation Shield hedging, Coherence Arbitrage & Ed25519 Oracle Settlement on Solana Devnet.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-ink-950 text-slate-100 antialiased selection:bg-signal-mint/30 selection:text-signal-mint">
        {children}
      </body>
    </html>
  );
}
