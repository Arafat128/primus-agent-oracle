export interface PrimusAttestation {
  recipient: string;
  request: {
    url: string;
    header?: string | Record<string, string>;
    method: string;
    body?: string | Record<string, unknown>;
  };
  reponseResolve: Array<{
    keyName: string;
    parseType?: string;
    parsePath: string;
  }>;
  data: string;
  attConditions?: string;
  timestamp: number;
  additionParams?: string;
  attestors: Array<{
    attestorAddr: string;
    url: string;
  }>;
  signatures: string[];
}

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
  proofHash: `0x${string}`;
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
  attestation: PrimusAttestation;
}

export interface OnChainRecord {
  proofHash: `0x${string}`;
  submitter: `0x${string}`;
  recipient: `0x${string}`;
  feedId: string;
  sourceUrl: string;
  extractedValue: string;
  attestedAt: number;
  anchoredAt: number;
}
