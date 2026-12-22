export interface OraclePreset {
  id: string;
  name: string;
  category: "market" | "developer" | "custom";
  description: string;
  urlTemplate: string;
  jsonPath: string;
  keyName: string;
  requiresParams?: Array<{
    name: string;
    label: string;
    placeholder: string;
    defaultValue?: string;
  }>;
  exampleValue?: string;
  unit?: string;
}

export interface ProofReceipt {
  id: string;
  proofHash: string;
  feedId: string;
  feedName: string;
  sourceUrl: string;
  jsonPath: string;
  extractedKey: string;
  extractedValue: string;
  attestorAddress: string;
  recipient: string;
  attestedAt: number;
  createdAt: string;
  verifiedOffchain: boolean;
  onchain: {
    anchored: boolean;
    txHash?: string;
    blockNumber?: number;
    anchoredAt?: number;
    submitter?: string;
    explorerUrl?: string;
  };
  attestation: Record<string, unknown>;
}

export interface HealthResponse {
  ok: boolean;
  chainId: number;
  registryAddress: string;
  verifierAddress: string;
  relayerEnabled: boolean;
  presetsCount: number;
  proofsStored: number;
}

export interface VerifyResponse {
  verifiedOffchain: boolean;
  proofHash: string;
  extractedValue: string;
  attestorAddress: string | null;
  sourceUrl: string;
  attestedAt: number;
  onchain: {
    anchored: boolean;
    record: {
      proofHash: string;
      submitter: string;
      recipient: string;
      feedId: string;
      sourceUrl: string;
      extractedValue: string;
      attestedAt: number;
      anchoredAt: number;
    } | null;
    chainId: number;
    registryAddress: string;
    error?: string;
  };
}
