"use client";

import Link from "next/link";
import { Anchor, ArrowUpRight, CheckCircle2 } from "lucide-react";
import type { ProofReceipt } from "@/lib/types";
import { formatTimestamp, truncateHex } from "@/lib/api";

export function ProofFeed({ proofs }: { proofs: ProofReceipt[] }) {
  return (
    <section id="feed" className="border-b border-zinc-800/80 py-12 sm:py-16">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-zinc-100 sm:text-2xl">
              Live Verified Proof Feed
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              Recent Primus zkTLS attestations generated through this oracle.
            </p>
          </div>
          <span className="font-mono text-xs text-zinc-500">{proofs.length} stored</span>
        </div>

        {proofs.length === 0 ? (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-8 text-center text-sm text-zinc-500">
            No attestations recorded yet. Generate your first proof above.
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/80">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 bg-zinc-900/60 font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                  <tr>
                    <th className="px-4 py-3">Feed</th>
                    <th className="px-4 py-3">Claim</th>
                    <th className="px-4 py-3">Proof Hash</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {proofs.map((p) => (
                    <tr key={p.id} className="transition hover:bg-zinc-900/40">
                      <td className="px-4 py-3 font-medium text-zinc-200">{p.feedName}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-emerald-400">
                        {p.extractedValue}
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-400">
                        {truncateHex(p.proofHash, 10, 6)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            Verified
                          </span>
                          {p.onchain.anchored && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                              <Anchor className="h-3 w-3" />
                              On-Chain
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-500">
                        {formatTimestamp(p.attestedAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/proof/${p.id}`}
                          className="inline-flex items-center gap-1 font-mono text-zinc-300 hover:text-emerald-400"
                        >
                          Inspect
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
