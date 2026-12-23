"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Anchor,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  Sparkles,
  Wallet,
} from "lucide-react";
import type { HealthResponse, OraclePreset, ProofReceipt } from "@/lib/types";
import { anchorProof, createAttestation, formatTimestamp, truncateHex } from "@/lib/api";

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
    };
  }
}

const STEPS = [
  { id: 1, label: "TLS Handshake" },
  { id: 2, label: "zkTLS Attestation" },
  { id: 3, label: "Signature Verified" },
];

export function Playground({
  presets,
  health,
  onNewReceipt,
}: {
  presets: OraclePreset[];
  health: HealthResponse | null;
  onNewReceipt: (receipt: ProofReceipt) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>("okx-btc-spot");
  const [owner, setOwner] = useState("primus-labs");
  const [repo, setRepo] = useState("zktls-core-sdk");
  const [customUrl, setCustomUrl] = useState("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT");
  const [customJsonPath, setCustomJsonPath] = useState("$.price");
  const [userAddress, setUserAddress] = useState("");

  const [loading, setLoading] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ProofReceipt | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [anchoring, setAnchoring] = useState<"relay" | "wallet" | null>(null);
  const [anchorError, setAnchorError] = useState<string | null>(null);

  const activePreset = presets.find((p) => p.id === selectedId) ?? presets[0];

  async function handleAttest(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setAnchorError(null);
    setLoading(true);
    setStepIdx(1);

    const t1 = setTimeout(() => setStepIdx(2), 1600);
    try {
      const payload: Parameters<typeof createAttestation>[0] = {
        presetId: selectedId,
      };
      if (selectedId === "github-repo-stars") {
        payload.owner = owner.trim();
        payload.repo = repo.trim();
      } else if (selectedId === "custom-https-json") {
        payload.url = customUrl.trim();
        payload.jsonPath = customJsonPath.trim();
      }
      if (userAddress.trim()) {
        payload.userAddress = userAddress.trim();
      }

      const res = await createAttestation(payload);
      clearTimeout(t1);
      setStepIdx(3);
      setReceipt(res.receipt);
      onNewReceipt(res.receipt);
    } catch (err: unknown) {
      clearTimeout(t1);
      setStepIdx(0);
      setError(err instanceof Error ? err.message : "Attestation failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleRelayAnchor() {
    if (!receipt) return;
    setAnchorError(null);
    setAnchoring("relay");
    try {
      const res = await anchorProof(receipt.id, "relay");
      setReceipt(res.receipt);
      onNewReceipt(res.receipt);
    } catch (err: unknown) {
      setAnchorError(err instanceof Error ? err.message : "Relay anchor failed");
    } finally {
      setAnchoring(null);
    }
  }

  async function handleWalletAnchor() {
    if (!receipt) return;
    setAnchorError(null);
    if (typeof window === "undefined" || !window.ethereum) {
      setAnchorError("No EIP-1193 browser wallet detected. Install MetaMask or use Testnet Relay.");
      return;
    }
    setAnchoring("wallet");
    try {
      const res = await anchorProof(receipt.id, "calldata");
      if (res.mode === "already_anchored") {
        setReceipt(res.receipt);
        onNewReceipt(res.receipt);
        return;
      }
      if (!res.transaction) {
        throw new Error("Server did not return transaction calldata");
      }

      const accounts = (await window.ethereum.request({
        method: "eth_requestAccounts",
      })) as string[];
      if (!accounts || accounts.length === 0) {
        throw new Error("No wallet account authorized");
      }

      const chainHex = "0x" + res.transaction.chainId.toString(16);
      try {
        await window.ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: chainHex }],
        });
      } catch {
        // Switch can fail if the chain is missing or the prompt was rejected; verify below.
      }

      // Never broadcast the anchor transaction unless the wallet is on the expected chain.
      const activeChain = (await window.ethereum.request({ method: "eth_chainId" })) as string;
      if (typeof activeChain !== "string" || parseInt(activeChain, 16) !== res.transaction.chainId) {
        throw new Error(
          `Wallet is not on the required network (chain ${res.transaction.chainId}, BSC Testnet). Switch network and try again.`
        );
      }

      const txHash = (await window.ethereum.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: accounts[0],
            to: res.transaction.to,
            data: res.transaction.data,
          },
        ],
      })) as string;

      // eth_sendTransaction only means "broadcast"; wait for the receipt and require success.
      let txReceipt: { status?: string; blockNumber?: string } | null = null;
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        txReceipt = (await window.ethereum.request({
          method: "eth_getTransactionReceipt",
          params: [txHash],
        })) as { status?: string; blockNumber?: string } | null;
        if (txReceipt) break;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!txReceipt) {
        throw new Error(
          `Anchor transaction ${txHash} was submitted but not confirmed yet. Check it on BscScan before retrying.`
        );
      }
      if (txReceipt.status !== "0x1") {
        throw new Error(`Anchor transaction ${txHash} reverted on-chain. The proof was not anchored.`);
      }
      const blockNumber = txReceipt.blockNumber ? parseInt(txReceipt.blockNumber, 16) : undefined;

      const updated: ProofReceipt = {
        ...receipt,
        onchain: {
          anchored: true,
          txHash,
          submitter: accounts[0],
          anchoredAt: Math.floor(Date.now() / 1000),
          explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`,
          ...(blockNumber !== undefined && Number.isFinite(blockNumber) ? { blockNumber } : {}),
        },
      };
      setReceipt(updated);
      onNewReceipt(updated);
    } catch (err: unknown) {
      setAnchorError(err instanceof Error ? err.message : "Wallet submission failed");
    } finally {
      setAnchoring(null);
    }
  }

  function copyText(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  return (
    <section id="playground" className="border-b border-zinc-800/80 py-12 sm:py-16">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        {/* Hero */}
        <div className="mb-10 max-w-3xl">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            <Lock className="h-3.5 w-3.5" />
            Cryptographic Web2 Data for Autonomous Agents
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-50 sm:text-5xl">
            Proof-Carrying AI Agent Oracle
          </h1>
          <p className="mt-4 text-base leading-relaxed text-zinc-400 sm:text-lg">
            Turn any public HTTPS JSON endpoint into a Primus zkTLS attestation. Verify signatures
            off-chain, anchor immutable records on BSC Testnet, and wire the exact same oracle
            directly into Cursor or Claude over MCP.
          </p>
        </div>

        {/* Main 2-column grid */}
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left: Request Builder */}
          <form
            onSubmit={handleAttest}
            className="flex min-w-0 flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-950/80 p-5 sm:p-6 lg:col-span-5"
          >
            <div className="space-y-5">
              <div>
                <label className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                  1. Select Oracle Feed
                </label>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {presets.map((preset) => {
                    const active = preset.id === selectedId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(preset.id);
                          setError(null);
                        }}
                        className={`rounded-lg border px-3 py-2.5 text-left transition ${
                          active
                            ? "border-emerald-500/60 bg-emerald-500/10 text-zinc-50"
                            : "border-zinc-800 bg-zinc-900/50 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium">{preset.name}</span>
                          <span className="font-mono text-[10px] uppercase text-zinc-500">
                            {preset.category}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {activePreset && (
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3.5 text-xs text-zinc-400">
                  <p>{activePreset.description}</p>
                  {activePreset.urlTemplate && activePreset.id !== "custom-https-json" && (
                    <div className="mt-2.5 min-w-0 space-y-1 font-mono text-[11px] text-zinc-300">
                      <div className="truncate">
                        <span className="text-zinc-500">GET </span>
                        {activePreset.urlTemplate}
                      </div>
                      <div>
                        <span className="text-zinc-500">PATH </span>
                        <span className="text-emerald-400">{activePreset.jsonPath}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {selectedId === "github-repo-stars" && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">GitHub Owner</label>
                    <input
                      value={owner}
                      onChange={(e) => setOwner(e.target.value)}
                      required
                      placeholder="primus-labs"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Repository</label>
                    <input
                      value={repo}
                      onChange={(e) => setRepo(e.target.value)}
                      required
                      placeholder="zktls-core-sdk"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
                    />
                  </div>
                </div>
              )}

              {selectedId === "custom-https-json" && (
                <div className="space-y-3">
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Public HTTPS JSON URL</label>
                    <input
                      value={customUrl}
                      onChange={(e) => setCustomUrl(e.target.value)}
                      required
                      placeholder="https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">JSONPath</label>
                    <input
                      value={customJsonPath}
                      onChange={(e) => setCustomJsonPath(e.target.value)}
                      required
                      placeholder="$.price"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Recipient Wallet Address <span className="text-zinc-600">(optional)</span>
                </label>
                <input
                  value={userAddress}
                  onChange={(e) => setUserAddress(e.target.value)}
                  placeholder="0x0000000000000000000000000000000000000000"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
                />
              </div>

              {error && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                  {error}
                </div>
              )}
            </div>

            <div className="mt-6 space-y-4">
              {/* Step progress */}
              {(loading || stepIdx === 3) && (
                <div className="grid grid-cols-3 gap-2">
                  {STEPS.map((s) => {
                    const done = stepIdx > s.id || (stepIdx === 3 && s.id === 3);
                    const active = loading && stepIdx === s.id;
                    return (
                      <div
                        key={s.id}
                        className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[10px] ${
                          done
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : active
                            ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                            : "border-zinc-800 bg-zinc-900/40 text-zinc-500"
                        }`}
                      >
                        {done ? (
                          <Check className="h-3 w-3 shrink-0" />
                        ) : active ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-zinc-700" />
                        )}
                        <span className="truncate">{s.label}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Running Primus zkTLS Attestation…
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    Generate Live zkTLS Proof
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Right: Proof Output */}
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/80 p-5 sm:p-6 lg:col-span-7">
            {!receipt ? (
              <div className="flex h-full min-h-[340px] flex-col items-center justify-center text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900 text-zinc-500">
                  <Lock className="h-5 w-5" />
                </div>
                <p className="text-sm font-medium text-zinc-300">No proof generated yet</p>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-zinc-500">
                  Pick a live market or GitHub preset on the left and run an MPC-TLS attestation.
                  The feed label is bound to the attested source URL. Your cryptographic receipt
                  and on-chain anchoring controls will appear here.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800/80 pb-4">
                  <div>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      zkTLS Signature Verified
                    </div>
                    <h2 className="mt-2 text-lg font-semibold text-zinc-100">{receipt.feedName}</h2>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                      Extracted Claim
                    </div>
                    <div className="mt-0.5 font-mono text-2xl font-bold text-emerald-400">
                      {receipt.extractedValue}
                    </div>
                  </div>
                </div>

                {/* Metadata rows */}
                <div className="grid min-w-0 gap-3 rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-4 font-mono text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-[10px] uppercase text-zinc-500">Proof Hash</span>
                    <div className="mt-0.5 flex items-center gap-1.5 text-zinc-200">
                      <span>{truncateHex(receipt.proofHash, 12, 8)}</span>
                      <button
                        type="button"
                        onClick={() => copyText("hash", receipt.proofHash)}
                        className="text-zinc-500 hover:text-zinc-200"
                        title="Copy proof hash"
                      >
                        {copiedKey === "hash" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-zinc-500">Primus Attestor</span>
                    <div className="mt-0.5 text-zinc-200">{truncateHex(receipt.attestorAddress, 10, 8)}</div>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-zinc-500">JSONPath</span>
                    <div className="mt-0.5 text-emerald-300">{receipt.jsonPath}</div>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-zinc-500">Attested At</span>
                    <div className="mt-0.5 text-zinc-200">{formatTimestamp(receipt.attestedAt)}</div>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-zinc-500">Feed ID</span>
                    <div className="mt-0.5 text-zinc-200">{receipt.feedId}</div>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-zinc-500">Extracted Key</span>
                    <div className="mt-0.5 text-emerald-300">{receipt.extractedKey}</div>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[10px] uppercase text-zinc-500">Source URL</span>
                    <div className="mt-0.5 break-all text-zinc-300">{receipt.sourceUrl}</div>
                  </div>
                </div>

                {/* On-chain anchor actions */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {receipt.onchain.anchored ? (
                    <a
                      href={
                        receipt.onchain.explorerUrl ||
                        `https://testnet.bscscan.com/tx/${receipt.onchain.txHash}`
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/25"
                    >
                      <Anchor className="h-3.5 w-3.5" />
                      Anchored on BSC Testnet
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    <>
                      {health?.relayerEnabled && (
                        <button
                          type="button"
                          onClick={handleRelayAnchor}
                          disabled={anchoring !== null}
                          className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-60"
                        >
                          {anchoring === "relay" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Anchor className="h-3.5 w-3.5" />
                          )}
                          Anchor On-Chain (Testnet Relay)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleWalletAnchor}
                        disabled={anchoring !== null}
                        className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 disabled:opacity-60"
                      >
                        {anchoring === "wallet" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wallet className="h-3.5 w-3.5" />
                        )}
                        Submit via Wallet
                      </button>
                    </>
                  )}

                  <Link
                    href={`/proof/${receipt.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                  >
                    Receipt Page
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>

                  <button
                    type="button"
                    onClick={() =>
                      copyText("link", `${window.location.origin}/proof/${receipt.id}`)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                  >
                    {copiedKey === "link" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Copy Link
                  </button>
                </div>

                {anchorError && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                    {anchorError}
                  </div>
                )}

                {/* Raw Attestation Toggle */}
                <div className="border-t border-zinc-800/80 pt-3">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setShowRaw((v) => !v)}
                      className="inline-flex items-center gap-1.5 font-mono text-xs text-zinc-400 hover:text-zinc-200"
                    >
                      {showRaw ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      Raw Primus Attestation JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText("raw", JSON.stringify(receipt.attestation, null, 2))}
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-200"
                    >
                      {copiedKey === "raw" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      Copy JSON
                    </button>
                  </div>
                  {showRaw && (
                    <pre className="mt-2.5 max-h-60 overflow-auto rounded-lg border border-zinc-800 bg-black/70 p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
                      {JSON.stringify(receipt.attestation, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
