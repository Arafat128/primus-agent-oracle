import type { HealthResponse, OraclePreset, ProofReceipt, VerifyResponse } from "./types";

export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8788"
).replace(/\/+$/, "");

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function fetchHealth() {
  return requestJson<HealthResponse>("/health");
}

export function fetchPresets() {
  return requestJson<{ presets: OraclePreset[] }>("/api/presets");
}

export function fetchProofs(limit = 20) {
  return requestJson<{ proofs: ProofReceipt[] }>(`/api/proofs?limit=${limit}`);
}

export function fetchProofById(id: string) {
  return requestJson<{ receipt: ProofReceipt }>(`/api/proofs/${encodeURIComponent(id)}`);
}

export function createAttestation(payload: {
  presetId: string;
  url?: string;
  jsonPath?: string;
  owner?: string;
  repo?: string;
  userAddress?: string;
}) {
  return requestJson<{ receipt: ProofReceipt; cached?: boolean }>("/api/attest", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function verifyAttestationJson(attestation: Record<string, unknown>) {
  return requestJson<VerifyResponse>("/api/verify", {
    method: "POST",
    body: JSON.stringify({ attestation }),
  });
}

export function anchorProof(id: string, mode: "relay" | "calldata") {
  return requestJson<{
    mode: "relayed" | "calldata" | "already_anchored";
    receipt: ProofReceipt;
    txHash?: string;
    blockNumber?: number;
    explorerUrl?: string;
    transaction?: { to: string; chainId: number; data: string };
  }>(`/api/anchor/${encodeURIComponent(id)}`, {
    method: "POST",
    body: JSON.stringify({ mode }),
  });
}

export function truncateHex(hex: string, head = 10, tail = 8): string {
  if (!hex || hex.length <= head + tail + 3) return hex;
  return `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

export function formatTimestamp(ts: number | string): string {
  const num = typeof ts === "string" ? Date.parse(ts) : ts > 1e12 ? ts : ts * 1000;
  if (!Number.isFinite(num)) return "—";
  return new Date(num).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
