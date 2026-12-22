"use client";

import Link from "next/link";
import { ShieldCheck, Terminal } from "lucide-react";
import type { HealthResponse } from "@/lib/types";
import { truncateHex } from "@/lib/api";

export function Header({ health }: { health: HealthResponse | null }) {
  return (
    <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#09090b]/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5 group">
          <div className="flex h-7 w-7 items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 transition group-hover:border-emerald-400/70">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-zinc-100">
            Primus Agent Oracle
          </span>
          <span className="hidden rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400 sm:inline-block">
            zkTLS + MCP
          </span>
        </Link>

        <nav className="hidden items-center gap-6 text-xs font-medium text-zinc-400 md:flex">
          <a href="/#playground" className="transition hover:text-zinc-100">
            Playground
          </a>
          <a href="/#verifier" className="transition hover:text-zinc-100">
            Verifier
          </a>
          <a href="/#feed" className="transition hover:text-zinc-100">
            Proof Feed
          </a>
          <a href="/#mcp" className="flex items-center gap-1.5 transition hover:text-zinc-100">
            <Terminal className="h-3.5 w-3.5" />
            MCP Server
          </a>
        </nav>

        <div className="flex items-center gap-2.5">
          {health ? (
            <a
              href={`https://testnet.bscscan.com/address/${health.registryAddress}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/90 px-3 py-1 font-mono text-[11px] text-zinc-300 transition hover:border-zinc-700"
              title={`AgentOracleRegistry: ${health.registryAddress}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
              <span>BSC Testnet</span>
              <span className="hidden text-zinc-500 sm:inline">
                {truncateHex(health.registryAddress, 6, 4)}
              </span>
            </a>
          ) : (
            <span className="flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 font-mono text-[11px] text-zinc-500">
              <span className="h-1.5 w-1.5 rounded-full bg-zinc-600" />
              Connecting
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
