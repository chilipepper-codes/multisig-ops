// The owner's check before any emergency command (docs/runbook.md, "Every
// session"): the key version each wallet is pinned to, read as the signer
// reads it, gives that wallet's address. A wallet started again in a second
// crypto key is the case the commands got wrong.

import { describe, expect, it } from "vitest";
import { checkPinnedKeys, NotTheWalletsKey, pinnedKeys } from "../scripts/pinned-key.js";
import { ANVIL_ADDRESS_0, ANVIL_ADDRESS_1, ANVIL_KEY_0, ANVIL_KEY_1 } from "./support/anvil.js";
import { FakeKey } from "./support/fake-key.js";
import { testConfigJson } from "./support/harness.js";

const FIRST_KEY = "projects/signer-test-project/locations/europe-west1/keyRings/signer/cryptoKeys/trading/cryptoKeyVersions/1";
const SECOND_KEY = "projects/signer-test-project/locations/europe-west1/keyRings/signer/cryptoKeys/trading-2/cryptoKeyVersions/3";

type Json = Record<string, unknown>;

/** The test configuration with its wallet pinned as given, plus an account still being created. */
function config(pin: { address: string; kmsKeyVersion: string }): Json {
  const json = testConfigJson();
  const [trading] = json.accounts as [Json];
  json.accounts = [
    { ...trading, ...pin },
    { id: "next", kind: "trading-wallet", chains: trading.chains, kmsCryptoKey: FIRST_KEY.replace(/\/cryptoKeys\/.*$/, "/cryptoKeys/next") },
  ];
  return json;
}

/** What KMS holds: the wallet's key in the second crypto key, another key left in the first. */
const kms = (keyVersion: string) => new FakeKey(keyVersion === SECOND_KEY ? ANVIL_KEY_0 : ANVIL_KEY_1);

describe("the pinned key", () => {
  it("is read from the configuration as the signer reads it: the accounts that have a key, and no other", () => {
    expect(pinnedKeys(config({ address: ANVIL_ADDRESS_0, kmsKeyVersion: SECOND_KEY }))).toEqual([
      { account: "trading", keyVersion: SECOND_KEY, address: ANVIL_ADDRESS_0 },
    ]);
  });

  it("is refused with the configuration, when the configuration is not one the signer would start with", () => {
    expect(() => pinnedKeys({ ...config({ address: ANVIL_ADDRESS_0, kmsKeyVersion: SECOND_KEY }), instance: undefined })).toThrow();
  });

  it("passes when the version gives the wallet's address, in whichever crypto key the wallet is", async () => {
    const pinned = pinnedKeys(config({ address: ANVIL_ADDRESS_0, kmsKeyVersion: SECOND_KEY }));
    expect(await checkPinnedKeys(pinned, kms)).toEqual([`trading: ${SECOND_KEY} gives ${ANVIL_ADDRESS_0}, the address the configuration pins`]);
  });

  it("fails, naming both addresses, when the wallet's address is pinned beside a key version that is not its own", async () => {
    const pinned = pinnedKeys(config({ address: ANVIL_ADDRESS_0, kmsKeyVersion: FIRST_KEY }));
    const failure = await checkPinnedKeys(pinned, kms).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NotTheWalletsKey);
    expect((failure as Error).message).toBe(`trading: ${FIRST_KEY} gives ${ANVIL_ADDRESS_1}, not the pinned address ${ANVIL_ADDRESS_0}`);
  });

  it("asks each key version for its public key and nothing else", async () => {
    const keys: FakeKey[] = [];
    await checkPinnedKeys(pinnedKeys(config({ address: ANVIL_ADDRESS_0, kmsKeyVersion: SECOND_KEY })), (keyVersion) => {
      const key = kms(keyVersion);
      keys.push(key);
      return key;
    });
    expect(keys.map((key) => key.signCalls)).toEqual([0]);
  });
});
