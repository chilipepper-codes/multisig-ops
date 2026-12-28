// The process entry point on Cloud Run: reads the environment, wires the real
// parts, and listens. Everything it calls is tested; this file only connects
// them (and is left out of the coverage count for that reason).
//
// Environment:
//   SIGNER_CONFIG                  path of the instance's configuration file
//   PORT                           set by Cloud Run
//   SIGNER_NODE_ENDPOINT_<chainId> each configured chain's node endpoint, which
//                                  the deployment fills from the secret the
//                                  configuration names; never logged

import { readFileSync } from "node:fs";
import { GoogleCertsFetcher, GoogleIdTokenCheck } from "./auth/google-id-token.js";
import { JsonRpcChainCaller } from "./chain/chain-caller.js";
import { JsonRpcNonceReader } from "./chain/nonce-reader.js";
import { JsonRpcReceiptReader } from "./chain/receipt-reader.js";
import { parseConfig } from "./config.js";
import { MetadataServerToken } from "./google/access-token.js";
import { KmsRestKey } from "./kms/kms-rest.js";
import { KmsRestCreation } from "./kms/kms-rest-creation.js";
import { FirestoreStore } from "./ledger/firestore-store.js";
import { stdoutLogger } from "./log.js";
import { start } from "./start.js";

async function main(): Promise<void> {
  const configPath = process.env.SIGNER_CONFIG;
  if (configPath === undefined) throw new Error("SIGNER_CONFIG is not set");
  const config = parseConfig(JSON.parse(readFileSync(configPath, "utf8")));

  const endpoints = new Map<number, string>();
  const accounts = [...config.accounts, ...config.accountsBeingCreated];
  for (const chainId of new Set(accounts.flatMap((account) => account.chains.map((chain) => chain.chainId)))) {
    const endpoint = process.env[`SIGNER_NODE_ENDPOINT_${chainId}`];
    if (endpoint === undefined || !endpoint.startsWith("https://")) {
      throw new Error(`SIGNER_NODE_ENDPOINT_${chainId} is not set to an https URL`);
    }
    endpoints.set(chainId, endpoint);
  }

  const fetchFn = (url: string, init: RequestInit) => fetch(url, init);
  const tokens = new MetadataServerToken(fetchFn);
  const { server } = await start({
    config,
    keyFor: (account) => new KmsRestKey(account.kmsKeyVersion, tokens, fetchFn),
    creationKmsFor: (account) => new KmsRestCreation(account.kmsCryptoKey, tokens, fetchFn),
    ledgerStore: new FirestoreStore(config.firestore.project, config.firestore.database, tokens, fetchFn),
    chainNonces: new JsonRpcNonceReader(endpoints, fetchFn),
    chainCaller: new JsonRpcChainCaller(endpoints, fetchFn),
    chainReceipts: new JsonRpcReceiptReader(endpoints, fetchFn),
    callers: new GoogleIdTokenCheck(config.audience, config.callers, new GoogleCertsFetcher(fetchFn)),
    logger: stdoutLogger,
  });
  server.listen(Number(process.env.PORT ?? "8080"));
}

main().catch((error: unknown) => {
  stdoutLogger.warn("start-refused", { error: error instanceof Error ? error.message : "unknown" });
  process.exitCode = 1;
});
