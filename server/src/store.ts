import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import type { ProofReceipt } from "./types.js";

export interface ProofStore {
  init(): Promise<void>;
  save(receipt: ProofReceipt): Promise<void>;
  getById(id: string): Promise<ProofReceipt | null>;
  getByProofHash(proofHash: string): Promise<ProofReceipt | null>;
  list(limit?: number): Promise<ProofReceipt[]>;
  count(): Promise<number>;
  updateOnchain(id: string, onchain: ProofReceipt["onchain"]): Promise<ProofReceipt | null>;
  close(): Promise<void>;
}

export class JsonFileProofStore implements ProofStore {
  private readonly filePath: string;
  private items: ProofReceipt[] = [];
  private loaded = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.items = parsed;
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
      this.items = [];
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    const snapshot = JSON.stringify(this.items, null, 2);
    const job = this.writeQueue.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmpPath, snapshot, "utf8");
        await fs.rename(tmpPath, this.filePath);
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => undefined);
        throw err;
      }
    });
    this.writeQueue = job.catch(() => undefined);
    await job;
  }

  async save(receipt: ProofReceipt): Promise<void> {
    await this.init();
    const idx = this.items.findIndex((p) => p.id === receipt.id || p.proofHash === receipt.proofHash);
    if (idx >= 0) {
      this.items[idx] = receipt;
    } else {
      this.items.unshift(receipt);
      if (this.items.length > 500) {
        this.items = this.items.slice(0, 500);
      }
    }
    await this.persist();
  }

  async getById(id: string): Promise<ProofReceipt | null> {
    await this.init();
    return this.items.find((p) => p.id === id) ?? null;
  }

  async getByProofHash(proofHash: string): Promise<ProofReceipt | null> {
    await this.init();
    return this.items.find((p) => p.proofHash.toLowerCase() === proofHash.toLowerCase()) ?? null;
  }

  async list(limit = 30): Promise<ProofReceipt[]> {
    await this.init();
    return this.items.slice(0, Math.max(1, Math.min(100, limit)));
  }

  async count(): Promise<number> {
    await this.init();
    return this.items.length;
  }

  async updateOnchain(id: string, onchain: ProofReceipt["onchain"]): Promise<ProofReceipt | null> {
    await this.init();
    const idx = this.items.findIndex((p) => p.id === id);
    if (idx < 0) return null;
    this.items[idx] = { ...this.items[idx], onchain };
    await this.persist();
    return this.items[idx];
  }

  async close(): Promise<void> {
    // no-op
  }
}

export class PostgresProofStore implements ProofStore {
  private readonly pool: pg.Pool;
  private initialized = false;

  constructor(databaseUrl: string) {
    this.pool = new pg.Pool({
      connectionString: databaseUrl,
      ssl: databaseUrl.includes("localhost") ? undefined : { rejectUnauthorized: false },
      max: 5,
    });
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS oracle_proofs (
        id TEXT PRIMARY KEY,
        proof_hash TEXT UNIQUE NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        payload JSONB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_oracle_proofs_created_at ON oracle_proofs (created_at DESC);
    `);
    this.initialized = true;
  }

  async save(receipt: ProofReceipt): Promise<void> {
    await this.init();
    await this.pool.query(
      `INSERT INTO oracle_proofs (id, proof_hash, created_at, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (proof_hash) DO UPDATE SET id = EXCLUDED.id, created_at = EXCLUDED.created_at, payload = EXCLUDED.payload`,
      [receipt.id, receipt.proofHash, receipt.createdAt, JSON.stringify(receipt)]
    );
  }

  async getById(id: string): Promise<ProofReceipt | null> {
    await this.init();
    const res = await this.pool.query("SELECT payload FROM oracle_proofs WHERE id = $1", [id]);
    return (res.rows[0]?.payload as ProofReceipt) ?? null;
  }

  async getByProofHash(proofHash: string): Promise<ProofReceipt | null> {
    await this.init();
    const res = await this.pool.query("SELECT payload FROM oracle_proofs WHERE LOWER(proof_hash) = LOWER($1)", [proofHash]);
    return (res.rows[0]?.payload as ProofReceipt) ?? null;
  }

  async list(limit = 30): Promise<ProofReceipt[]> {
    await this.init();
    const capped = Math.max(1, Math.min(100, Math.floor(limit)));
    const res = await this.pool.query("SELECT payload FROM oracle_proofs ORDER BY created_at DESC LIMIT $1", [capped]);
    return res.rows.map((r) => r.payload as ProofReceipt);
  }

  async count(): Promise<number> {
    await this.init();
    const res = await this.pool.query("SELECT COUNT(*)::int AS cnt FROM oracle_proofs");
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async updateOnchain(id: string, onchain: ProofReceipt["onchain"]): Promise<ProofReceipt | null> {
    const existing = await this.getById(id);
    if (!existing) return null;
    const updated: ProofReceipt = { ...existing, onchain };
    await this.pool.query("UPDATE oracle_proofs SET payload = $2::jsonb WHERE id = $1", [id, JSON.stringify(updated)]);
    return updated;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
