import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverBin = path.resolve(__dirname, "../dist/index.js");
const apiUrl = process.env.ORACLE_API_URL || "http://127.0.0.1:8788";

const child = spawn(process.execPath, [serverBin], {
  env: { ...process.env, ORACLE_API_URL: apiUrl },
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
const pending = new Map();

child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let idx;
  while ((idx = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  }
});

let stderrLog = "";
child.stderr.on("data", (c) => {
  stderrLog += c.toString("utf8");
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`MCP RPC timeout for ${method}. stderr: ${stderrLog}`));
    }, 15000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function notify(method, params = {}) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

try {
  // 1. initialize
  const initRes = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "mcp-e2e-test", version: "1.0.0" },
  });
  assert.ok(initRes.result?.serverInfo?.name === "primus-agent-oracle", "Expected serverInfo.name");
  notify("notifications/initialized");

  // 2. tools/list
  const listRes = await rpc("tools/list", {});
  const toolNames = (listRes.result?.tools || []).map((t) => t.name).sort();
  assert.deepEqual(toolNames, [
    "attest_api_data",
    "get_onchain_proof",
    "list_oracle_presets",
    "verify_attestation",
  ]);
  console.log("MCP tools/list OK:", toolNames.join(", "));

  // 3. tools/call -> list_oracle_presets
  const presetsRes = await rpc("tools/call", {
    name: "list_oracle_presets",
    arguments: {},
  });
  const presets = JSON.parse(presetsRes.result.content[0].text);
  assert.ok(Array.isArray(presets) && presets.length === 5, "Expected 5 presets");
  console.log("MCP list_oracle_presets OK:", presets.length, "presets");

  // 4. tools/call -> get_onchain_proof (list latest)
  const proofsRes = await rpc("tools/call", {
    name: "get_onchain_proof",
    arguments: { limit: 5 },
  });
  const proofsData = JSON.parse(proofsRes.result.content[0].text);
  assert.ok(Array.isArray(proofsData.proofs), "Expected proofs array");
  console.log("MCP get_onchain_proof OK:", proofsData.proofs.length, "proofs");

  // 5. If at least one real proof exists, verify it via verify_attestation
  if (proofsData.proofs.length > 0) {
    const latest = proofsData.proofs[0];
    const verifyRes = await rpc("tools/call", {
      name: "verify_attestation",
      arguments: { attestation: latest.attestation },
    });
    const verifyData = JSON.parse(verifyRes.result.content[0].text);
    assert.equal(verifyData.verifiedOffchain, true, "Expected real proof to verify off-chain");
    assert.equal(verifyData.proofHash, latest.proofHash, "Expected proofHash match");
    console.log("MCP verify_attestation OK:", {
      verifiedOffchain: verifyData.verifiedOffchain,
      anchored: verifyData.onchain?.anchored,
      proofHash: verifyData.proofHash,
    });
  }

  console.log("ALL MCP E2E CHECKS PASSED");
} finally {
  child.kill("SIGTERM");
}
