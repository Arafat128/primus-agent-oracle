"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { ProofReceipt, VerifyResponse } from "@/lib/types";
import { formatTimestamp, truncateHex, verifyAttestationJson } from "@/lib/api";

export function Verifier({ latestProof }: { latestProof: ProofReceipt | null }) {
  const [rawInput, setRawInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyResponse | null>(null);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);

    let parsed: Record<string, unknown>;
    try {
      const obj = JSON.parse(rawInput);
      parsed = (obj.attestation ?? obj) as Record<string, unknown>;
    } catch {
      setError("Invalid JSON. Paste a Primus attestation object or full proof receipt JSON.");
      return;
    }

    setLoading(true);
    try {
      const res = await verifyAttestationJson(parsed);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section id="verifier" className="border-b border-zinc-800/80 py-12 sm:py-16">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-zinc-100 sm:text-2xl">
              Independent Proof Verifier
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              Paste any Primus attestation JSON to verify its cryptographic attestor signature and
              check BSC Testnet registry status.
            </p>
          </div>
          {latestProof && (
            <button
              type="button"
              onClick={() => {
                setRawInput(JSON.stringify(latestProof.attestation, null, 2));
                setError(null);
                setResult(null);
              }}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
            >
              Load Latest Proof
            </button>
          )}
        </div>

        <div className="grid gap-6 lg:grid-cols-12">
          <form onSubmit={handleVerify} className="space-y-3 lg:col-span-7">
            <textarea
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              rows={9}
              placeholder='{"recipient":"0x...","request":{"url":"https://...","method":"GET"},"data":"...","attestors":[...],"signatures":["0x..."]}'
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-emerald-500/60"
            />
            {error && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300">
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={loading || !rawInput.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              Verify Signature & Check Chain
            </button>
          </form>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/80 p-5 lg:col-span-5">
            {!result ? (
              <div className="flex h-full min-h-[210px] flex-col items-center justify-center text-center text-xs text-zinc-500">
                <ShieldAlert className="mb-2 h-6 w-6 text-zinc-600" />
                Verification report will appear here.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center gap-2.5">
                  {result.verifiedOffchain ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 font-mono text-xs font-medium text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      Valid Primus Signature
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1 font-mono text-xs font-medium text-red-300">
                      <XCircle className="h-4 w-4" />
                      Invalid Signature
                    </span>
                  )}
                </div>

                <dl className="space-y-2.5 font-mono text-xs">
                  <div className="flex justify-between gap-2 border-b border-zinc-800/70 pb-2">
                    <dt className="text-zinc-500">Extracted Value</dt>
                    <dd className="font-semibold text-emerald-400">{result.extractedValue}</dd>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-zinc-800/70 pb-2">
                    <dt className="text-zinc-500">Proof Hash</dt>
                    <dd className="text-zinc-200">{truncateHex(result.proofHash, 10, 8)}</dd>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-zinc-800/70 pb-2">
                    <dt className="text-zinc-500">Attestor</dt>
                    <dd className="text-zinc-200">
                      {result.attestorAddress ? truncateHex(result.attestorAddress, 8, 6) : "—"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 border-b border-zinc-800/70 pb-2">
                    <dt className="text-zinc-500">Attested At</dt>
                    <dd className="text-zinc-200">{formatTimestamp(result.attestedAt)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-zinc-500">BSC Testnet Registry</dt>
                    <dd className={result.onchain.anchored ? "text-emerald-300" : "text-zinc-400"}>
                      {result.onchain.anchored ? "Anchored On-Chain" : "Not Anchored Yet"}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
