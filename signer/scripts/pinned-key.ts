// Which key version each wallet is in, and that it is that wallet's
// (docs/runbook.md, "Every session" and "Freeze").
//
// The emergency commands act on one key version. Typed from memory it can be
// the wrong one: a wallet started again in a second crypto key is not in the
// first. This reads the signer's configuration as the signer does, asks KMS
// for the public key of the version each account pins, with the owner's own
// token, and compares the address that key gives with the one pinned. It
// signs nothing and changes nothing.
//
//     BREAK_GLASS_ACCESS_TOKEN="$(gcloud auth print-access-token)" \
//       node dist/tools/scripts/pinned-key.js --config config/live.json
//
// One line per account. Exits with an error, naming the account, when a key
// version does not give its wallet's address.

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseConfig } from "../src/config.js";
import type { Fetch } from "../src/google/http.js";
import { KmsRestKey } from "../src/kms/kms-rest.js";
import { addressOfPublicKey, parseSecp256k1Pem } from "../src/kms/public-key.js";
import type { SigningKey } from "../src/kms/signing-key.js";
import { takeAccessToken } from "./break-glass.js";

export class NotTheWalletsKey extends Error {}

export interface PinnedKey {
  readonly account: string;
  readonly keyVersion: string;
  readonly address: string;
}

/** The accounts that have a key, as the signer's configuration pins them. One being created has none. */
export function pinnedKeys(configJson: unknown): PinnedKey[] {
  return parseConfig(configJson).accounts.map(({ id, kmsKeyVersion, address }) => ({ account: id, keyVersion: kmsKeyVersion, address }));
}

/** One line per account, or NotTheWalletsKey for the first whose key version gives another address. */
export async function checkPinnedKeys(pinned: readonly PinnedKey[], keyFor: (keyVersion: string) => Pick<SigningKey, "publicKeyPem">): Promise<string[]> {
  const lines: string[] = [];
  for (const { account, keyVersion, address } of pinned) {
    const keyAddress = addressOfPublicKey(parseSecp256k1Pem(await keyFor(keyVersion).publicKeyPem()));
    if (keyAddress !== address) {
      throw new NotTheWalletsKey(`${account}: ${keyVersion} gives ${keyAddress}, not the pinned address ${address}`);
    }
    lines.push(`${account}: ${keyVersion} gives ${address}, the address the configuration pins`);
  }
  return lines;
}

async function main(): Promise<void> {
  const token = takeAccessToken(process.env);
  const { values } = parseArgs({ args: process.argv.slice(2), strict: true, allowPositionals: false, options: { config: { type: "string" } } });
  if (values.config === undefined) throw new Error("--config is required: the signer's configuration file, e.g. config/live.json");
  const pinned = pinnedKeys(JSON.parse(await readFile(values.config, "utf8")));
  if (pinned.length === 0) throw new Error("no account in this configuration has a key yet");
  const fetchFn: Fetch = (url, init) => fetch(url, init);
  const lines = await checkPinnedKeys(pinned, (keyVersion) => new KmsRestKey(keyVersion, { token: () => Promise.resolve(token) }, fetchFn));
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`pinned-key: ${error instanceof Error ? error.message : "failed"}\n`);
    process.exitCode = 1;
  });
}
