import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseTrustProxy } from "../src/config.js";
import { resolveFeedId, URL_OKX_BTC, URL_OKX_ETH } from "../src/feeds.js";
import { computeProofHash, extractValueFromAttestation } from "../src/primus.js";
import { validatePublicHttpsUrl, type DnsResolver } from "../src/security.js";
import { JsonFileProofStore } from "../src/store.js";
import type { ChainService } from "../src/chain.js";
import type { PrimusService } from "../src/primus.js";
import type { OnChainRecord, PrimusAttestation, ProofReceipt } from "../src/types.js";

const publicDns: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
const privateDns: DnsResolver = async () => [{ address: "10.0.0.12", family: 4 }];

function makeAttestation(url: string, keyName: string, data: string, ts = 1734860000000): PrimusAttestation {
  return {
    recipient: "0x0000000000000000000000000000000000000000",
    request: { url, method: "GET", header: "", body: "" },
    reponseResolve: [{ keyName, parseType: "json", parsePath: "$.data[0].last" }],
    data,
    attConditions: "",
    timestamp: ts,
    additionParams: "",
    attestors: [{ attestorAddr: "0x1111111111111111111111111111111111111111", url: "https://attestor.primuslabs.xyz" }],
    signatures: ["0x" + "11".repeat(65)],
  };
}

function mockPrimus(): PrimusService {
  return {
    async attest(params) {
      const att = makeAttestation(params.url, params.keyName, JSON.stringify({ [params.keyName]: "97123.45" }));
      return { attestation: att, verified: true, extractedValue: "97123.45" };
    },
    verifyOffchain: () => true,
    async close() {},
  };
}

function mockChain(): ChainService {
  const anchored = new Map<string, OnChainRecord>();
  return {
    chainId: 97,
    registryAddress: "0x2891826a855f0eD29Cc9106AC4AB6d0FdAf3D7ba",
    verifierAddress: "0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad",
    explorerBaseUrl: "https://testnet.bscscan.com",
    relayerEnabled: true,
    async getRecord(hash) {
      return anchored.get(hash) ?? null;
    },
    encodeAnchorCalldata(_att, feedId) {
      return {
        to: "0x2891826a855f0eD29Cc9106AC4AB6d0FdAf3D7ba",
        chainId: 97,
        data: (`0x${Buffer.from(feedId).toString("hex")}`) as `0x${string}`,
      };
    },
    async anchorWithRelayer() {
      const txHash = ("0x" + "ab".repeat(32)) as `0x${string}`;
      return {
        txHash,
        blockNumber: 123456,
        submitter: "0x4242dCE2C17fb623a9F53dB67607FCDb66e62e29",
        explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`,
      };
    },
  };
}

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length) await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
});

async function makeStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oracle-sec-"));
  tmpDirs.push(dir);
  const store = new JsonFileProofStore(path.join(dir, "proofs.json"));
  await store.init();
  return store;
}

describe("O-1 feedId is bound to the attested URL", () => {
  it("maps preset URLs to canonical feed ids", () => {
    expect(resolveFeedId(URL_OKX_BTC)).toBe("okx-btc-spot");
    expect(resolveFeedId(URL_OKX_ETH)).toBe("okx-eth-spot");
    expect(resolveFeedId("https://api.github.com/repos/primus-labs/zktls-core-sdk")).toBe("github-repo-stars");
    expect(resolveFeedId("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT")).toBe("custom-https-json");
  });

  it("includes the URL-derived feedId in computeProofHash", () => {
    const btc = makeAttestation(URL_OKX_BTC, "btc_usdt_last", '{"btc_usdt_last":"97500.5"}');
    const eth = makeAttestation(URL_OKX_ETH, "eth_usdt_last", '{"eth_usdt_last":"97500.5"}');
    expect(computeProofHash(btc)).not.toBe(computeProofHash(eth));
  });

  it("rejects a custom preset that reuses a bound OKX BTC URL", async () => {
    const store = await makeStore();
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain(),
      store,
      corsOrigins: ["http://localhost:3000"],
      dnsResolver: publicDns,
    });

    const res = await request(app)
      .post("/api/attest")
      .send({
        presetId: "custom-https-json",
        url: URL_OKX_BTC,
        jsonPath: "$.data[0].last",
      })
      .expect(400);
    expect(res.body.error).toMatch(/does not match the attested URL feed okx-btc-spot/);
  });

  it("stores the URL-bound feedId and refuses to anchor a tampered receipt label", async () => {
    const store = await makeStore();
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain(),
      store,
      corsOrigins: ["http://localhost:3000"],
      dnsResolver: publicDns,
    });

    const created = await request(app).post("/api/attest").send({ presetId: "okx-btc-spot" }).expect(201);
    expect(created.body.receipt.feedId).toBe("okx-btc-spot");
    expect(created.body.receipt.sourceUrl).toBe(URL_OKX_BTC);

    const tampered: ProofReceipt = {
      ...created.body.receipt,
      feedId: "okx-eth-spot",
    };
    await store.save(tampered);

    const anchor = await request(app).post(`/api/anchor/${tampered.id}`).send({ mode: "calldata" }).expect(409);
    expect(anchor.body.error).toMatch(/feedId does not match the attested URL/);
  });
});

describe("O-2 SSRF guard documents residual DNS rebinding and still checks preset hosts", () => {
  it("rejects a preset host that resolves to a private IP", async () => {
    await expect(validatePublicHttpsUrl(URL_OKX_BTC, privateDns)).rejects.toThrow("private or reserved");
  });

  it("documents residual DNS-rebinding risk in the SSRF helper", async () => {
    const src = await fs.readFile(path.resolve(__dirname, "../src/security.ts"), "utf8");
    expect(src).toMatch(/DNS-rebinding/);
    expect(src).toMatch(/not an SSRF-proof guarantee/);
  });
});

describe("O-3 extractedValue is bound to the requested field", () => {
  it("returns the requested key and ignores unrelated JSON fields", () => {
    const att = makeAttestation(
      URL_OKX_BTC,
      "btc_usdt_last",
      '{"btc_usdt_last":"97500.5","decoy":"1.00"}'
    );
    expect(extractValueFromAttestation(att, "btc_usdt_last")).toBe("97500.5");
  });

  it("throws when the requested key is absent instead of returning another field", () => {
    const att = makeAttestation(URL_OKX_BTC, "btc_usdt_last", '{"decoy":"1.00"}');
    expect(() => extractValueFromAttestation(att, "btc_usdt_last")).toThrow(/missing requested field/);
  });
});

describe("O-4 trust proxy and /api/anchor/:id rate limiting", () => {
  it("parses TRUST_PROXY and defaults to trusting Render's single hop", () => {
    expect(parseTrustProxy("1", undefined)).toBe(true);
    expect(parseTrustProxy("true", undefined)).toBe(true);
    expect(parseTrustProxy("0", "true")).toBe(false);
    expect(parseTrustProxy(undefined, "true")).toBe(true);
    expect(parseTrustProxy(undefined, undefined)).toBe(false);
  });

  it("keeps TRUST_PROXY=1 in the Render blueprint", async () => {
    const yaml = await fs.readFile(path.resolve(__dirname, "../../render.yaml"), "utf8");
    expect(yaml).toMatch(/key:\s*TRUST_PROXY[\s\S]*value:\s*"1"/);
  });

  it("ignores spoofed X-Forwarded-For when trust proxy is disabled", async () => {
    const store = await makeStore();
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain(),
      store,
      corsOrigins: ["http://localhost:3000"],
      trustProxy: false,
      attestRateLimitMax: 1,
      attestRateLimitWindowMs: 60_000,
      dnsResolver: publicDns,
    });

    const first = await request(app).post("/api/attest").send({ presetId: "okx-btc-spot" }).expect(201);
    const id = first.body.receipt.id as string;

    const allowed = await request(app).post(`/api/anchor/${id}`).send({ mode: "relay" });
    expect(allowed.status).toBe(200);

    const blocked = await request(app)
      .post(`/api/anchor/${id}`)
      .set("X-Forwarded-For", "203.0.113.10")
      .send({ mode: "relay" });
    expect(blocked.status).toBe(429);
  });

  it("rate-limits /api/anchor/:id by the trusted client IP when trust proxy is enabled", async () => {
    const store = await makeStore();
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain(),
      store,
      corsOrigins: ["http://localhost:3000"],
      trustProxy: true,
      attestRateLimitMax: 1,
      attestRateLimitWindowMs: 60_000,
      dnsResolver: publicDns,
    });

    const first = await request(app)
      .post("/api/attest")
      .set("X-Forwarded-For", "203.0.113.10")
      .send({ presetId: "okx-btc-spot" })
      .expect(201);
    const second = await request(app)
      .post("/api/attest")
      .set("X-Forwarded-For", "203.0.113.20")
      .send({ presetId: "okx-eth-spot" })
      .expect(201);

    const allowed = await request(app)
      .post(`/api/anchor/${first.body.receipt.id}`)
      .set("X-Forwarded-For", "203.0.113.10")
      .send({ mode: "relay" });
    expect(allowed.status).toBe(200);

    const otherClient = await request(app)
      .post(`/api/anchor/${second.body.receipt.id}`)
      .set("X-Forwarded-For", "203.0.113.20")
      .send({ mode: "relay" });
    expect(otherClient.status).toBe(200);

    const blocked = await request(app)
      .post(`/api/anchor/${first.body.receipt.id}`)
      .set("X-Forwarded-For", "203.0.113.10")
      .send({ mode: "relay" });
    expect(blocked.status).toBe(429);

    const spoofed = await request(app)
      .post(`/api/anchor/${first.body.receipt.id}`)
      .set("X-Forwarded-For", "198.51.100.9, 203.0.113.10")
      .send({ mode: "relay" });
    expect(spoofed.status).toBe(429);
  });
});
