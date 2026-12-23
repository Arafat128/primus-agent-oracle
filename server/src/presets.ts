import {
  FEED_CUSTOM,
  FEED_GITHUB_STARS,
  FEED_OKX_BTC,
  FEED_OKX_ETH,
  FEED_OKX_SOL,
  URL_OKX_BTC,
  URL_OKX_ETH,
  URL_OKX_SOL,
} from "./feeds.js";
import type { OraclePreset } from "./types.js";

export const ORACLE_PRESETS: OraclePreset[] = [
  {
    id: FEED_OKX_BTC,
    name: "OKX BTC-USDT Spot Price",
    category: "market",
    description: "Live BTC-USDT last traded spot price directly from OKX public market ticker API.",
    urlTemplate: URL_OKX_BTC,
    jsonPath: "$.data[0].last",
    keyName: "btc_usdt_last",
    exampleValue: "96420.5",
    unit: "USDT",
  },
  {
    id: FEED_OKX_ETH,
    name: "OKX ETH-USDT Spot Price",
    category: "market",
    description: "Live ETH-USDT last traded spot price directly from OKX public market ticker API.",
    urlTemplate: URL_OKX_ETH,
    jsonPath: "$.data[0].last",
    keyName: "eth_usdt_last",
    exampleValue: "3412.8",
    unit: "USDT",
  },
  {
    id: FEED_OKX_SOL,
    name: "OKX SOL-USDT Spot Price",
    category: "market",
    description: "Live SOL-USDT last traded spot price directly from OKX public market ticker API.",
    urlTemplate: URL_OKX_SOL,
    jsonPath: "$.data[0].last",
    keyName: "sol_usdt_last",
    exampleValue: "189.4",
    unit: "USDT",
  },
  {
    id: FEED_GITHUB_STARS,
    name: "GitHub Repository Stars",
    category: "developer",
    description: "Cryptographically verified stargazers count for any public GitHub repository.",
    urlTemplate: "https://api.github.com/repos/{owner}/{repo}",
    jsonPath: "$.stargazers_count",
    keyName: "stargazers_count",
    requiresParams: [
      { name: "owner", label: "Owner", placeholder: "primus-labs", defaultValue: "primus-labs" },
      { name: "repo", label: "Repository", placeholder: "zktls-core-sdk", defaultValue: "zktls-core-sdk" },
    ],
    exampleValue: "128",
    unit: "stars",
  },
  {
    id: FEED_CUSTOM,
    name: "Custom Public HTTPS JSON",
    category: "custom",
    description: "Attest any public HTTPS JSON endpoint (port 443, non-private DNS) with a custom JSONPath expression.",
    urlTemplate: "",
    jsonPath: "",
    keyName: "value",
    requiresParams: [
      {
        name: "url",
        label: "HTTPS JSON URL",
        placeholder: "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT",
      },
      {
        name: "jsonPath",
        label: "JSONPath",
        placeholder: "$.price",
      },
    ],
  },
];

export function findPreset(id: string): OraclePreset | undefined {
  return ORACLE_PRESETS.find((p) => p.id === id);
}

const GITHUB_SLUG_RE = /^[a-zA-Z0-9_.-]{1,100}$/;

export function resolvePresetRequest(
  presetId: string,
  params?: Record<string, string | undefined>
): {
  preset: OraclePreset;
  url: string;
  jsonPath: string;
  keyName: string;
  headers?: Record<string, string>;
} {
  const preset = findPreset(presetId);
  if (!preset) {
    throw new Error(`Unknown preset: ${presetId}`);
  }

  if (preset.id === "github-repo-stars") {
    const owner = (params?.owner || "primus-labs").trim();
    const repo = (params?.repo || "zktls-core-sdk").trim();
    if (!GITHUB_SLUG_RE.test(owner) || !GITHUB_SLUG_RE.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") {
      throw new Error("Invalid GitHub owner or repository name");
    }
    return {
      preset,
      url: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      jsonPath: preset.jsonPath,
      keyName: preset.keyName,
      headers: {
        "user-agent": "primus-agent-oracle/1.0",
        accept: "application/vnd.github+json",
      },
    };
  }

  if (preset.id === "custom-https-json") {
    const url = (params?.url || "").trim();
    const jsonPath = (params?.jsonPath || "").trim();
    if (!url || !jsonPath) {
      throw new Error("Custom preset requires both url and jsonPath");
    }
    return {
      preset,
      url,
      jsonPath,
      keyName: "value",
    };
  }

  return {
    preset,
    url: preset.urlTemplate,
    jsonPath: preset.jsonPath,
    keyName: preset.keyName,
  };
}
