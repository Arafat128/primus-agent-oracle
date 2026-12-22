// BH18-04, 10, 11, 12, 13 regressions for the web UI (source-level checks; browser checks run separately).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(web, "..");
const read = (p) => fs.readFileSync(path.join(web, p), "utf8");

test("BH18-04 wallet anchor checks eth_chainId and waits for a successful receipt", () => {
  const src = read("src/components/Playground.tsx");
  assert.match(src, /method:\s*"eth_chainId"/);
  assert.match(src, /method:\s*"eth_getTransactionReceipt"/);
  assert.match(src, /txReceipt\.status !== "0x1"/);
  assert.ok(src.indexOf('method: "eth_chainId"') < src.indexOf('method: "eth_sendTransaction"'), "chain check must precede send");
  assert.ok(
    src.indexOf('method: "eth_getTransactionReceipt"') < src.indexOf("anchored: true"),
    "receipt check must precede marking anchored"
  );
});

test("BH18-10 MCP config points at the built local entry, not an unpublished npx package", () => {
  const src = read("src/components/McpSection.tsx");
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "mcp/package.json"), "utf8"));
  assert.doesNotMatch(src, /command:\s*"npx"/);
  assert.match(src, /command:\s*"node"/);
  assert.match(src, /args:\s*\["mcp\/dist\/index\.js"\]/);
  assert.equal(pkg.private, true);
});

test("BH18-11 receipt page reconciles wallet anchors with the registry via calldata mode", () => {
  const src = read("src/components/ProofDetailClient.tsx");
  assert.match(src, /anchorProof\(stored\.id,\s*"calldata"\)/);
  assert.match(src, /already_anchored/);
});

test("BH18-12 header nav links are root-relative so they work from /proof/[id]", () => {
  const src = read("src/components/Header.tsx");
  for (const id of ["playground", "verifier", "feed", "mcp"]) {
    assert.match(src, new RegExp(`href="/#${id}"`));
    assert.doesNotMatch(src, new RegExp(`href="#${id}"`));
  }
});

test("BH18-13 app ships an icon so /favicon.ico does not 404", () => {
  const icon = path.join(web, "src/app/icon.svg");
  assert.ok(fs.existsSync(icon));
  assert.match(fs.readFileSync(icon, "utf8"), /<svg/);
});
