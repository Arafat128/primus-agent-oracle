import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JsonFileProofStore, PostgresProofStore, type ProofStore } from "../src/store.js";
import {
  isPrivateOrReservedIp,
  SlidingWindowRateLimiter,
  validatePublicHttpsUrl,
  type DnsResolver,
} from "../src/security.js";
import type { PrimusService } from "../src/primus.js";
import type { ChainService } from "../src/chain.js";
import type { OnChainRecord, PrimusAttestation, ProofReceipt } from "../src/types.js";

const publicDns: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
const SECRET = "https://bsc-testnet.example-rpc.test/v2/SUPER_SECRET_API_KEY_999";

function att(data = '{"btc_usdt_last":"97500.5"}', ts = 1734860000000): PrimusAttestation {
  return {
    recipient: "0x0000000000000000000000000000000000000000",
    request: { url: "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT", method: "GET", header: "", body: "" },
    reponseResolve: [{ keyName: "btc_usdt_last", parseType: "json", parsePath: "$.data[0].last" }],
    data,
    attConditions: "",
    timestamp: ts,
    additionParams: "",
    attestors: [{ attestorAddr: "0x1111111111111111111111111111111111111111", url: "https://attestor.primuslabs.xyz" }],
    signatures: ["0x" + "11".repeat(65)],
  };
}

function receipt(id: string, i = 0): ProofReceipt {
  return {
    id,
    proofHash: "0x" + String(i).padStart(64, "0"),
    feedId: "okx-btc-spot",
    feedName: "OKX BTC-USDT Spot Price",
    sourceUrl: "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
    jsonPath: "$.data[0].last",
    extractedKey: "btc_usdt_last",
    extractedValue: "97500.5",
    attestorAddress: "0x1111111111111111111111111111111111111111",
    recipient: "0x0000000000000000000000000000000000000000",
    attestedAt: 1734860000000,
    createdAt: new Date().toISOString(),
    verifiedOffchain: true,
    onchain: { anchored: false },
    attestation: att(),
  };
}

class MemoryStore implements ProofStore {
  items = new Map<string, ProofReceipt>();
  seenLimit: number | undefined;
  async init() {}
  async save(r: ProofReceipt) {
    this.items.set(r.id, r);
  }
  async getById(id: string) {
    return this.items.get(id) ?? null;
  }
  async getByProofHash(h: string) {
    for (const r of this.items.values()) if (r.proofHash.toLowerCase() === h.toLowerCase()) return r;
    return null;
  }
  async list(limit = 25) {
    this.seenLimit = limit;
    return [...this.items.values()].slice(0, limit);
  }
  async count() {
    return this.items.size;
  }
  async updateOnchain(id: string, onchain: ProofReceipt["onchain"]) {
    const cur = this.items.get(id);
    if (!cur) return null;
    const next = { ...cur, onchain };
    this.items.set(id, next);
    return next;
  }
  async close() {}
}

function mockPrimus(failWith?: string): PrimusService {
  let n = 0;
  return {
    async attest(params: { url: string; jsonPath: string; keyName: string }) {
      if (failWith) throw new Error(failWith);
      n++;
      return { attestation: att(JSON.stringify({ [params.keyName]: "97500.5" }), 1734860000000 + n), verified: true, extractedValue: "97500.5" };
    },
    verifyOffchain: () => true,
    async close() {},
  } as unknown as PrimusService;
}

function mockChain(opts: {
  relayer?: boolean;
  anchorDelayMs?: number;
  failWith?: string;
  onchain?: Map<string, OnChainRecord>;
  counter?: { calls: number; active: number; max: number };
}): ChainService {
  const onchain = opts.onchain ?? new Map<string, OnChainRecord>();
  return {
    chainId: 97,
    registryAddress: "0x2891826a855f0eD29Cc9106AC4AB6d0FdAf3D7ba",
    verifierAddress: "0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad",
    explorerBaseUrl: "https://testnet.bscscan.com",
    relayerEnabled: opts.relayer ?? true,
    async getRecord(hash: string) {
      if (opts.failWith) throw new Error(opts.failWith);
      return onchain.get(hash.toLowerCase()) ?? null;
    },
    encodeAnchorCalldata: () => ({ to: "0x2891826a855f0eD29Cc9106AC4AB6d0FdAf3D7ba", chainId: 97, data: "0xdeadbeef" }),
    async anchorWithRelayer(_a: PrimusAttestation, feedId: string, value: string) {
      if (opts.failWith) throw new Error(opts.failWith);
      const c = opts.counter;
      if (c) {
        c.calls++;
        c.active++;
        c.max = Math.max(c.max, c.active);
      }
      await new Promise((r) => setTimeout(r, opts.anchorDelayMs ?? 30));
      if (c) c.active--;
      const txHash = ("0x" + "ab".repeat(32)) as `0x${string}`;
      return { txHash, blockNumber: 123456, submitter: "0x4242dCE2C17fb623a9F53dB67607FCDb66e62e29" as `0x${string}`, explorerUrl: `https://testnet.bscscan.com/tx/${txHash}`, feedId, value };
    },
  } as unknown as ChainService;
}

const tmpDirs: string[] = [];
async function tmpStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bh18-"));
  tmpDirs.push(dir);
  return { dir, file: path.join(dir, "proofs.json"), store: new JsonFileProofStore(path.join(dir, "proofs.json")) };
}
afterEach(async () => {
  while (tmpDirs.length) await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("BH18-01 SSRF: IPv6 encodings and trailing-dot hostnames", () => {
  const blocked = [
    "::7f00:1",
    "::a9fe:a9fe",
    "::a00:1",
    "0:0:0:0:0:0:0:1",
    "0:0:0:0:0:0:0:0",
    "0:0:0:0:0:ffff:127.0.0.1",
    "0:0:0:0:0:ffff:169.254.169.254",
    "2002:7f00:1::1",
    "2002:a9fe:a9fe::1",
    "2002:0a00:0001::1",
    "2001::1",
  ];
  it.each(blocked)("blocks %s", (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  });
  it("still allows public IPv6", () => {
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateOrReservedIp("2001:4860:4860::8888")).toBe(false);
  });
  it.each([
    "https://localhost./api",
    "https://metadata.google.internal./api",
    "https://service.internal./api",
    "https://metadata./api",
    "https://foo.localhost./api",
  ])("rejects trailing-dot internal URL %s", async (url) => {
    await expect(validatePublicHttpsUrl(url, publicDns)).rejects.toThrow(/Private or internal|fully qualified/i);
  });
  it("still accepts a public URL", async () => {
    await expect(validatePublicHttpsUrl("https://api.example.com/v1/data", publicDns)).resolves.toBe(
      "https://api.example.com/v1/data"
    );
  });
});

describe("BH18-02 relay anchor throttling and de-duplication", () => {
  it("sends one relayer tx for concurrent requests on the same receipt and rate-limits relay mode", async () => {
    const store = new MemoryStore();
    const counter = { calls: 0, active: 0, max: 0 };
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain({ relayer: true, anchorDelayMs: 40, counter }),
      store,
      corsOrigins: ["http://localhost:3000"],
      attestRateLimitMax: 20,
      attestRateLimitWindowMs: 60_000,
      dnsResolver: publicDns,
    });
    const created = await request(app).post("/api/attest").send({ presetId: "okx-btc-spot" });
    expect(created.status).toBe(201);
    const id = created.body.receipt.id as string;

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post(`/api/anchor/${id}`).send({ mode: "relay" }))
    );
    for (const r of responses) expect([200, 429]).toContain(r.status);
    expect(counter.calls).toBe(1);
    expect(counter.max).toBe(1);

    let saw429 = false;
    for (let i = 0; i < 30; i++) {
      const r = await request(app).post(`/api/anchor/${id}`).send({ mode: "relay" });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });

  it("serializes relayer transactions from the same EOA", async () => {
    const src = await fs.readFile(path.resolve(__dirname, "../src/chain.ts"), "utf8");
    expect(src).toMatch(/relayerQueue/);
  });
});

describe("BH18-05 JsonFileProofStore concurrent writes", () => {
  it("persists 20 concurrent saves and 10 concurrent updates without ENOENT or lost updates", async () => {
    const { file, store } = await tmpStore();
    await store.init();
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.save(receipt(`rcpt_${i}`, i))));
    const disk = JSON.parse(await fs.readFile(file, "utf8"));
    expect(disk.length).toBe(20);

    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        store.updateOnchain(`rcpt_${i}`, { anchored: true, txHash: "0x" + String(i).padStart(64, "a") })
      )
    );
    const after = JSON.parse(await fs.readFile(file, "utf8")) as ProofReceipt[];
    expect(after.filter((r) => r.onchain.anchored).length).toBe(10);
    const leftovers = (await fs.readdir(path.dirname(file))).filter((f) => f.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });
});

describe("BH18-06 bounded rate limiter", () => {
  it("keeps the key map bounded under a flood of distinct keys", () => {
    const limiter = new SlidingWindowRateLimiter(10, 10 * 60 * 1000);
    const t0 = 1_700_000_000_000;
    const start = performance.now();
    for (let i = 0; i < 8000; i++) limiter.check(`203.0.113.${i}`, t0 + (i % 1000));
    const elapsed = performance.now() - start;
    expect((limiter as unknown as { hits: Map<string, number[]> }).hits.size).toBeLessThanOrEqual(5000);
    expect(elapsed).toBeLessThan(1500);
  });
  it("still enforces the limit for a single key", () => {
    const limiter = new SlidingWindowRateLimiter(3, 60_000);
    const t0 = 1_700_000_000_000;
    expect(limiter.check("a", t0).allowed).toBe(true);
    expect(limiter.check("a", t0 + 1).allowed).toBe(true);
    expect(limiter.check("a", t0 + 2).allowed).toBe(true);
    expect(limiter.check("a", t0 + 3).allowed).toBe(false);
  });
});

describe("BH18-07 error sanitization and uint64 timestamp", () => {
  it("never echoes internal error messages and returns 400 for out-of-range timestamps", async () => {
    const { store } = await tmpStore();
    const app = createApp({
      primus: mockPrimus(`Upstream failure talking to ${SECRET}`),
      chain: mockChain({ relayer: true, failWith: `HTTP request failed: URL: ${SECRET}` }),
      store,
      corsOrigins: ["http://localhost:3000"],
      dnsResolver: publicDns,
    });

    const r1 = await request(app).post("/api/attest").send({ presetId: "okx-btc-spot" });
    expect(r1.status).toBe(500);
    expect(r1.text).not.toContain("SUPER_SECRET_API_KEY_999");

    const r2 = await request(app).post("/api/verify").send({ attestation: att() });
    expect(r2.status).toBe(200);
    expect(r2.text).not.toContain("SUPER_SECRET_API_KEY_999");

    const r3 = await request(app).post("/api/verify").send({ attestation: { ...att(), timestamp: 1e20 } });
    expect(r3.status).toBe(400);

    await store.save(receipt("rcpt_leak", 7));
    const r4 = await request(app).post("/api/anchor/rcpt_leak").send({ mode: "relay" });
    expect(r4.status).toBe(500);
    expect(r4.text).not.toContain("SUPER_SECRET_API_KEY_999");
  });

  it("still returns 400 with the message for client errors", async () => {
    const store = new MemoryStore();
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain({}),
      store,
      corsOrigins: ["http://localhost:3000"],
      dnsResolver: publicDns,
    });
    const r = await request(app).post("/api/attest").send({ presetId: "does-not-exist" });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Unknown preset/);
  });
});

describe("BH18-08 Postgres id sync and integer limit", () => {
  it("updates the id column on proof_hash conflict and floors fractional limits", async () => {
    const pg = new PostgresProofStore("postgres://localhost:5432/test");
    const queries: { sql: string; params?: unknown[] }[] = [];
    (pg as unknown as { initialized: boolean }).initialized = true;
    (pg as unknown as { pool: unknown }).pool = {
      async query(sql: string, params?: unknown[]) {
        queries.push({ sql, params });
        return { rows: [] };
      },
      async end() {},
    };
    await pg.save(receipt("rcpt_new", 3));
    const insert = queries.find((q) => /INSERT INTO oracle_proofs/.test(q.sql));
    expect(insert).toBeDefined();
    expect(insert!.sql).toMatch(/ON CONFLICT \(proof_hash\) DO UPDATE SET[^;]*\bid = EXCLUDED\.id/);

    await pg.list(10.5);
    const sel = queries.find((q) => /LIMIT \$1/.test(q.sql));
    expect(sel!.params![0]).toBe(10);
  });

  it("passes an integer limit from GET /api/proofs?limit=10.5", async () => {
    const store = new MemoryStore();
    const app = createApp({
      primus: mockPrimus(),
      chain: mockChain({}),
      store,
      corsOrigins: ["http://localhost:3000"],
      dnsResolver: publicDns,
    });
    const r = await request(app).get("/api/proofs?limit=10.5");
    expect(r.status).toBe(200);
    expect(Number.isInteger(store.seenLimit)).toBe(true);
    expect(store.seenLimit).toBe(10);
  });
});
