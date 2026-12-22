import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JsonFileProofStore } from "../src/store.js";
import type { PrimusService } from "../src/primus.js";
import type { ChainService } from "../src/chain.js";
import type { OnChainRecord, PrimusAttestation } from "../src/types.js";

function makeMockAttestation(url: string, data: string, ts = 1734860000000): PrimusAttestation {
  return {
    recipient: "0x0000000000000000000000000000000000000000",
    request: { url, method: "GET", header: "", body: "" },
    reponseResolve: [{ keyName: "btc_usdt_last", parseType: "json", parsePath: "$.data[0].last" }],
    data,
    attConditions: "",
    timestamp: ts,
    additionParams: "",
    attestors: [{ attestorAddr: "0x1111111111111111111111111111111111111111", url: "https://attestor.primuslabs.xyz" }],
    signatures: ["0x" + "11".repeat(65)],
  };
}

describe("API endpoints (mocked Primus & chain)", () => {
  let tmpDir: string;
  let store: JsonFileProofStore;
  const anchoredMap = new Map<string, OnChainRecord>();

  const mockPrimus: PrimusService = {
    async attest(params) {
      const att = makeMockAttestation(params.url, JSON.stringify({ [params.keyName]: "97123.45" }));
      return { attestation: att, verified: true, extractedValue: "97123.45" };
    },
    verifyOffchain(att) {
      return att.signatures?.[0] === "0x" + "11".repeat(65);
    },
    async close() {},
  };

  const mockChain: ChainService = {
    chainId: 97,
    registryAddress: "0x4CaEE2cEFe0653a9d0bB49576a4Ae56C5F79D0a6",
    verifierAddress: "0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad",
    explorerBaseUrl: "https://testnet.bscscan.com",
    relayerEnabled: true,
    async getRecord(hash) {
      return anchoredMap.get(hash) ?? null;
    },
    encodeAnchorCalldata() {
      return {
        to: "0x4CaEE2cEFe0653a9d0bB49576a4Ae56C5F79D0a6",
        chainId: 97,
        data: "0xdeadbeef",
      };
    },
    async anchorWithRelayer(att, feedId, extractedValue) {
      const txHash = ("0x" + "ab".repeat(32)) as `0x${string}`;
      return {
        txHash,
        blockNumber: 123456,
        submitter: "0x4242dCE2C17fb623a9F53dB67607FCDb66e62e29",
        explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`,
      };
    },
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "primus-oracle-test-"));
    store = new JsonFileProofStore(path.join(tmpDir, "proofs.json"));
    anchoredMap.clear();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function buildApp() {
    return createApp({
      primus: mockPrimus,
      chain: mockChain,
      store,
      corsOrigins: ["http://localhost:3000"],
      attestRateLimitMax: 5,
      attestRateLimitWindowMs: 60_000,
      dnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
    });
  }

  it("GET /health and GET /api/presets return expected metadata", async () => {
    const app = buildApp();
    const health = await request(app).get("/health").expect(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.chainId).toBe(97);
    expect(health.body.presetsCount).toBe(5);

    const presets = await request(app).get("/api/presets").expect(200);
    expect(presets.body.presets.map((p: { id: string }) => p.id)).toContain("okx-btc-spot");
  });

  it("POST /api/attest creates receipt, GET /api/proofs lists it, POST /api/anchor/:id relays it", async () => {
    const app = buildApp();
    const attRes = await request(app)
      .post("/api/attest")
      .send({ presetId: "okx-btc-spot" })
      .expect(201);

    const receipt = attRes.body.receipt;
    expect(receipt.id).toBeTruthy();
    expect(receipt.extractedValue).toBe("97123.45");
    expect(receipt.verifiedOffchain).toBe(true);

    const listRes = await request(app).get("/api/proofs").expect(200);
    expect(listRes.body.proofs).toHaveLength(1);

    const singleRes = await request(app).get(`/api/proofs/${receipt.id}`).expect(200);
    expect(singleRes.body.receipt.proofHash).toBe(receipt.proofHash);

    const calldataRes = await request(app)
      .post(`/api/anchor/${receipt.id}`)
      .send({ mode: "calldata" })
      .expect(200);
    expect(calldataRes.body.mode).toBe("calldata");
    expect(calldataRes.body.transaction.to).toBe("0x4CaEE2cEFe0653a9d0bB49576a4Ae56C5F79D0a6");

    const relayRes = await request(app)
      .post(`/api/anchor/${receipt.id}`)
      .send({ mode: "relay" })
      .expect(200);
    expect(relayRes.body.mode).toBe("relayed");
    expect(relayRes.body.receipt.onchain.anchored).toBe(true);
  });

  it("POST /api/attest blocks SSRF custom URLs", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/attest")
      .send({
        presetId: "custom-https-json",
        url: "https://169.254.169.254/latest/meta-data/",
        jsonPath: "$.token",
      })
      .expect(400);
    expect(res.body.error).toMatch(/Direct IP literals/i);
  });

  it("POST /api/verify distinguishes valid and forged signatures", async () => {
    const app = buildApp();
    const validAtt = makeMockAttestation("https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT", '{"btc_usdt_last":"97000"}');
    const okRes = await request(app).post("/api/verify").send({ attestation: validAtt }).expect(200);
    expect(okRes.body.verifiedOffchain).toBe(true);

    const forged = { ...validAtt, signatures: ["0x" + "22".repeat(65)] };
    const badRes = await request(app).post("/api/verify").send({ attestation: forged }).expect(200);
    expect(badRes.body.verifiedOffchain).toBe(false);
  });
});
