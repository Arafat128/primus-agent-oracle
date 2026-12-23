import { PrimusCoreTLS } from "@primuslabs/zktls-core-sdk";
import { encodeAbiParameters, keccak256, getAddress } from "viem";
import { resolveFeedId } from "./feeds.js";
import type { PrimusAttestation } from "./types.js";

export interface PrimusAttestParams {
  url: string;
  jsonPath: string;
  keyName: string;
  userAddress?: string;
  headers?: Record<string, string>;
}

export interface PrimusService {
  attest(params: PrimusAttestParams): Promise<{
    attestation: PrimusAttestation;
    verified: boolean;
    extractedValue: string;
  }>;
  verifyOffchain(attestation: PrimusAttestation): boolean;
  close(): Promise<void>;
}

export function normalizeHeaderString(header: string | Record<string, string> | undefined): string {
  if (typeof header === "string") return header;
  if (!header || Object.keys(header).length === 0) return "";
  return JSON.stringify(header);
}

export function normalizeBodyString(body: string | Record<string, unknown> | undefined): string {
  if (typeof body === "string") return body;
  if (!body || Object.keys(body).length === 0) return "";
  return JSON.stringify(body);
}

export function computeProofHash(att: PrimusAttestation): `0x${string}` {
  const recipient = getAddress(att.recipient || "0x0000000000000000000000000000000000000000");
  const feedId = resolveFeedId(att.request.url ?? "");
  const encoded = encodeAbiParameters(
    [
      { type: "address" },
      { type: "string" },
      { type: "string" },
      { type: "string" },
      { type: "string" },
      { type: "string" },
      { type: "uint64" },
      { type: "string" },
    ],
    [
      recipient,
      att.request.url ?? "",
      normalizeHeaderString(att.request.header),
      att.request.method ?? "GET",
      normalizeBodyString(att.request.body),
      att.data ?? "",
      BigInt(att.timestamp ?? 0),
      feedId,
    ]
  );
  return keccak256(encoded);
}

export function extractValueFromAttestation(att: PrimusAttestation, preferredKey?: string): string {
  const keyName = preferredKey || att.reponseResolve?.[0]?.keyName;
  try {
    const parsed = JSON.parse(att.data || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (keyName) {
        if (!Object.prototype.hasOwnProperty.call(parsed, keyName) || parsed[keyName] === undefined) {
          throw new Error(`Attested data is missing requested field "${keyName}"`);
        }
        const value = parsed[keyName];
        if (value !== null && typeof value === "object") {
          throw new Error(`Attested field "${keyName}" is not a scalar JSON value`);
        }
        return String(value);
      }
      const firstKey = Object.keys(parsed)[0];
      if (firstKey !== undefined) {
        return String(parsed[firstKey]);
      }
    }
    if (keyName) {
      throw new Error(`Attested data is missing requested field "${keyName}"`);
    }
    return String(parsed);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Attested ")) throw err;
    if (keyName) {
      throw new Error(`Attested data is missing requested field "${keyName}"`);
    }
    return String(att.data ?? "").slice(0, 512);
  }
}

export class LivePrimusService implements PrimusService {
  private readonly appId: string;
  private readonly appSecret: string;
  private sdk: PrimusCoreTLS | null = null;
  private initPromise: Promise<PrimusCoreTLS> | null = null;
  private readonly verifierSdk = new PrimusCoreTLS();

  constructor(appId: string, appSecret: string) {
    this.appId = appId;
    this.appSecret = appSecret;
  }

  private async getSdk(): Promise<PrimusCoreTLS> {
    if (this.sdk) return this.sdk;
    if (!this.appId || !this.appSecret) {
      throw new Error("Primus credentials are not configured on this server");
    }
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const instance = new PrimusCoreTLS();
        await instance.init(this.appId, this.appSecret);
        this.sdk = instance;
        return instance;
      })().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  async attest(params: PrimusAttestParams): Promise<{
    attestation: PrimusAttestation;
    verified: boolean;
    extractedValue: string;
  }> {
    const sdk = await this.getSdk();
    const request = {
      url: params.url,
      method: "GET" as const,
      header: params.headers ?? {
        "user-agent": "Mozilla/5.0 (compatible; PrimusAgentOracle/1.0)",
      },
      body: "",
    };

    const responseResolves = [
      {
        keyName: params.keyName,
        parseType: "json",
        parsePath: params.jsonPath,
      },
    ];

    const attRequest = sdk.generateRequestParams(
      request,
      responseResolves,
      params.userAddress || "0x0000000000000000000000000000000000000000"
    );

    const algorithmType = process.env.PRIMUS_ATT_MODE === "mpctls" ? "mpctls" : "proxytls";
    attRequest.setAttMode({
      algorithmType,
      resultType: "plain",
    });

    const raw = (await sdk.startAttestation(attRequest, 90_000)) as unknown as PrimusAttestation;
    if (!raw || !raw.signatures || raw.signatures.length === 0) {
      throw new Error("Primus attestation did not return a valid signature");
    }

    const verified = Boolean(sdk.verifyAttestation(raw as never));
    if (!verified) {
      throw new Error("Primus attestation failed cryptographic signature verification");
    }

    const extractedValue = extractValueFromAttestation(raw, params.keyName);
    return {
      attestation: raw,
      verified,
      extractedValue,
    };
  }

  verifyOffchain(attestation: PrimusAttestation): boolean {
    try {
      return Boolean(this.verifierSdk.verifyAttestation(attestation as never));
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.sdk) {
      await this.sdk.close();
      this.sdk = null;
      this.initPromise = null;
    }
  }
}
