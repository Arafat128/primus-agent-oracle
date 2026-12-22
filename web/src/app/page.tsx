"use client";

import { useEffect, useState } from "react";
import { Header } from "@/components/Header";
import { Playground } from "@/components/Playground";
import { Verifier } from "@/components/Verifier";
import { ProofFeed } from "@/components/ProofFeed";
import { McpSection } from "@/components/McpSection";
import { fetchHealth, fetchPresets, fetchProofs } from "@/lib/api";
import type { HealthResponse, OraclePreset, ProofReceipt } from "@/lib/types";

const FALLBACK_PRESETS: OraclePreset[] = [
  {
    id: "okx-btc-spot",
    name: "OKX BTC-USDT Spot Price",
    category: "market",
    description: "Live BTC-USDT last traded spot price directly from OKX public market ticker API.",
    urlTemplate: "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
    jsonPath: "$.data[0].last",
    keyName: "btc_usdt_last",
  },
  {
    id: "okx-eth-spot",
    name: "OKX ETH-USDT Spot Price",
    category: "market",
    description: "Live ETH-USDT last traded spot price directly from OKX public market ticker API.",
    urlTemplate: "https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT",
    jsonPath: "$.data[0].last",
    keyName: "eth_usdt_last",
  },
  {
    id: "okx-sol-spot",
    name: "OKX SOL-USDT Spot Price",
    category: "market",
    description: "Live SOL-USDT last traded spot price directly from OKX public market ticker API.",
    urlTemplate: "https://www.okx.com/api/v5/market/ticker?instId=SOL-USDT",
    jsonPath: "$.data[0].last",
    keyName: "sol_usdt_last",
  },
  {
    id: "github-repo-stars",
    name: "GitHub Repository Stars",
    category: "developer",
    description: "Cryptographically verified stargazers count for any public GitHub repository.",
    urlTemplate: "https://api.github.com/repos/{owner}/{repo}",
    jsonPath: "$.stargazers_count",
    keyName: "stargazers_count",
  },
  {
    id: "custom-https-json",
    name: "Custom Public HTTPS JSON",
    category: "custom",
    description: "Attest any public HTTPS JSON endpoint with a custom JSONPath expression.",
    urlTemplate: "",
    jsonPath: "",
    keyName: "value",
  },
];

export default function HomePage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [presets, setPresets] = useState<OraclePreset[]>(FALLBACK_PRESETS);
  const [proofs, setProofs] = useState<ProofReceipt[]>([]);

  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchHealth(), fetchPresets(), fetchProofs(20)]).then(
      ([hRes, pRes, fRes]) => {
        if (!active) return;
        if (hRes.status === "fulfilled") setHealth(hRes.value);
        if (pRes.status === "fulfilled" && pRes.value.presets.length > 0) {
          setPresets(pRes.value.presets);
        }
        if (fRes.status === "fulfilled") setProofs(fRes.value.proofs);
      }
    );
    return () => {
      active = false;
    };
  }, []);

  function handleNewReceipt(receipt: ProofReceipt) {
    setProofs((prev) => {
      const filtered = prev.filter((p) => p.id !== receipt.id);
      return [receipt, ...filtered];
    });
  }

  return (
    <div className="min-h-screen bg-[#09090b]">
      <Header health={health} />
      <main>
        <Playground presets={presets} health={health} onNewReceipt={handleNewReceipt} />
        <Verifier latestProof={proofs[0] ?? null} />
        <ProofFeed proofs={proofs} />
        <McpSection />
      </main>
      <footer className="border-t border-zinc-800/80 py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 font-mono text-xs text-zinc-500 sm:px-6">
          <span>Primus Agent Oracle — MIT License</span>
          <span>Powered by Primus zkTLS &amp; BSC Testnet</span>
        </div>
      </footer>
    </div>
  );
}
