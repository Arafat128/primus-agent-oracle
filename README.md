# Primus Agent Oracle

Proof-Carrying AI Agent Oracle powered by **Primus zkTLS**, **BSC Testnet**, and the **Model Context Protocol (MCP)**.

Turn any public HTTPS JSON API call into a cryptographically verifiable attestation, verify Primus signatures off-chain, anchor immutable oracle records on-chain in `AgentOracleRegistry`, and expose the entire flow to autonomous AI agents over stdio MCP.

## Architecture

- **`contracts/` (Foundry / Solidity 0.8.24):**
  - `AgentOracleRegistry.sol` verifies attestations against the official Primus `IPrimusZKTLS` verifier contract on BSC Testnet (`0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad`), binds `feedId` to the attested URL, binds `extractedValue` to the requested JSON key, computes a deterministic `proofHash` that includes the derived feed label, prevents replay attacks, and stores immutable `OracleRecord` entries.
  - Previously deployed on **BSC Testnet (Chain ID 97)** at `0x2891826a855f0eD29Cc9106AC4AB6d0FdAf3D7ba`. The feed-binding and extracted-value checks change contract bytecode and `computeProofHash`, so a **new registry deployment is required** before the updated backend can anchor proofs.
- **`server/` (Express + TypeScript + `@primuslabs/zktls-core-sdk` + `viem`):**
  - Curated zero-API-key presets (OKX BTC/ETH/SOL spot prices, GitHub repo stars) plus custom public HTTPS JSON endpoints. Preset `feedId` values are derived from the attested URL and must match the selected preset.
  - Pre-flight SSRF filter (HTTPS-only, port 443 only, IP-literal rejection, DNS resolution check blocking loopback/RFC1918/CGNAT/link-local/metadata/IPv6-ULA), preset hostname pinning, strict JSONPath validation, per-IP sliding-window rate limiting, Helmet security headers, and strict CORS allowlist.
  - Residual SSRF risk: the DNS check runs before Primus proxyTLS fetches the URL, and Primus re-resolves the hostname. A DNS-rebinding attacker can return a public IP during the pre-flight check and a private IP at fetch time. This guard is best-effort, not SSRF-proof.
  - When deployed on Render, set `TRUST_PROXY=1` so `/api/attest` and `/api/anchor/:id` rate limits key off the connecting client IP rather than the reverse-proxy address.
  - Supports both browser-wallet calldata submission and optional gasless testnet relay anchoring.
- **`mcp/` (`@modelcontextprotocol/sdk` stdio server):**
  - Exposes 4 tools to Cursor, Claude Desktop, or any MCP-compatible agent:
    - `list_oracle_presets`
    - `attest_api_data`
    - `verify_attestation`
    - `get_onchain_proof`
- **`web/` (Next.js App Router + TypeScript + Tailwind CSS):**
  - Live zkTLS Proof Playground, Independent Proof Verifier, Live Verified Proof Feed, shareable receipt pages (`/proof/[id]`), and copy-pasteable MCP configuration.

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and provide your Primus DevHub `PRIMUS_APP_ID` and `PRIMUS_APP_SECRET`.

### 3. Run Locally

```bash
# Start backend API (default http://127.0.0.1:8788)
npm run dev:server

# Start web UI (default http://localhost:3000)
npm run dev:web
```

### 4. Build & Test

```bash
# Smart contract tests
cd contracts && forge test

# Backend unit & SSRF security tests
npm run test:server

# Build server, MCP, and web
npm run build
```

## MCP Configuration

```json
{
  "mcpServers": {
    "primus-agent-oracle": {
      "command": "node",
      "args": ["mcp/dist/index.js"],
      "env": {
        "ORACLE_API_URL": "http://127.0.0.1:8788"
      }
    }
  }
}
```

## License

MIT © 2026 Arafat Rahman (Perseus)
