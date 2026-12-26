import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError, findAccount, findChain, parseConfig } from "../src/config.js";
import { ANVIL_ADDRESS_0, ANVIL_ADDRESS_1 } from "./support/anvil.js";
import { AERO_ROUTER, PERMIT2, REVOKE_ONLY_SPENDER, ROUTER, testConfigJson } from "./support/harness.js";

type Json = Record<string, unknown>;
const account = (config: Json): Json => (config.accounts as Json[])[0] as Json;
const chain = (config: Json): Json => (account(config).chains as Json[])[0] as Json;

describe("the example configuration of a test instance", () => {
  const example = JSON.parse(readFileSync(new URL("../config/test-instance.example.json", import.meta.url), "utf8")) as unknown;

  it("is valid, and uses anvil's well-known addresses", () => {
    const config = parseConfig(example);
    expect(config.accounts[0]?.address).toBe(ANVIL_ADDRESS_0);
    expect(config.accounts[0]?.chains.map((c) => c.destinations)).toEqual([[ANVIL_ADDRESS_1], [ANVIL_ADDRESS_1]]);
  });

  it("holds no secret: only the names of secrets", () => {
    const text = JSON.stringify(example);
    expect(text).not.toMatch(/https:\/\/(?!signer-test\.example\.run\.app)/);
    expect(text).not.toMatch(/key=|apikey|[?&]token=|bearer/i);
  });
});

describe("parseConfig", () => {
  it("reads the test configuration, with its amounts as integers", () => {
    const config = parseConfig(testConfigJson());
    expect(config.accounts[0]?.chains[0]?.tradeMaxFeePerGasWei).toBe(100_000_000_000n);
    expect(config.accounts[0]?.chains[0]?.tradeMaxGas).toBe(1_000_000n);
    expect(config.accounts[0]?.chains[0]?.wayOutMaxFeePerGasWei).toBe(1_000_000_000_000n);
    expect(config.accounts[0]?.chains[0]?.wayOutMaxGas).toBe(200_000n);
    expect(config.accounts[0]?.chains[0]?.revokeOnlySpenders).toEqual([REVOKE_ONLY_SPENDER]);
    const trading = findAccount(config, "trading");
    expect(trading?.id).toBe("trading");
    expect(findAccount(config, "other")).toBeUndefined();
    expect(trading === undefined ? undefined : findChain(trading, 1)).toBeUndefined();
  });

  const cases: [string, (config: Json) => void][] = [
    ["an unknown top-level field", (c) => { c.routers = []; }],
    ["a missing top-level field", (c) => { delete c.audience; }],
    ["an unknown account field", (c) => { account(c).budget = "1"; }],
    ["an unknown chain field", (c) => { chain(c).pools = []; }],
    ["a missing trading field", (c) => { delete chain(c).budget; }],
    ["a missing chain field", (c) => { delete chain(c).tradeMaxFeePerGasWei; }],
    ["no callers", (c) => { c.callers = []; }],
    ["a duplicate caller", (c) => { c.callers = ["a@b.iam.gserviceaccount.com", "a@b.iam.gserviceaccount.com"]; }],
    ["a caller that is not an email", (c) => { c.callers = ["engine"]; }],
    ["an audience that is not https", (c) => { c.audience = "http://signer.example"; }],
    ["no accounts", (c) => { c.accounts = []; }],
    ["accounts that are not a list", (c) => { c.accounts = {}; }],
    ["an account that is not an object", (c) => { c.accounts = ["trading"]; }],
    ["two accounts with one id", (c) => { c.accounts = [account(c), { ...account(c), address: ANVIL_ADDRESS_1 }]; }],
    ["two accounts with one address", (c) => { c.accounts = [account(c), { ...account(c), id: "other" }]; }],
    ["an unknown account kind", (c) => { account(c).kind = "safe-app-key"; }],
    ["an account id with capitals", (c) => { account(c).id = "Trading"; }],
    ["an address with a bad checksum", (c) => { account(c).address = "0xF39Fd6e51aad88F6F4ce6aB8827279cffFb92266"; }],
    ["a key version name that is not one", (c) => { account(c).kmsKeyVersion = "projects/x/keys/1"; }],
    ["no chains", (c) => { account(c).chains = []; }],
    ["a chain listed twice", (c) => { account(c).chains = [chain(c), chain(c)]; }],
    ["a chain id that is not an integer", (c) => { chain(c).chainId = "31337"; }],
    ["a destination listed twice", (c) => { chain(c).destinations = [ANVIL_ADDRESS_1, ANVIL_ADDRESS_1.toLowerCase()]; }],
    ["the wallet itself as a destination", (c) => { chain(c).destinations = [ANVIL_ADDRESS_0]; }],
    ["a fee ceiling of zero", (c) => { chain(c).tradeMaxFeePerGasWei = "0"; }],
    ["a fee ceiling as a number", (c) => { chain(c).tradeMaxFeePerGasWei = 100; }],
    ["no gas cap for trades", (c) => { delete chain(c).tradeMaxGas; }],
    ["a gas cap for trades below a plain transfer", (c) => { chain(c).tradeMaxGas = "20999"; }],
    ["no fee ceiling for ways out", (c) => { delete chain(c).wayOutMaxFeePerGasWei; }],
    ["no gas cap for ways out", (c) => { delete chain(c).wayOutMaxGas; }],
    ["a gas cap for ways out below a plain transfer", (c) => { chain(c).wayOutMaxGas = "20000"; }],
    ["a gas cap above 64 bits", (c) => { chain(c).wayOutMaxGas = (2n ** 64n).toString(); }],
    // A cancel must be able to replace a trade stuck at the trade's ceiling (+10%).
    ["a way out's fee ceiling under 110% of the trade's", (c) => { chain(c).wayOutMaxFeePerGasWei = "109999999999"; }],
    ["no revoke-only spenders", (c) => { delete chain(c).revokeOnlySpenders; }],
    ["revoke-only spenders that are not a list", (c) => { chain(c).revokeOnlySpenders = REVOKE_ONLY_SPENDER; }],
    ["a revoke-only spender that is not an address", (c) => { chain(c).revokeOnlySpenders = ["0x1234"]; }],
    ["the zero address as a revoke-only spender", (c) => { chain(c).revokeOnlySpenders = [`0x${"0".repeat(40)}`]; }],
    ["a revoke-only spender listed twice", (c) => { chain(c).revokeOnlySpenders = [REVOKE_ONLY_SPENDER, REVOKE_ONLY_SPENDER.toLowerCase()]; }],
    ["a listed universal router as a revoke-only spender", (c) => { chain(c).revokeOnlySpenders = [ROUTER]; }],
    ["a listed Aerodrome router as a revoke-only spender", (c) => { chain(c).revokeOnlySpenders = [AERO_ROUTER]; }],
    ["a listed router's Permit2 as a revoke-only spender", (c) => { chain(c).revokeOnlySpenders = [PERMIT2.toLowerCase()]; }],
    ["a secret name with a path", (c) => { chain(c).nodeEndpointSecret = "projects/x/secrets/y"; }],
    ["a Firestore database name that is not one", (c) => { (c.firestore as Json).database = "Default"; }],
  ];
  it.each(cases)("refuses %s", (_name, change) => {
    const config = testConfigJson();
    change(config);
    expect(() => parseConfig(config)).toThrow(ConfigError);
  });

  describe("an account being created", () => {
    const cryptoKey = "projects/signer-test-project/locations/europe-west1/keyRings/signer/cryptoKeys/new-wallet";
    const beingCreated = (c: Json, id = "new-wallet"): Json => ({ id, kind: "trading-wallet", kmsCryptoKey: cryptoKey, chains: account(c).chains });

    it("is read into its own list, never among the accounts that can sign", () => {
      const json = testConfigJson();
      (json.accounts as Json[]).push(beingCreated(json));
      const config = parseConfig(json);
      expect(config.accounts.map((a) => a.id)).toEqual(["trading"]);
      expect(config.accountsBeingCreated).toMatchObject([{ id: "new-wallet", kmsCryptoKey: cryptoKey }]);
      expect(findAccount(config, "new-wallet")).toBeUndefined();
    });

    it("may be the only account", () => {
      const json = testConfigJson();
      json.accounts = [beingCreated(json)];
      expect(parseConfig(json).accounts).toEqual([]);
    });

    const mixes: [string, (c: Json) => Json[]][] = [
      ["a crypto key and an address", (c) => [{ ...beingCreated(c), address: ANVIL_ADDRESS_1 }]],
      ["a crypto key and a key version", (c) => [{ ...beingCreated(c), kmsKeyVersion: `${cryptoKey}/cryptoKeyVersions/1` }]],
      ["all three", (c) => [{ ...account(c), kmsCryptoKey: cryptoKey }]],
      ["an address alone", (c) => [{ ...account(c), kmsKeyVersion: undefined }]],
      ["a key version and no address", (c) => [{ id: "x", kind: "trading-wallet", kmsKeyVersion: `${cryptoKey}/cryptoKeyVersions/1`, chains: account(c).chains }]],
      ["neither", (c) => [{ id: "x", kind: "trading-wallet", chains: account(c).chains }]],
      ["a crypto key with a version", (c) => [{ ...beingCreated(c), kmsCryptoKey: `${cryptoKey}/cryptoKeyVersions/1` }]],
      ["a crypto key whose name leaves no room for the import jobs'", (c) => [{ ...beingCreated(c), kmsCryptoKey: `${cryptoKey}${"x".repeat(50)}` }]],
      ["an unknown field", (c) => [{ ...beingCreated(c), importJob: "x" }]],
      ["an invalid chain", (c) => [{ ...beingCreated(c), chains: [] }]],
      ["the id of an account with a key", (c) => [account(c), beingCreated(c, "trading")]],
      ["the crypto key of another account being created", (c) => [beingCreated(c), beingCreated(c, "other")]],
      [
        "the crypto key of an account with a key",
        (c) => [account(c), { ...beingCreated(c), kmsCryptoKey: (account(c).kmsKeyVersion as string).split("/cryptoKeyVersions/")[0] }],
      ],
    ];
    it.each(mixes)("refuses %s", (_name, accounts) => {
      const json = testConfigJson();
      json.accounts = accounts(json);
      expect(() => parseConfig(json)).toThrow(ConfigError);
    });
  });

  it("refuses something that is not an object", () => {
    expect(() => parseConfig([])).toThrow(ConfigError);
    expect(() => parseConfig(null)).toThrow(/must be a JSON object/);
  });
});
