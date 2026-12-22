// BH18-09 regression: MCP tool calls must not hang forever when the oracle API accepts a connection but never responds.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/index.js");

function startMcp(env) {
  const child = spawn(process.execPath, [bin], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const pending = new Map();
  let nextId = 1;
  child.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        if (m.id !== undefined && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        }
      } catch {}
    }
  });
  const rpc = (method, params, timeoutMs) =>
    new Promise((resolve) => {
      const id = nextId++;
      const t = setTimeout(() => {
        pending.delete(id);
        resolve({ timeout: true });
      }, timeoutMs);
      pending.set(id, (m) => {
        clearTimeout(t);
        resolve(m);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params: {} }) + "\n");
  return {
    init: async () => {
      const r = await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } }, 8000);
      notify("notifications/initialized");
      return r;
    },
    call: (name, args, t) => rpc("tools/call", { name, arguments: args }, t),
    stop: () => child.kill("SIGKILL"),
  };
}

const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));

test("list_oracle_presets returns isError instead of hanging when the API never responds", async () => {
  const sockets = new Set();
  const srv = http.createServer(() => {});
  srv.on("connection", (s) => sockets.add(s));
  const port = await listen(srv);
  const mcp = startMcp({ ORACLE_API_URL: `http://127.0.0.1:${port}`, ORACLE_API_TIMEOUT_MS: "1500" });
  try {
    await mcp.init();
    const r = await mcp.call("list_oracle_presets", {}, 6000);
    assert.ok(!r.timeout, "tool call hung >6s with no response from API");
    assert.equal(r.result?.isError, true, "expected structured isError result");
  } finally {
    mcp.stop();
    for (const s of sockets) s.destroy();
    srv.close();
  }
});

test("normal fast responses still succeed", async () => {
  const srv = http.createServer((_q, s) => {
    s.setHeader("content-type", "application/json");
    s.end(JSON.stringify({ presets: [] }));
  });
  const port = await listen(srv);
  const mcp = startMcp({ ORACLE_API_URL: `http://127.0.0.1:${port}` });
  try {
    await mcp.init();
    const r = await mcp.call("list_oracle_presets", {}, 5000);
    assert.equal(r.result?.isError ?? false, false);
  } finally {
    mcp.stop();
    srv.close();
  }
});
