import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  parseGwei,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import type { OnChainRecord, PrimusAttestation } from "./types.js";
import { normalizeBodyString, normalizeHeaderString } from "./primus.js";

export const AGENT_ORACLE_REGISTRY_ABI = [
  {
    type: "function",
    name: "anchorAttestation",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "att",
        type: "tuple",
        components: [
          { name: "recipient", type: "address" },
          {
            name: "request",
            type: "tuple",
            components: [
              { name: "url", type: "string" },
              { name: "header", type: "string" },
              { name: "method", type: "string" },
              { name: "body", type: "string" },
            ],
          },
          {
            name: "reponseResolve",
            type: "tuple[]",
            components: [
              { name: "keyName", type: "string" },
              { name: "parseType", type: "string" },
              { name: "parsePath", type: "string" },
            ],
          },
          { name: "data", type: "string" },
          { name: "attConditions", type: "string" },
          { name: "timestamp", type: "uint64" },
          { name: "additionParams", type: "string" },
          {
            name: "attestors",
            type: "tuple[]",
            components: [
              { name: "attestorAddr", type: "address" },
              { name: "url", type: "string" },
            ],
          },
          { name: "signatures", type: "bytes[]" },
        ],
      },
      { name: "feedId", type: "string" },
      { name: "extractedValue", type: "string" },
    ],
    outputs: [{ name: "proofHash", type: "bytes32" }],
  },
  {
    type: "function",
    name: "getRecord",
    stateMutability: "view",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "proofHash", type: "bytes32" },
          { name: "submitter", type: "address" },
          { name: "recipient", type: "address" },
          { name: "feedId", type: "string" },
          { name: "sourceUrl", type: "string" },
          { name: "extractedValue", type: "string" },
          { name: "attestedAt", type: "uint64" },
          { name: "anchoredAt", type: "uint64" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "totalRecords",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export function toSolidityAttestation(att: PrimusAttestation) {
  return {
    recipient: getAddress(att.recipient || "0x0000000000000000000000000000000000000000"),
    request: {
      url: att.request.url ?? "",
      header: normalizeHeaderString(att.request.header),
      method: att.request.method ?? "GET",
      body: normalizeBodyString(att.request.body),
    },
    reponseResolve: (att.reponseResolve ?? []).map((r) => ({
      keyName: r.keyName ?? "",
      parseType: r.parseType ?? "",
      parsePath: r.parsePath ?? "",
    })),
    data: att.data ?? "",
    attConditions: att.attConditions ?? "",
    timestamp: BigInt(att.timestamp ?? 0),
    additionParams: att.additionParams ?? "",
    attestors: (att.attestors ?? []).map((a) => ({
      attestorAddr: getAddress(a.attestorAddr),
      url: a.url ?? "",
    })),
    signatures: (att.signatures ?? []) as `0x${string}`[],
  };
}

export interface ChainService {
  readonly chainId: number;
  readonly registryAddress: `0x${string}`;
  readonly verifierAddress: `0x${string}`;
  readonly explorerBaseUrl: string;
  readonly relayerEnabled: boolean;
  getRecord(proofHash: `0x${string}`): Promise<OnChainRecord | null>;
  encodeAnchorCalldata(
    att: PrimusAttestation,
    feedId: string,
    extractedValue: string
  ): { to: `0x${string}`; chainId: number; data: `0x${string}` };
  anchorWithRelayer(
    att: PrimusAttestation,
    feedId: string,
    extractedValue: string
  ): Promise<{ txHash: `0x${string}`; blockNumber: number; submitter: `0x${string}`; explorerUrl: string }>;
}

export class EvmChainService implements ChainService {
  public readonly chainId: number;
  public readonly registryAddress: `0x${string}`;
  public readonly verifierAddress: `0x${string}`;
  public readonly explorerBaseUrl: string;
  public readonly relayerEnabled: boolean;

  private readonly rpcUrl: string;
  private readonly relayerPrivateKey?: `0x${string}`;
  private readonly publicClient;
  private relayerQueue: Promise<unknown> = Promise.resolve();

  constructor(opts: {
    chainId: number;
    rpcUrl: string;
    registryAddress: `0x${string}`;
    verifierAddress: `0x${string}`;
    explorerBaseUrl: string;
    relayerPrivateKey?: `0x${string}`;
  }) {
    this.chainId = opts.chainId;
    this.rpcUrl = opts.rpcUrl;
    this.registryAddress = opts.registryAddress;
    this.verifierAddress = opts.verifierAddress;
    this.explorerBaseUrl = opts.explorerBaseUrl.replace(/\/+$/, "");
    this.relayerPrivateKey = opts.relayerPrivateKey;
    this.relayerEnabled = Boolean(opts.relayerPrivateKey);

    this.publicClient = createPublicClient({
      chain: bscTestnet,
      transport: http(this.rpcUrl, { timeout: 20_000 }),
    });
  }

  async getRecord(proofHash: `0x${string}`): Promise<OnChainRecord | null> {
    const rec = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: AGENT_ORACLE_REGISTRY_ABI,
      functionName: "getRecord",
      args: [proofHash],
    });
    if (!rec || Number(rec.anchoredAt) === 0) return null;
    return {
      proofHash: rec.proofHash,
      submitter: rec.submitter,
      recipient: rec.recipient,
      feedId: rec.feedId,
      sourceUrl: rec.sourceUrl,
      extractedValue: rec.extractedValue,
      attestedAt: Number(rec.attestedAt),
      anchoredAt: Number(rec.anchoredAt),
    };
  }

  encodeAnchorCalldata(
    att: PrimusAttestation,
    feedId: string,
    extractedValue: string
  ): { to: `0x${string}`; chainId: number; data: `0x${string}` } {
    const solAtt = toSolidityAttestation(att);
    const data = encodeFunctionData({
      abi: AGENT_ORACLE_REGISTRY_ABI,
      functionName: "anchorAttestation",
      args: [solAtt, feedId, extractedValue.slice(0, 512)],
    });
    return {
      to: this.registryAddress,
      chainId: this.chainId,
      data,
    };
  }

  async anchorWithRelayer(
    att: PrimusAttestation,
    feedId: string,
    extractedValue: string
  ): Promise<{ txHash: `0x${string}`; blockNumber: number; submitter: `0x${string}`; explorerUrl: string }> {
    const run = this.relayerQueue.then(() => this.sendAnchorTx(att, feedId, extractedValue));
    this.relayerQueue = run.catch(() => undefined);
    return run;
  }

  private async sendAnchorTx(
    att: PrimusAttestation,
    feedId: string,
    extractedValue: string
  ): Promise<{ txHash: `0x${string}`; blockNumber: number; submitter: `0x${string}`; explorerUrl: string }> {
    if (!this.relayerPrivateKey) {
      throw new Error("Relayer is not enabled on this server");
    }
    const account = privateKeyToAccount(this.relayerPrivateKey);
    const walletClient = createWalletClient({
      account,
      chain: bscTestnet,
      transport: http(this.rpcUrl, { timeout: 30_000 }),
    });

    const solAtt = toSolidityAttestation(att);
    const gasPrice = await this.publicClient.getGasPrice().catch(() => parseGwei("3"));
    const effectiveGasPrice = gasPrice > parseGwei("1") ? gasPrice : parseGwei("3");

    const txHash = await walletClient.writeContract({
      address: this.registryAddress,
      abi: AGENT_ORACLE_REGISTRY_ABI,
      functionName: "anchorAttestation",
      args: [solAtt, feedId, extractedValue.slice(0, 512)],
      gasPrice: effectiveGasPrice,
    });

    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 60_000,
    });

    if (receipt.status !== "success") {
      throw new Error("On-chain anchor transaction reverted");
    }

    return {
      txHash,
      blockNumber: Number(receipt.blockNumber),
      submitter: account.address,
      explorerUrl: `${this.explorerBaseUrl}/tx/${txHash}`,
    };
  }
}
