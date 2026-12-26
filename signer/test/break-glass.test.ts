// The break-glass script (ADR-003 section 11) against the fake key and against
// KMS's documented responses: what it refuses, what it shows, that the key is
// asked only after the owner's word, and that the token goes nowhere else.

import { parseTransaction, recoverTransactionAddress, type TransactionSerialized } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  breakGlass,
  BreakGlassRefused,
  CONFIRMATION,
  describeRequest,
  readRequest,
  takeAccessToken,
  TOKEN_VARIABLE,
} from "../scripts/break-glass.js";
import { crc32c } from "../src/google/crc32c.js";
import { KmsRestKey } from "../src/kms/kms-rest.js";
import { SignatureNotRecoverable } from "../src/signing/sign-transaction.js";
import { InvalidInput } from "../src/strict-json.js";
import { asymmetricSignResponse, getPublicKeyResponse, KEY_VERSION } from "./fixtures/kms.js";
import { ANVIL_ADDRESS_0, ANVIL_ADDRESS_1, ANVIL_KEY_0, ANVIL_KEY_2 } from "./support/anvil.js";
import { FakeFetch, googleError, json } from "./support/fake-fetch.js";
import { FakeKey } from "./support/fake-key.js";

const TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const flags = {
  "key-version": KEY_VERSION,
  address: ANVIL_ADDRESS_0,
  "chain-id": "8453",
  nonce: "7",
  to: ANVIL_ADDRESS_1,
  "value-wei": "1000000000000000",
  gas: "21000",
  "max-fee-per-gas-wei": "50000000",
  "max-priority-fee-per-gas-wei": "1000000",
};

function argv(changes: Record<string, string | undefined> = {}): string[] {
  return Object.entries<string | undefined>({ ...flags, ...changes }).flatMap(([name, value]) => (value === undefined ? [] : [`--${name}`, value]));
}

/** The owner's side: what was shown, and an answer. */
function owner(answer: string, onAsk: () => void = () => undefined) {
  const shown: string[] = [];
  return {
    shown,
    show: (text: string) => void shown.push(text),
    ask: () => {
      onAsk();
      return Promise.resolve(answer);
    },
  };
}

describe("signing", () => {
  it("signs exactly the transaction asked, byte for byte what viem's account signing gives", async () => {
    const key = new FakeKey(ANVIL_KEY_0);
    const request = readRequest(argv());
    const signed = await breakGlass(request, { key, ...owner(CONFIRMATION) });
    expect(signed.raw).toBe(await privateKeyToAccount(ANVIL_KEY_0).signTransaction(request.transaction));
    expect(await recoverTransactionAddress({ serializedTransaction: signed.raw as TransactionSerialized })).toBe(ANVIL_ADDRESS_0);
    expect(parseTransaction(signed.raw)).toMatchObject({
      chainId: 8453,
      nonce: 7,
      to: ANVIL_ADDRESS_1.toLowerCase(),
      value: 10n ** 15n,
      gas: 21_000n,
      maxFeePerGas: 50_000_000n,
      maxPriorityFeePerGas: 1_000_000n,
    });
    expect(key.signCalls).toBe(1);
  });

  it("normalises a high S, which could not be broadcast", async () => {
    const key = new FakeKey(ANVIL_KEY_0);
    key.mode = "high-s";
    const request = readRequest(argv());
    const signed = await breakGlass(request, { key, ...owner(CONFIRMATION) });
    expect(signed.raw).toBe(await privateKeyToAccount(ANVIL_KEY_0).signTransaction(request.transaction));
  });

  it("shows the transaction before it asks, and asks the key only after the answer", async () => {
    const key = new FakeKey(ANVIL_KEY_0);
    const order: string[] = [];
    const person = owner(CONFIRMATION, () => order.push(`asked, ${person.shown.length} shown, ${key.signCalls} signed`));
    await breakGlass(readRequest(argv()), { key, ...person });
    expect(order).toEqual(["asked, 1 shown, 0 signed"]);
    expect(person.shown[0]).toContain(ANVIL_ADDRESS_1);
  });

  it.each(["", "y", "yes", "SIGN", " sign"])("does not ask the key when the owner types %j", async (answer) => {
    const key = new FakeKey(ANVIL_KEY_0);
    await expect(breakGlass(readRequest(argv()), { key, ...owner(answer) })).rejects.toThrow(BreakGlassRefused);
    expect(key.signCalls).toBe(0);
  });

  it("refuses a key that is not the wallet's before asking anything", async () => {
    const key = new FakeKey(ANVIL_KEY_2);
    const person = owner(CONFIRMATION);
    await expect(breakGlass(readRequest(argv()), { key, ...person })).rejects.toThrow(/not the wallet's address/);
    expect(key.signCalls).toBe(0);
    expect(person.shown).toEqual([]);
  });

  it("returns nothing when the signature does not recover to the wallet", async () => {
    const key = new FakeKey(ANVIL_KEY_0, ANVIL_KEY_2);
    key.mode = "another-key";
    await expect(breakGlass(readRequest(argv()), { key, ...owner(CONFIRMATION) })).rejects.toThrow(SignatureNotRecoverable);
  });
});

describe("what the owner reads", () => {
  it("says the amounts, the most it can cost, and that no rule applies", () => {
    const text = describeRequest(readRequest(argv()));
    expect(text).toContain("not checked by any of the signer's rules");
    expect(text).toContain("0.001 of the native coin");
    expect(text).toContain("1050000000000 wei (0.00000105 of the native coin)");
    expect(text).toContain("a plain transfer");
  });

  it("builds and spells out a token transfer", () => {
    const request = readRequest(argv({ to: TOKEN, "value-wei": "0", gas: "65000", "transfer-recipient": ANVIL_ADDRESS_1, "transfer-amount": "100000000" }));
    expect(request.transaction.data).toBe(
      "0xa9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c80000000000000000000000000000000000000000000000000000000005f5e100",
    );
    expect(describeRequest(request)).toContain(`token transfer(${ANVIL_ADDRESS_1}, 100000000)`);
  });

  it("does not present calldata with something behind a transfer as a transfer", () => {
    const { transaction } = readRequest(argv({ "transfer-recipient": ANVIL_ADDRESS_1, "transfer-amount": "1" }));
    const text = describeRequest(readRequest(argv({ data: `${transaction.data ?? "0x"}00` })));
    expect(text).toContain("UNKNOWN, 69 bytes");
    expect(text).not.toContain("token transfer");
  });
});

describe("the command line", () => {
  it.each(Object.keys(flags))("refuses a missing --%s", (name) => {
    expect(() => readRequest(argv({ [name]: undefined }))).toThrow(InvalidInput);
  });

  it.each([
    ["an address with a wrong checksum", { to: ANVIL_ADDRESS_1.replace("C", "c") }],
    ["a key without its version", { "key-version": KEY_VERSION.replace(/\/cryptoKeyVersions.*/, "") }],
    ["a priority fee above the fee", { "max-priority-fee-per-gas-wei": "50000001" }],
    ["gas under a plain transfer's", { gas: "20999" }],
    ["a hexadecimal amount", { "value-wei": "0x10" }],
    ["a nonce past what a number holds exactly", { nonce: "9007199254740993" }],
    ["chain id zero", { "chain-id": "0" }],
    ["half a byte of calldata", { data: "0xabc" }],
    ["calldata and a transfer together", { data: "0x", "transfer-recipient": ANVIL_ADDRESS_1, "transfer-amount": "1" }],
    ["a transfer without its amount", { "transfer-recipient": ANVIL_ADDRESS_1 }],
  ])("refuses %s", (_what, changes) => {
    expect(() => readRequest(argv(changes))).toThrow(InvalidInput);
  });

  it("refuses an option it does not know", () => {
    expect(() => readRequest([...argv(), "--broadcast"])).toThrow();
  });
});

describe("the access token", () => {
  it("is taken out of the environment", () => {
    const environment: Record<string, string | undefined> = { [TOKEN_VARIABLE]: "ya29.test", OTHER: "kept" };
    expect(takeAccessToken(environment)).toBe("ya29.test");
    expect(environment).toEqual({ OTHER: "kept" });
  });

  it.each([undefined, "", "two\nlines"])("is refused when it is %j", (value) => {
    expect(() => takeAccessToken({ [TOKEN_VARIABLE]: value })).toThrow(BreakGlassRefused);
  });

  it("is sent to KMS in the header only, and is in nothing shown or thrown", async () => {
    const token = "ya29.break-glass-test";
    const fake = new FakeKey(ANVIL_KEY_0);
    const pem = await fake.publicKeyPem();
    const publicKey = () => json(200, getPublicKeyResponse(pem, String(crc32c(Buffer.from(pem)))));
    const request = readRequest(argv());
    const signature = Buffer.from(await signatureOf(fake, request));
    const http = new FakeFetch().answer(
      publicKey(),
      json(200, asymmetricSignResponse(signature.toString("base64"), String(crc32c(signature)))),
      publicKey(),
      googleError(403, "PERMISSION_DENIED"),
    );
    const key = new KmsRestKey(request.keyVersion, { token: () => Promise.resolve(token) }, http.fetch);
    const person = owner(CONFIRMATION);

    await breakGlass(request, { key, ...person });
    const denied: unknown = await breakGlass(request, { key, ...person }).catch((error: unknown) => error);

    expect(http.requests).toHaveLength(4);
    for (const sent of http.requests) {
      expect(sent.headers.Authorization).toBe(`Bearer ${token}`);
      expect(sent.url).toMatch(/^https:\/\/cloudkms\.googleapis\.com\/v1\//);
      expect(`${sent.url}${JSON.stringify(sent.body)}`).not.toContain(token);
    }
    expect(String(denied)).toContain("PERMISSION_DENIED");
    expect(`${String(denied)}${person.shown.join("")}`).not.toContain(token);
  });
});

/** The signature the fake key gives for the request's own digest. */
async function signatureOf(key: FakeKey, request: ReturnType<typeof readRequest>): Promise<Uint8Array> {
  let signature = new Uint8Array();
  await breakGlass(request, {
    key: {
      publicKeyPem: () => key.publicKeyPem(),
      signDigest: async (digest) => (signature = new Uint8Array(await key.signDigest(digest))),
    },
    ...owner(CONFIRMATION),
  });
  return signature;
}
