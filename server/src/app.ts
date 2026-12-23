import crypto from "node:crypto";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { z } from "zod";
import { expectedPresetHost, resolveFeedId } from "./feeds.js";
import { ORACLE_PRESETS, resolvePresetRequest } from "./presets.js";
import {
  SecurityValidationError,
  SlidingWindowRateLimiter,
  validateJsonPath,
  validatePublicHttpsUrl,
  type DnsResolver,
} from "./security.js";
import { computeProofHash, extractValueFromAttestation, type PrimusService } from "./primus.js";
import type { ChainService } from "./chain.js";
import type { ProofStore } from "./store.js";
import type { PrimusAttestation, ProofReceipt } from "./types.js";

export interface AppDependencies {
  primus: PrimusService;
  chain: ChainService;
  store: ProofStore;
  corsOrigins: string[];
  trustProxy?: boolean;
  attestRateLimitMax?: number;
  attestRateLimitWindowMs?: number;
  dnsResolver?: DnsResolver;
}

const attestBodySchema = z.object({
  presetId: z.string().min(1).max(64).default("okx-btc-spot"),
  url: z.string().max(1024).optional(),
  jsonPath: z.string().max(200).optional(),
  owner: z.string().max(100).optional(),
  repo: z.string().max(100).optional(),
  userAddress: z
    .string()
    .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid EVM address")
    .optional(),
});

const attestationSchema = z.object({
  recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  request: z.object({
    url: z.string().min(1).max(2048),
    header: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
    method: z.string().min(1).max(16),
    body: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  }),
  reponseResolve: z
    .array(
      z.object({
        keyName: z.string(),
        parseType: z.string().optional(),
        parsePath: z.string(),
      })
    )
    .default([]),
  data: z.string(),
  attConditions: z.string().optional(),
  timestamp: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  additionParams: z.string().optional(),
  attestors: z
    .array(
      z.object({
        attestorAddr: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
        url: z.string(),
      })
    )
    .default([]),
  signatures: z.array(z.string()).min(1),
});

const verifyBodySchema = z.object({
  attestation: attestationSchema,
});

const anchorBodySchema = z
  .object({
    mode: z.enum(["relay", "calldata"]).optional(),
  })
  .optional();

export function createApp(deps: AppDependencies) {
  const app = express();
  app.disable("x-powered-by");
  if (deps.trustProxy) {
    app.set("trust proxy", 1);
  }

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  const allowedSet = new Set(deps.corsOrigins);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedSet.has(origin) || allowedSet.has("*")) {
          return callback(null, true);
        }
        return callback(new Error("CORS origin not allowed"));
      },
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type"],
    })
  );

  app.use(express.json({ limit: "64kb" }));

  const attestLimiter = new SlidingWindowRateLimiter(
    deps.attestRateLimitMax ?? 10,
    deps.attestRateLimitWindowMs ?? 10 * 60 * 1000
  );
  const anchorLimiter = new SlidingWindowRateLimiter(
    deps.attestRateLimitMax ?? 10,
    deps.attestRateLimitWindowMs ?? 10 * 60 * 1000
  );
  const inFlightAnchors = new Map<
    string,
    Promise<{
      mode: "relayed";
      receipt: ProofReceipt;
      txHash: `0x${string}`;
      blockNumber: number;
      explorerUrl: string;
    }>
  >();

  app.get("/health", async (_req, res) => {
    const proofsStored = await deps.store.count();
    res.json({
      ok: true,
      chainId: deps.chain.chainId,
      registryAddress: deps.chain.registryAddress,
      verifierAddress: deps.chain.verifierAddress,
      relayerEnabled: deps.chain.relayerEnabled,
      presetsCount: ORACLE_PRESETS.length,
      proofsStored,
    });
  });

  app.get("/api/presets", (_req, res) => {
    res.json({
      presets: ORACLE_PRESETS,
    });
  });

  app.post("/api/attest", async (req, res) => {
    try {
      const clientIp = req.ip || req.socket.remoteAddress || "unknown";
      const rate = attestLimiter.check(clientIp);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSec));
        res.status(429).json({
          error: "Rate limit exceeded for live attestations. Please wait before requesting another proof.",
          retryAfterSec: rate.retryAfterSec,
        });
        return;
      }

      const parsed = attestBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid request payload",
          details: parsed.error.issues.map((i) => i.message),
        });
        return;
      }

      const { presetId, url, jsonPath, owner, repo, userAddress } = parsed.data;
      const resolved = resolvePresetRequest(presetId, { url, jsonPath, owner, repo });

      const safeUrl = await validatePublicHttpsUrl(resolved.url, deps.dnsResolver);
      const pinnedHost = expectedPresetHost(resolved.preset.id);
      if (pinnedHost) {
        const hostname = new URL(safeUrl).hostname.toLowerCase().replace(/\.+$/, "");
        if (hostname !== pinnedHost) {
          throw new SecurityValidationError(`Preset ${resolved.preset.id} is pinned to host ${pinnedHost}`);
        }
      }
      const boundFeedId = resolveFeedId(safeUrl);
      if (boundFeedId !== resolved.preset.id) {
        throw new SecurityValidationError(
          `Preset ${resolved.preset.id} does not match the attested URL feed ${boundFeedId}`
        );
      }
      const safeJsonPath = validateJsonPath(resolved.jsonPath);

      const { attestation, verified, extractedValue } = await deps.primus.attest({
        url: safeUrl,
        jsonPath: safeJsonPath,
        keyName: resolved.keyName,
        userAddress,
        headers: resolved.headers,
      });

      const proofHash = computeProofHash(attestation);
      const existing = await deps.store.getByProofHash(proofHash);
      if (existing) {
        res.json({ receipt: existing, cached: true });
        return;
      }

      const receipt: ProofReceipt = {
        id: crypto.randomBytes(6).toString("hex"),
        proofHash,
        feedId: boundFeedId,
        feedName: resolved.preset.name,
        sourceUrl: safeUrl,
        jsonPath: safeJsonPath,
        extractedKey: resolved.keyName,
        extractedValue,
        attestorAddress: attestation.attestors?.[0]?.attestorAddr || "unknown",
        recipient: attestation.recipient,
        attestedAt: attestation.timestamp,
        createdAt: new Date().toISOString(),
        verifiedOffchain: verified,
        onchain: { anchored: false },
        attestation,
      };

      await deps.store.save(receipt);
      res.status(201).json({ receipt });
    } catch (err: unknown) {
      if (err instanceof SecurityValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Attestation failed";
      const isClientError =
        message.startsWith("Unknown preset") ||
        message.startsWith("Invalid GitHub") ||
        message.startsWith("Custom preset");
      res.status(isClientError ? 400 : 500).json({
        error: isClientError ? message : "Attestation failed",
      });
    }
  });

  app.post("/api/verify", async (req, res) => {
    try {
      const parsed = verifyBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid attestation JSON structure",
          details: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
        });
        return;
      }

      const attestation = parsed.data.attestation as PrimusAttestation;
      const verifiedOffchain = deps.primus.verifyOffchain(attestation);
      const proofHash = computeProofHash(attestation);
      const extractedValue = extractValueFromAttestation(
        attestation,
        attestation.reponseResolve?.[0]?.keyName
      );

      let onchainRecord = null;
      let chainError: string | undefined;
      try {
        onchainRecord = await deps.chain.getRecord(proofHash);
      } catch {
        chainError = "Failed to query on-chain registry";
      }

      res.json({
        verifiedOffchain,
        proofHash,
        extractedValue,
        attestorAddress: attestation.attestors?.[0]?.attestorAddr || null,
        sourceUrl: attestation.request.url,
        attestedAt: attestation.timestamp,
        onchain: {
          anchored: Boolean(onchainRecord),
          record: onchainRecord,
          chainId: deps.chain.chainId,
          registryAddress: deps.chain.registryAddress,
          ...(chainError ? { error: chainError } : {}),
        },
      });
    } catch {
      res.status(500).json({ error: "Verification failed" });
    }
  });

  app.post("/api/anchor/:id", async (req, res) => {
    try {
      const id = req.params.id;
      if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
        res.status(400).json({ error: "Invalid receipt id" });
        return;
      }

      const receipt = await deps.store.getById(id);
      if (!receipt) {
        res.status(404).json({ error: "Proof receipt not found" });
        return;
      }

      const bodyParsed = anchorBodySchema.safeParse(req.body);
      const requestedMode = bodyParsed.success ? bodyParsed.data?.mode : undefined;
      const willRelay = requestedMode !== "calldata" && deps.chain.relayerEnabled;

      if (willRelay) {
        const clientIp = req.ip || req.socket.remoteAddress || "unknown";
        const rate = anchorLimiter.check(clientIp);
        if (!rate.allowed) {
          res.setHeader("Retry-After", String(rate.retryAfterSec));
          res.status(429).json({
            error: "Rate limit exceeded for relayed anchoring. Please wait or use wallet calldata mode.",
            retryAfterSec: rate.retryAfterSec,
          });
          return;
        }
      }

      // Check on-chain first in case it was already anchored via wallet or earlier call
      const existingOnChain = await deps.chain.getRecord(receipt.proofHash).catch(() => null);
      if (existingOnChain) {
        const updated = await deps.store.updateOnchain(receipt.id, {
          anchored: true,
          anchoredAt: existingOnChain.anchoredAt,
          submitter: existingOnChain.submitter,
          txHash: receipt.onchain.txHash,
          explorerUrl: receipt.onchain.explorerUrl,
        });
        res.json({
          mode: "already_anchored",
          receipt: updated ?? receipt,
          onchainRecord: existingOnChain,
        });
        return;
      }

      const boundFeedId = resolveFeedId(receipt.attestation.request.url);
      if (boundFeedId !== receipt.feedId) {
        res.status(409).json({
          error: "Stored feedId does not match the attested URL and cannot be anchored",
        });
        return;
      }

      const calldata = deps.chain.encodeAnchorCalldata(
        receipt.attestation,
        boundFeedId,
        receipt.extractedValue
      );

      if (requestedMode === "calldata" || !deps.chain.relayerEnabled) {
        res.json({
          mode: "calldata",
          receipt,
          transaction: calldata,
        });
        return;
      }

      let pending = inFlightAnchors.get(receipt.id);
      if (!pending) {
        pending = (async () => {
          const txResult = await deps.chain.anchorWithRelayer(
            receipt.attestation,
            boundFeedId,
            receipt.extractedValue
          );
          const updated = await deps.store.updateOnchain(receipt.id, {
            anchored: true,
            txHash: txResult.txHash,
            blockNumber: txResult.blockNumber,
            submitter: txResult.submitter,
            anchoredAt: Math.floor(Date.now() / 1000),
            explorerUrl: txResult.explorerUrl,
          });
          return {
            mode: "relayed" as const,
            receipt: updated ?? receipt,
            txHash: txResult.txHash,
            blockNumber: txResult.blockNumber,
            explorerUrl: txResult.explorerUrl,
          };
        })().finally(() => {
          inFlightAnchors.delete(receipt.id);
        });
        inFlightAnchors.set(receipt.id, pending);
      }

      const relayPayload = await pending;
      res.json(relayPayload);
    } catch (err: unknown) {
      console.error("anchor failed:", err instanceof Error ? err.message : err);
      res.status(500).json({ error: "On-chain anchoring failed" });
    }
  });

  app.get("/api/proofs", async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 25);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 25;
    const proofs = await deps.store.list(limit);
    res.json({ proofs });
  });

  app.get("/api/proofs/:id", async (req, res) => {
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
      res.status(400).json({ error: "Invalid receipt id" });
      return;
    }
    const receipt = await deps.store.getById(id);
    if (!receipt) {
      res.status(404).json({ error: "Proof receipt not found" });
      return;
    }
    res.json({ receipt });
  });

  // Error handler for CORS / JSON parse errors
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err.message === "CORS origin not allowed") {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    if ("status" in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: "Malformed JSON body" });
      return;
    }
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
