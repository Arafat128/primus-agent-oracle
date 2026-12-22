import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { LivePrimusService } from "./primus.js";
import { EvmChainService } from "./chain.js";
import { JsonFileProofStore, PostgresProofStore } from "./store.js";

async function main() {
  const config = loadConfig();

  const store = config.databaseUrl
    ? new PostgresProofStore(config.databaseUrl)
    : new JsonFileProofStore(config.dataFilePath);
  await store.init();

  const primus = new LivePrimusService(config.primusAppId, config.primusAppSecret);
  const chain = new EvmChainService({
    chainId: config.chainId,
    rpcUrl: config.rpcUrl,
    registryAddress: config.registryAddress,
    verifierAddress: config.primusVerifierAddress,
    explorerBaseUrl: config.explorerBaseUrl,
    relayerPrivateKey: config.relayerPrivateKey,
  });

  const app = createApp({
    primus,
    chain,
    store,
    corsOrigins: config.corsOrigins,
    trustProxy: config.trustProxy,
    attestRateLimitMax: config.attestRateLimitMax,
    attestRateLimitWindowMs: config.attestRateLimitWindowMs,
  });

  const server = app.listen(config.port, config.host, () => {
    console.log(
      `[primus-agent-oracle] listening on http://${config.host}:${config.port} (chain=${config.chainId}, registry=${config.registryAddress}, relayer=${chain.relayerEnabled})`
    );
  });

  const shutdown = async () => {
    server.close();
    await primus.close();
    await store.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[primus-agent-oracle] fatal startup error:", err);
  process.exit(1);
});
