# Primus Agent Oracle

Proof-Carrying AI Agent Oracle powered by **Primus zkTLS**, **BSC Testnet**, and the **Model Context Protocol (MCP)**.

Turn any public HTTPS JSON API call into a cryptographically verifiable attestation, verify Primus signatures off-chain, anchor immutable oracle records on-chain in `AgentOracleRegistry`, and expose the entire flow to autonomous AI agents over stdio MCP.

## Architecture

- **`contracts/` (Foundry / Solidity 0.8.24):**
  - `AgentOracleRegistry.sol` verifies attestations against the official Primus `IPrimusZKTLS` verifier contract on BSC Testnet (`0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad`), computes a deterministic `proofHash`, prevents replay attacks, and stores immutable `OracleRecord` entries.
  - Deployed on **BSC Testnet (Chain ID 97)**: `0x4CaEE2cEFe0653a9d0bB49576a4Ae56C5F79D0a6`
- **`server/` (Express + TypeScript + `@primuslabs/zktls-core-sdk` + `viem`):**
  - Curated zero-API-key presets (OKX BTC/ETH/SOL spot prices, GitHub repo stars) plus custom public HTTPS JSON endpoints.
  - Strict SSRF guard (HTTPS-only, port 443 only, IP-literal rejection, DNS resolution check blocking loopback/RFC1918/CGNAT/link-local/metadata/IPv6-ULA), strict JSONPath validation, per-IP sliding-window rate limiting, Helmet security headers, and strict CORS allowlist.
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
