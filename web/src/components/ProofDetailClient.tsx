"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Anchor,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
} from "lucide-react";
import { Header } from "@/components/Header";
import { anchorProof, fetchHealth, fetchProofById, formatTimestamp } from "@/lib/api";
import type { HealthResponse, ProofReceipt } from "@/lib/types";

export function ProofDetailClient({ id }: { id: string }) {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [receipt, setReceipt] = useState<ProofReceipt | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [anchoring, setAnchoring] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchHealth(), fetchProofById(id)]).then(([hRes, rRes]) => {
      if (!active) return;
      if (hRes.status === "fulfilled") setHealth(hRes.value);
      if (rRes.status === "fulfilled") {
        const stored = rRes.value.receipt;
        setReceipt(stored);
        if (!stored.onchain.anchored) {
          // Wallet-submitted anchors are not recorded by the API until it re-checks the registry.
          // A calldata-mode anchor request makes the API reconcile with AgentOracleRegistry and never
          // sends a relay transaction, so the shared receipt page reflects the real on-chain state.
          anchorProof(stored.id, "calldata")
            .then((sync) => {
              if (!active) return;
              if (sync.mode === "already_anchored" && sync.receipt?.onchain?.anchored) {
                setReceipt(sync.receipt);
              }
            })
            .catch(() => {
              /* keep the stored status if the reconcile check fails */
            });
        }
      } else {
        setError(rRes.reason instanceof Error ? rRes.reason.message : "Proof receipt not found");
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [id]);

  async function handleAnchor() {
    if (!receipt) return;
    setAnchoring(true);
    setError(null);
    try {
      const res = await anchorProof(receipt.id, "relay");
      setReceipt(res.receipt);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Anchoring failed");
    } finally {
      setAnchoring(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#09090b]">
      <Header health={health} />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
        <Link
          href="/"
          className="mb-6 inline-flex items-center gap-1.5 font-mono text-xs text-zinc-400 transition hover:text-zinc-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Oracle
        </Link>

        {loading ? (
          <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 p-8 font-mono text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading cryptographic receipt…
          </div>
        ) : error && !receipt ? (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-6 text-sm text-red-300">
            {error}
          </div>
        ) : receipt ? (
          <div className="space-y-6 rounded-xl border border-zinc-800 bg-zinc-950 p-6 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-800 pb-6">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 font-mono text-xs font-medium text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Primus zkTLS Verified Receipt
                </div>
                <h1 className="mt-3 text-2xl font-semibold text-zinc-50">{receipt.feedName}</h1>
                <p className="mt-1 font-mono text-xs text-zinc-500">Receipt ID: {receipt.id}</p>
              </div>
              <div className="text-right">
                <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Verified Value
                </div>
                <div className="mt-1 font-mono text-3xl font-bold text-emerald-400">
                  {receipt.extractedValue}
                </div>
              </div>
            </div>

            <dl className="grid gap-4 font-mono text-xs sm:grid-cols-2">
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5 sm:col-span-2">
                <dt className="text-[10px] uppercase text-zinc-500">Proof Hash</dt>
                <dd className="mt-1 break-all text-zinc-200">{receipt.proofHash}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5 sm:col-span-2">
                <dt className="text-[10px] uppercase text-zinc-500">Source URL</dt>
                <dd className="mt-1 break-all text-zinc-300">{receipt.sourceUrl}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
                <dt className="text-[10px] uppercase text-zinc-500">Feed ID</dt>
                <dd className="mt-1 text-zinc-200">{receipt.feedId}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
                <dt className="text-[10px] uppercase text-zinc-500">Extracted Key</dt>
                <dd className="mt-1 text-emerald-300">{receipt.extractedKey}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
                <dt className="text-[10px] uppercase text-zinc-500">JSONPath</dt>
                <dd className="mt-1 text-emerald-300">{receipt.jsonPath}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
                <dt className="text-[10px] uppercase text-zinc-500">Attested At</dt>
                <dd className="mt-1 text-zinc-200">{formatTimestamp(receipt.attestedAt)}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
                <dt className="text-[10px] uppercase text-zinc-500">Primus Attestor</dt>
                <dd className="mt-1 break-all text-zinc-200">{receipt.attestorAddress}</dd>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5">
                <dt className="text-[10px] uppercase text-zinc-500">Recipient</dt>
                <dd className="mt-1 break-all text-zinc-200">{receipt.recipient}</dd>
              </div>
            </dl>

            {/* On-chain block */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
              <div>
                <div className="text-xs font-semibold text-zinc-200">BSC Testnet Registry Status</div>
                <div className="mt-0.5 font-mono text-xs text-zinc-400">
                  {receipt.onchain.anchored
                    ? `Anchored in block #${receipt.onchain.blockNumber ?? "confirmed"}`
                    : "Not yet anchored on AgentOracleRegistry"}
                </div>
              </div>
              {receipt.onchain.anchored ? (
                <a
                  href={
                    receipt.onchain.explorerUrl ||
                    `https://testnet.bscscan.com/tx/${receipt.onchain.txHash}`
                  }
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 font-mono text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
                >
                  <Anchor className="h-3.5 w-3.5" />
                  View on BscScan
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : health?.relayerEnabled ? (
                <button
                  type="button"
                  onClick={handleAnchor}
                  disabled={anchoring}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-60"
                >
                  {anchoring ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Anchor className="h-3.5 w-3.5" />}
                  Anchor On-Chain
                </button>
              ) : null}
            </div>

            {error && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                {error}
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="font-mono text-xs text-zinc-400">Raw Primus Attestation</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(JSON.stringify(receipt.attestation, null, 2));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 font-mono text-xs text-zinc-400 hover:text-zinc-200"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy JSON"}
                </button>
              </div>
              <pre className="max-h-80 overflow-auto rounded-lg border border-zinc-800 bg-black/80 p-4 font-mono text-[11px] leading-relaxed text-zinc-300">
                {JSON.stringify(receipt.attestation, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
