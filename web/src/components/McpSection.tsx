"use client";

import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import { API_BASE } from "@/lib/api";

const MCP_TOOLS = [
  {
    name: "list_oracle_presets",
    desc: "Returns all curated zero-API-key HTTPS JSON oracle presets and their JSONPath definitions.",
  },
  {
    name: "attest_api_data",
    desc: "Executes a live Primus zkTLS attestation for a preset or custom public HTTPS JSON URL, with optional on-chain anchoring.",
  },
  {
    name: "verify_attestation",
    desc: "Verifies any Primus attestation JSON off-chain and checks whether its proofHash is anchored in AgentOracleRegistry.",
  },
  {
    name: "get_onchain_proof",
    desc: "Fetches a stored proof receipt by ID or lists recent verified oracle receipts.",
  },
];

export function McpSection() {
  const [copied, setCopied] = useState(false);

  const configSnippet = JSON.stringify(
    {
      mcpServers: {
        "primus-agent-oracle": {
          command: "npx",
          args: ["-y", "primus-agent-oracle-mcp"],
          env: {
            ORACLE_API_URL: API_BASE,
          },
        },
      },
    },
    null,
    2
  );

  function handleCopy() {
    navigator.clipboard.writeText(configSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <section id="mcp" className="py-12 sm:py-16">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-8 max-w-2xl">
          <div className="mb-2 inline-flex items-center gap-1.5 font-mono text-xs text-emerald-400">
            <Terminal className="h-3.5 w-3.5" />
            Model Context Protocol (stdio)
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-100 sm:text-2xl">
            Plug Proof-Carrying Data Into Any AI Agent
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-zinc-400">
            Drop the MCP server configuration into Cursor, Claude Desktop, or any MCP-compatible
            agent runtime so every external API read can carry a verifiable Primus zkTLS receipt.
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-12">
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 lg:col-span-6">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-mono text-xs text-zinc-400">mcp.json</span>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-700"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "Copied" : "Copy Config"}
              </button>
            </div>
            <pre className="overflow-auto rounded-lg border border-zinc-800/80 bg-black/70 p-4 font-mono text-xs leading-relaxed text-emerald-300/90">
              {configSnippet}
            </pre>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:col-span-6">
            {MCP_TOOLS.map((tool) => (
              <div
                key={tool.name}
                className="rounded-xl border border-zinc-800 bg-zinc-950/80 p-4"
              >
                <div className="font-mono text-xs font-semibold text-emerald-400">{tool.name}</div>
                <p className="mt-2 text-xs leading-relaxed text-zinc-400">{tool.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
