"use client";

import "@/lib/polyfills";

import type { PmAmmClient } from "@pm-amm/sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  type FaucetFundResult,
  PREDICT_DEVNET,
  type WalletBalances,
  createDevnetPmAmmClient,
  ensureDevnetFunded,
  fundDevnetWallet,
  getDevnetBalances,
  solscanAccountUrl,
  solscanTxUrl,
} from "@strike/chain/browser";
import bs58 from "bs58";
import { useCallback, useEffect, useMemo, useState } from "react";

const STORAGE_KEY = "strike-devnet-burner-v1";

export type BurnerStatus = "loading" | "funding" | "ready" | "error";

export interface DevnetTxReceipt {
  id: string;
  action: "faucet" | "swap" | "create_market" | "resolve" | "claim" | "arb";
  label: string;
  signature: string;
  solscanUrl: string;
  timestampMs: number;
}

function loadOrCreateLocalBurner(): Keypair {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      return Keypair.fromSecretKey(bs58.decode(saved));
    } catch {
      // replace corrupted entry
    }
  }
  const kp = Keypair.generate();
  window.localStorage.setItem(STORAGE_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export function useBurnerWallet() {
  const rpc = PREDICT_DEVNET.rpc;
  const connection = useMemo(() => new Connection(rpc, "confirmed"), [rpc]);
  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [status, setStatus] = useState<BurnerStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [lastFund, setLastFund] = useState<FaucetFundResult | null>(null);
  const [receipts, setReceipts] = useState<DevnetTxReceipt[]>([]);

  useEffect(() => {
    setKeypair(loadOrCreateLocalBurner());
  }, []);

  const publicKey: PublicKey | null = useMemo(() => keypair?.publicKey ?? null, [keypair]);

  const client: PmAmmClient | null = useMemo(
    () => (keypair ? createDevnetPmAmmClient(connection, keypair) : null),
    [connection, keypair],
  );

  const pushReceipt = useCallback((receipt: Omit<DevnetTxReceipt, "id" | "solscanUrl" | "timestampMs">) => {
    setReceipts((prev) => [
      {
        ...receipt,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        solscanUrl: solscanTxUrl(receipt.signature, "devnet"),
        timestampMs: Date.now(),
      },
      ...prev.slice(0, 29),
    ]);
  }, []);

  // Auto-fund on first load (1,000 mUSDC + 0.02 devnet SOL) when balances are low
  useEffect(() => {
    if (!keypair) return;
    let cancelled = false;
    setStatus("funding");
    setError(null);

    ensureDevnetFunded(connection, keypair.publicKey, "player")
      .then(({ balances: bal, fund }) => {
        if (cancelled) return;
        setBalances(bal);
        setLastFund(fund);
        if (fund?.funded) {
          pushReceipt({
            action: "faucet",
            label: `Auto-funded +${fund.usdc} mUSDC & +${fund.sol} SOL`,
            signature: fund.signature,
          });
        }
        const empty = bal.sol === 0 || bal.usdc === 0;
        if (fund && !fund.funded && empty) {
          setError(fund.reason);
          setStatus("error");
        } else {
          setStatus("ready");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [connection, keypair, pushReceipt]);

  const refresh = useCallback(async () => {
    if (!keypair) return;
    const bal = await getDevnetBalances(connection, keypair.publicKey);
    setBalances(bal);
  }, [connection, keypair]);

  const requestFaucet = useCallback(async () => {
    if (!keypair) return;
    setStatus("funding");
    setError(null);
    const res = await fundDevnetWallet(connection, keypair.publicKey, "player");
    setLastFund(res);
    const bal = await getDevnetBalances(connection, keypair.publicKey);
    setBalances(bal);
    if (res.funded) {
      pushReceipt({
        action: "faucet",
        label: `Faucet +${res.usdc} mUSDC & +${res.sol} SOL`,
        signature: res.signature,
      });
      setStatus("ready");
    } else {
      setError(res.reason);
      setStatus(bal.sol > 0 && bal.usdc > 0 ? "ready" : "error");
    }
  }, [connection, keypair, pushReceipt]);

  const resetWallet = useCallback(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    setKeypair(loadOrCreateLocalBurner());
  }, []);

  const exportSecret = useCallback(() => {
    return window.localStorage.getItem(STORAGE_KEY);
  }, []);

  return {
    keypair,
    publicKey,
    address: publicKey?.toBase58() ?? null,
    solscanAddressUrl: publicKey ? solscanAccountUrl(publicKey.toBase58(), "devnet") : null,
    client,
    connection,
    balances,
    status,
    error,
    lastFund,
    receipts,
    pushReceipt,
    refresh,
    requestFaucet,
    resetWallet,
    exportSecret,
  };
}

export type BurnerWalletHandle = ReturnType<typeof useBurnerWallet>;
