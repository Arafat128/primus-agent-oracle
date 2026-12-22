#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const ORACLE_API_URL = (process.env.ORACLE_API_URL || "http://127.0.0.1:8788").replace(/\/+$/, "");
// Upper bound so a hung oracle API cannot stall an MCP tool call forever.
// Live zkTLS attestations can take a while, so the default is generous (2 minutes).
const ORACLE_API_TIMEOUT_MS = (() => {
  const n = Number(process.env.ORACLE_API_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 120_000;
})();

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ORACLE_API_URL}${path}`, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(ORACLE_API_TIMEOUT_MS),
    headers: {
      "content-type": "application/json",
      ...(init?.headers || {}),
    },
    });
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error(`Oracle API request timed out after ${ORACLE_API_TIMEOUT_MS} ms`);
    }
    throw err;
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error(`Oracle API request timed out after ${ORACLE_API_TIMEOUT_MS} ms`);
    }
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Oracle API returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const errMsg = (json as { error?: string })?.error || `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return json as T;
}

const server = new McpServer({
  name: "primus-agent-oracle",
  version: "1.0.0",
});

server.tool(
  "list_oracle_presets",
  "List all curated zero-API-key HTTPS JSON oracle presets supported by Primus Agent Oracle.",
  {},
  async () => {
    const data = await apiFetch<{ presets: unknown[] }>("/api/presets");
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(data.presets, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "attest_api_data",
  "Fetch a public HTTPS JSON API endpoint through Primus zkTLS and return a cryptographically verified proof receipt.",
  {
    presetId: z
      .string()
      .default("okx-btc-spot")
      .describe("Preset ID (okx-btc-spot, okx-eth-spot, okx-sol-spot, github-repo-stars, custom-https-json)"),
    url: z.string().optional().describe("HTTPS JSON URL (required when presetId is custom-https-json)"),
    jsonPath: z.string().optional().describe("JSONPath expression (required when presetId is custom-https-json)"),
    owner: z.string().optional().describe("GitHub owner (for github-repo-stars)"),
    repo: z.string().optional().describe("GitHub repo (for github-repo-stars)"),
    userAddress: z.string().optional().describe("Optional EVM recipient address (0x...)"),
    anchorOnChain: z.boolean().optional().default(false).describe("If true, anchor the verified proof on-chain via relayer"),
  },
  async ({ presetId, url, jsonPath, owner, repo, userAddress, anchorOnChain }) => {
    const res = await apiFetch<{ receipt: { id: string; proofHash: string } }>("/api/attest", {
      method: "POST",
      body: JSON.stringify({ presetId, url, jsonPath, owner, repo, userAddress }),
    });

    let anchorResult: unknown = undefined;
    if (anchorOnChain && res.receipt?.id) {
      anchorResult = await apiFetch(`/api/anchor/${encodeURIComponent(res.receipt.id)}`, {
        method: "POST",
        body: JSON.stringify({ mode: "relay" }),
      });
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(anchorResult ? { receipt: res.receipt, anchor: anchorResult } : res, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "verify_attestation",
  "Verify a Primus zkTLS attestation JSON object off-chain and check whether its proofHash is anchored on-chain.",
  {
    attestation: z.record(z.string(), z.unknown()).describe("Full Primus attestation JSON object"),
  },
  async ({ attestation }) => {
    const data = await apiFetch("/api/verify", {
      method: "POST",
      body: JSON.stringify({ attestation }),
    });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "get_onchain_proof",
  "Look up a stored proof receipt by receipt ID, or list recent verified proofs if no ID is supplied.",
  {
    id: z.string().optional().describe("Receipt ID (omit to list recent proofs)"),
    limit: z.number().int().min(1).max(50).optional().default(10).describe("Max proofs to list when id is omitted"),
  },
  async ({ id, limit }) => {
    const path = id ? `/api/proofs/${encodeURIComponent(id)}` : `/api/proofs?limit=${limit}`;
    const data = await apiFetch(path);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[primus-agent-oracle-mcp] fatal:", err);
  process.exit(1);
});
