import dotenv from "dotenv";
import path from "node:path";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env") });

export interface ServerConfig {
  port: number;
  host: string;
  trustProxy: boolean;
  corsOrigins: string[];
  chainId: number;
  rpcUrl: string;
  explorerBaseUrl: string;
  primusVerifierAddress: `0x${string}`;
  registryAddress: `0x${string}`;
  primusAppId: string;
  primusAppSecret: string;
  relayerPrivateKey?: `0x${string}`;
  databaseUrl?: string;
  dataFilePath: string;
  attestRateLimitMax: number;
  attestRateLimitWindowMs: number;
}

/// Render terminates TLS at one reverse-proxy hop. Trust exactly that hop so
/// `req.ip` is the connecting client and cannot be spoofed by extra X-Forwarded-For values.
export function parseTrustProxy(
  trustProxyEnv: string | undefined = process.env.TRUST_PROXY,
  renderEnv: string | undefined = process.env.RENDER
): boolean {
  const raw = trustProxyEnv?.trim().toLowerCase();
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return renderEnv === "true";
}

function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) {
    return ["http://localhost:3000", "http://127.0.0.1:3000"];
  }
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(): ServerConfig {
  const relayerRaw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const relayerPrivateKey =
    relayerRaw && /^0x[a-fA-F0-9]{64}$/.test(relayerRaw)
      ? (relayerRaw as `0x${string}`)
      : undefined;

  return {
    port: Number(process.env.PORT ?? 8788),
    host: process.env.HOST?.trim() || "127.0.0.1",
    trustProxy: parseTrustProxy(),
    corsOrigins: parseCorsOrigins(process.env.CORS_ORIGIN),
    chainId: Number(process.env.CHAIN_ID ?? 97),
    rpcUrl: process.env.RPC_URL?.trim() || "https://bsc-testnet-rpc.publicnode.com",
    explorerBaseUrl: process.env.EXPLORER_BASE_URL?.trim() || "https://testnet.bscscan.com",
    primusVerifierAddress: (process.env.PRIMUS_VERIFIER_ADDRESS?.trim() ||
      "0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad") as `0x${string}`,
    registryAddress: (process.env.REGISTRY_ADDRESS?.trim() ||
      "0x2891826a855f0eD29Cc9106AC4AB6d0FdAf3D7ba") as `0x${string}`,
    primusAppId: process.env.PRIMUS_APP_ID?.trim() || "",
    primusAppSecret: process.env.PRIMUS_APP_SECRET?.trim() || "",
    relayerPrivateKey,
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
    dataFilePath:
      process.env.DATA_FILE_PATH?.trim() ||
      path.resolve(process.cwd(), "data/proofs.json"),
    attestRateLimitMax: Number(process.env.ATTEST_RATE_LIMIT_MAX ?? 10),
    attestRateLimitWindowMs: Number(process.env.ATTEST_RATE_LIMIT_WINDOW_MS ?? 10 * 60 * 1000),
  };
}
