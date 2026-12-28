// The wallet's creation (ADR-003 section 8), end to end on the fake KMS: the
// job, the key wrapped as the browser does it, the import, the address, the
// owner's pin; and that no sequence of calls imports twice.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseTransaction, recoverTransactionAddress, type Hex } from "viem";
import { importRecordId, WALLET_IMPORTS } from "../src/creation/import-record.js";
import { IMPORT_JOB_MARGIN_MS } from "../src/creation/wallet-creation.js";
import { ANVIL_ADDRESS_1, ANVIL_ADDRESS_2, ANVIL_KEY_1 } from "./support/anvil.js";
import { created, creationHarness, wrapped, type CreationHarness } from "./support/creation-harness.js";
import { CREATION_PERMISSIONS, CRYPTO_KEY, FakeKms, makeWrappingKeys, SIGNING_PERMISSIONS, THREE_DAYS_MS } from "./support/fake-kms.js";
import { call, listen } from "./support/http-client.js";
import { CHAIN, trade, waysOut } from "./support/intents.js";

beforeAll(makeWrappingKeys, 60_000);

const VERSION_1 = `${CRYPTO_KEY}/cryptoKeyVersions/1`;
const RECORD = `${WALLET_IMPORTS}/${importRecordId(CRYPTO_KEY)}`;
const engine = { authorization: "Bearer engine" };

async function withActiveJob(): Promise<CreationHarness> {
  const h = await creationHarness();
  await h.creation.importJob();
  h.kms.settle();
  return h;
}

const state = async (h: CreationHarness) => {
  const view = await h.creation.view();
  return "creation" in view ? view.creation.state : view.rule;
};

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
});
async function serve(h: CreationHarness): Promise<number> {
  close = () => h.server.close();
  return listen(h.server);
}

describe("creating a wallet", () => {
  it("over HTTP, from no job to a signed transaction that recovers to the seed's address, each step within its permissions", async () => {
    const h = await creationHarness();
    const port = await serve(h);
    const path = "/v1/accounts/new-wallet";
    const read = async () => (await call(port, "GET", path, engine)).body;

    expect(await read()).toEqual({
      id: "new-wallet",
      kind: "trading-wallet",
      instance: "test",
      creation: { state: "no-import-job", importJob: null, keyVersion: null },
    });
    const pending = await call(port, "POST", `${path}/import-job`, engine);
    expect(pending).toMatchObject({ status: 200, body: { state: "import-job-pending", importJob: { state: "pending", publicKeyPem: null } } });
    expect((await read()).creation).toEqual(pending.body);

    h.kms.settle();
    const active = await call(port, "POST", `${path}/import-job`, engine);
    expect(active.body).toMatchObject({
      state: "import-job-active",
      importJob: { state: "active", expiresAt: new Date(h.kms.clock.now.getTime() + THREE_DAYS_MS).toISOString() },
    });
    expect((active.body.importJob as { publicKeyPem: string }).publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    expect(h.kms.jobs.size).toBe(1);

    const body = JSON.stringify({ wrappedKey: Buffer.from(await wrapped(h)).toString("base64") });
    const imported = await call(port, "POST", `${path}/import`, { ...engine, body });
    expect(imported).toMatchObject({ status: 200, body: { state: "import-pending", keyVersion: { name: VERSION_1, address: null } } });

    h.kms.settle();
    expect((await read()).creation).toEqual({
      state: "imported",
      importJob: null,
      keyVersion: { name: VERSION_1, kmsState: "ENABLED", address: ANVIL_ADDRESS_2, failureReason: null, importedByThisSigner: true },
    });

    // The owner pins the two values, and takes the creation's permissions away.
    for (const permission of CREATION_PERMISSIONS) h.kms.permissions.delete(permission);
    expect([...h.kms.permissions]).toEqual(SIGNING_PERMISSIONS);
    const pinned = await creationHarness({ kms: h.kms, store: h.store, newWallet: { address: ANVIL_ADDRESS_2, kmsKeyVersion: VERSION_1 } });
    const signed = await pinned.service.sign([trade({ account: "new-wallet" })]);
    if (signed.result !== "signed") throw new Error(signed.rule);
    const raw = signed.transactions[0]?.raw as `0x02${string}`;
    expect(parseTransaction(raw)).toMatchObject({ nonce: 7 });
    expect(await recoverTransactionAddress({ serializedTransaction: raw })).toBe(ANVIL_ADDRESS_2);

    const asked = h.kms.requests.length;
    const pinnedPort = await serve(pinned);
    for (const [endpoint, sent] of [["import-job", {}], ["import", { body }]] as const) {
      const refused = await call(pinnedPort, "POST", `${path}/${endpoint}`, { ...engine, ...sent });
      expect(refused).toMatchObject({ status: 422, body: { rule: "account-has-a-key" } });
    }
    expect(h.kms.requests.length).toBe(asked);
    expect((await call(pinnedPort, "GET", path, engine)).body).toMatchObject({ address: ANVIL_ADDRESS_2 });
    h.server.close();
  });

  it("asks KMS nothing at the start, so the other accounts work whatever the new one's key is", async () => {
    const kms = new FakeKms();
    kms.permissions.clear();
    const h = await creationHarness({ kms });
    expect(kms.requests).toEqual([]);
    expect(h.logger.lines[0]).toMatchObject({ event: "started", fields: { beingCreated: "new-wallet" } });
    expect(await h.service.sign([trade()])).toMatchObject({ result: "signed" });
  });

  it.each(CREATION_PERMISSIONS)("does not complete without %s", async (permission) => {
    const h = await creationHarness();
    h.kms.permissions.delete(permission);
    await h.creation.importJob();
    h.kms.settle();
    const job = await h.creation.importJob();
    const result = "importJob" in job && job.importJob !== null ? await h.creation.importKey(await wrapped(h)) : job;
    expect(["key-service-unavailable", "import-rejected"]).toContain((result as { rule: string }).rule);
    expect(h.kms.versions).toEqual([]);
  });

  it("signs nothing for the account, a way out included, and holds no status for it", async () => {
    const h = await withActiveJob();
    await h.creation.importKey(await wrapped(h));
    h.kms.settle();
    const commits = h.store.commits;
    for (const intent of [trade(), ...Object.values(waysOut(7))]) {
      expect(await h.service.sign([{ ...intent, account: "new-wallet" }])).toMatchObject({ rule: "account-has-no-key" });
    }
    expect(await h.service.attemptStatus("new-wallet", CHAIN, "attempt-1")).toBeUndefined();
    expect(await h.service.nonceStatus("new-wallet", CHAIN, 7)).toBeUndefined();
    expect(h.store.commits).toBe(commits);
    expect(h.kms.requests.some((request) => request.includes(":asymmetricSign"))).toBe(false);
  });
});

describe("the import job", () => {
  it("is replaced once it has expired, and a key wrapped to the old one fails as an import, which can be tried again", async () => {
    const h = await withActiveJob();
    const toOldJob = await wrapped(h);
    h.advance(THREE_DAYS_MS);
    expect(await state(h)).toBe("no-import-job");
    expect(await h.creation.importKey(toOldJob)).toMatchObject({ rule: "import-job-not-active" });
    expect(created(await h.creation.importJob()).state).toBe("import-job-pending");
    expect([...h.kms.jobs.keys()].map((name) => name.split("/").at(-1))).toEqual(["new-wallet-import-1", "new-wallet-import-2"]);
    h.kms.settle();
    await h.creation.importKey(toOldJob);
    h.kms.settle();
    expect(await state(h)).toBe("import-failed");
  });

  it("has expired by its own expiry time, even while KMS still shows it active", async () => {
    const h = await withActiveJob();
    const key = await wrapped(h);
    h.kms.lagsOnExpiry = true;
    h.advance(THREE_DAYS_MS);
    expect(await state(h)).toBe("no-import-job");
    expect(await h.creation.importKey(key)).toMatchObject({ rule: "import-job-not-active" });
    expect(h.kms.imports).toBe(0);
  });

  it("is no longer handed out within an hour of its expiry, and a key already wrapped to it still imports until then", async () => {
    const h = await withActiveJob();
    const key = await wrapped(h);
    h.advance(THREE_DAYS_MS - IMPORT_JOB_MARGIN_MS - 1);
    expect(await state(h)).toBe("import-job-active");
    h.advance(1);
    expect(await state(h)).toBe("no-import-job");
    h.advance(IMPORT_JOB_MARGIN_MS - 1); // a millisecond before the job expires
    expect(created(await h.creation.importKey(key)).state).toBe("import-pending");
    expect(h.kms.imports).toBe(1);
  });

  it("the import uses the job last handed out: once the next one is made, a key wrapped to the old one fails and is tried again", async () => {
    const h = await withActiveJob();
    const toOldJob = await wrapped(h);
    h.advance(THREE_DAYS_MS - IMPORT_JOB_MARGIN_MS);
    expect(created(await h.creation.importJob()).state).toBe("import-job-pending");
    expect(h.kms.jobs.size).toBe(2);
    // The old job is still active, and is not the one the app holds now.
    expect(await h.creation.importKey(toOldJob)).toMatchObject({ rule: "import-job-not-active" });
    h.kms.settle();
    await h.creation.importKey(toOldJob);
    h.kms.settle();
    expect(await state(h)).toBe("import-failed");
    expect(created(await h.creation.importKey(await wrapped(h))).state).toBe("import-pending");
    h.kms.settle();
    expect(await state(h)).toBe("imported");
  });

  it("is one job when two requests ask at once", async () => {
    const h = await creationHarness();
    const views = await Promise.all([h.creation.importJob(), h.creation.importJob()]);
    expect(views.map((view) => created(view).state)).toEqual(["import-job-pending", "import-job-pending"]);
    expect(h.kms.jobs.size).toBe(1);
  });

  it("is not made once an import was made, or while one's outcome is unknown", async () => {
    const made = await withActiveJob();
    await made.creation.importKey(await wrapped(made));
    expect(await made.creation.importJob()).toMatchObject({ rule: "import-already-made" });
    const unknown = await withActiveJob();
    const key = await wrapped(unknown);
    unknown.kms.loseImport = "before";
    await unknown.creation.importKey(key);
    expect(await unknown.creation.importJob()).toMatchObject({ rule: "import-outcome-unknown" });
  });
});

describe("never import twice", () => {
  it("a retry reports the import already made, before and after it is enabled", async () => {
    const h = await withActiveJob();
    const key = await wrapped(h);
    const first = await h.creation.importKey(key);
    expect(await h.creation.importKey(key)).toEqual(first);
    h.kms.settle();
    expect(await h.creation.importKey(key)).toMatchObject({ state: "imported", keyVersion: { address: ANVIL_ADDRESS_2 } });
    expect(h.kms.imports).toBe(1);
  });

  it("a response lost after KMS imported: the retry is shown the version, not as this signer's, and nothing more is imported", async () => {
    const h = await withActiveJob();
    const [key, other] = [await wrapped(h), await wrapped(h)];
    h.kms.loseImport = "after";
    expect(await h.creation.importKey(key)).toMatchObject({ rule: "import-outcome-unknown" });
    expect(await h.creation.importKey(key)).toMatchObject({
      state: "import-pending",
      keyVersion: { name: VERSION_1, importedByThisSigner: false },
    });
    expect(await h.creation.importKey(other)).toMatchObject({ rule: "import-already-made" });
    h.kms.settle();
    expect(await h.creation.view()).toMatchObject({
      creation: { state: "imported", keyVersion: { name: VERSION_1, address: ANVIL_ADDRESS_2, importedByThisSigner: false } },
    });
    expect(h.kms.imports).toBe(1);
  });

  it("a request that may not have arrived is never sent again, by a retry, another key, a restart or later on", async () => {
    const h = await withActiveJob();
    const [key, other] = [await wrapped(h), await wrapped(h, ANVIL_KEY_1)];
    h.kms.loseImport = "before";
    await h.creation.importKey(key);
    const restarted = await creationHarness({ kms: h.kms, store: h.store });
    restarted.advance(24 * 3600 * 1000);
    for (const again of [key, other]) {
      expect(await restarted.creation.importKey(again)).toMatchObject({ rule: "import-outcome-unknown" });
    }
    expect(await state(restarted)).toBe("import-outcome-unknown");
    expect(h.kms.imports).toBe(0);
  });

  it("a version KMS answered with and does not list yet is pending, not missing", async () => {
    const h = await withActiveJob();
    const [key, other] = [await wrapped(h), await wrapped(h)];
    h.kms.hidesVersions = true;
    await h.creation.importKey(key);
    expect(await h.creation.importKey(key)).toMatchObject({ state: "import-pending", keyVersion: { name: VERSION_1 } });
    expect(await h.creation.importKey(other)).toMatchObject({ rule: "import-already-made" });
    expect(h.kms.imports).toBe(1);
  });

  it("two requests at once: one claims, the other is refused and asks KMS nothing", async () => {
    const h = await withActiveJob();
    const [key, other] = [await wrapped(h), await wrapped(h, ANVIL_KEY_1)];
    const results = await Promise.all([h.creation.importKey(key), h.creation.importKey(other)]);
    expect(results.map((result) => ("rule" in result ? result.rule : result.state)).sort()).toEqual(["import-pending", "ledger-conflict"]);
    expect(h.kms.imports).toBe(1);
  });

  it("a request that arrives while the first is on its way is refused", async () => {
    const h = await withActiveJob();
    const [key, other] = [await wrapped(h), await wrapped(h)];
    let meanwhile: unknown;
    h.kms.onImport = async () => {
      h.kms.onImport = undefined;
      meanwhile = await h.creation.importKey(other);
    };
    expect(created(await h.creation.importKey(key)).state).toBe("import-pending");
    expect(meanwhile).toMatchObject({ rule: "import-outcome-unknown" });
    expect(h.kms.imports).toBe(1);
  });

  it.each(["ENABLED", "DISABLED", "DESTROY_SCHEDULED", "DESTROYED", "PENDING_IMPORT", "PENDING_GENERATION", "SOMETHING_NEW"])(
    "a crypto key that already holds a version in %s takes no import",
    async (kmsState) => {
      const h = await withActiveJob();
      const key = await wrapped(h);
      h.kms.versions.push({ state: kmsState, key: ANVIL_KEY_1, failure: undefined });
      expect(await h.creation.importKey(key)).toMatchObject({ rule: "import-already-made" });
      expect(h.kms.imports).toBe(0);
      expect(await state(h)).toBe({ ENABLED: "imported", PENDING_IMPORT: "import-pending" }[kmsState] ?? "key-version-not-usable");
    },
  );

  it("a version this signer did not import is shown as such, with its address", async () => {
    const h = await withActiveJob();
    h.kms.versions.push({ state: "ENABLED", key: ANVIL_KEY_1, failure: undefined });
    expect(await h.creation.view()).toMatchObject({
      creation: { state: "imported", keyVersion: { name: VERSION_1, address: ANVIL_ADDRESS_1, importedByThisSigner: false } },
    });
  });

  it("an import with no answer is not taken for this signer's because a version shows up after it", async () => {
    const h = await withActiveJob();
    h.kms.loseImport = "before";
    await h.creation.importKey(await wrapped(h));
    h.kms.versions.push({ state: "ENABLED", key: ANVIL_KEY_1, failure: undefined }); // imported by someone else
    expect(await h.creation.view()).toMatchObject({
      creation: { state: "imported", keyVersion: { name: VERSION_1, address: ANVIL_ADDRESS_1, importedByThisSigner: false } },
    });
  });

  it("an import with no answer is not released by a failed version that shows up after it", async () => {
    const h = await withActiveJob();
    const [key, other] = [await wrapped(h), await wrapped(h)];
    h.kms.loseImport = "before";
    await h.creation.importKey(key);
    h.kms.versions.push({ state: "IMPORT_FAILED", key: ANVIL_KEY_1, failure: "someone else's import" });
    expect(await state(h)).toBe("import-outcome-unknown");
    for (const again of [key, other]) {
      expect(await h.creation.importKey(again)).toMatchObject({ rule: "import-outcome-unknown" });
    }
    expect(await h.creation.importJob()).toMatchObject({ rule: "import-outcome-unknown" });
    expect(h.kms.imports).toBe(0);
  });

  it("an import whose outcome could not be recorded is still answered, and never repeated", async () => {
    const h = await withActiveJob();
    const key = await wrapped(h);
    h.kms.onImport = () => {
      h.store.unavailable = true;
      return Promise.resolve();
    };
    expect(await h.creation.importKey(key)).toMatchObject({ state: "import-pending" });
    expect(h.logger.lines.map((line) => line.event)).toContain("import-outcome-not-recorded");
    h.store.unavailable = false;
    expect(await h.creation.importKey(key)).toMatchObject({ state: "import-pending", keyVersion: { name: VERSION_1 } });
    expect(h.kms.imports).toBe(1);
  });

  it("nothing is asked of KMS when the claim cannot be written, and a record that cannot be read stops the import", async () => {
    const h = await withActiveJob();
    const key = await wrapped(h);
    h.store.beforeCommit = () => {
      h.store.put(WALLET_IMPORTS, importRecordId(CRYPTO_KEY), {});
    };
    expect(await h.creation.importKey(key)).toMatchObject({ rule: "ledger-conflict" });
    expect(await h.creation.importKey(key)).toMatchObject({ rule: "ledger-inconsistent" });
    h.store.unavailable = true;
    expect(await h.creation.importKey(key)).toMatchObject({ rule: "ledger-unavailable" });
    expect(h.kms.imports).toBe(0);
  });
});

describe("an import that did not succeed", () => {
  it("failed in KMS: reported with its reason, and tried again with the key wrapped again, without touching the ledger by hand", async () => {
    const h = await withActiveJob();
    const garbage = new Uint8Array(512).fill(1);
    await h.creation.importKey(garbage);
    h.kms.settle();
    const view = created(await h.creation.importKey(garbage)); // a retry of the same request only reports
    expect(view).toMatchObject({
      state: "import-failed",
      importJob: { state: "active" },
      keyVersion: { name: VERSION_1, kmsState: "IMPORT_FAILED", address: null },
    });
    expect(view.keyVersion?.failureReason).toMatch(/couldn't be unwrapped/);
    expect(h.kms.imports).toBe(1);

    expect(created(await h.creation.importJob()).state).toBe("import-failed"); // with its job, still active
    await h.creation.importKey(await wrapped(h));
    h.kms.settle();
    expect(await h.creation.view()).toMatchObject({
      creation: { state: "imported", keyVersion: { name: `${CRYPTO_KEY}/cryptoKeyVersions/2`, address: ANVIL_ADDRESS_2 } },
    });
    expect(h.kms.versions.filter((version) => version.state === "ENABLED")).toHaveLength(1);
  });

  it("failed, then again with its answer lost: the second failure is not known to be this signer's, and nothing more is imported", async () => {
    const h = await withActiveJob();
    await h.creation.importKey(new Uint8Array(512).fill(1));
    h.kms.settle();
    const third = await wrapped(h);
    h.kms.loseImport = "after";
    await h.creation.importKey(new Uint8Array(512).fill(2));
    expect(await state(h)).toBe("import-pending"); // a version is there, and may yet be usable
    h.kms.settle();
    expect(await state(h)).toBe("import-outcome-unknown");
    expect(await h.creation.importKey(third)).toMatchObject({ rule: "import-outcome-unknown" });
    expect(h.kms.imports).toBe(2);
  });

  it("refused by KMS: nothing was made, and the same request goes through once the cause is gone", async () => {
    const h = await withActiveJob();
    const key = await wrapped(h);
    h.kms.permissions.delete("cloudkms.cryptoKeyVersions.create");
    expect(await h.creation.importKey(key)).toMatchObject({ rule: "import-rejected", reason: expect.stringContaining("PERMISSION_DENIED") as string });
    expect(await state(h)).toBe("import-job-active");
    h.kms.permissions.add("cloudkms.cryptoKeyVersions.create");
    expect(created(await h.creation.importKey(key)).state).toBe("import-pending");
  });

  it("a crypto key that is not import-only, not at the HSM level or not for signing gets no job and no import", async () => {
    for (const change of [{ importOnly: false }, { protectionLevel: "SOFTWARE" }, { purpose: "ASYMMETRIC_DECRYPT" }]) {
      const h = await withActiveJob();
      const key = await wrapped(h);
      Object.assign(h.kms.key, change);
      expect(await h.creation.importKey(key)).toMatchObject({ rule: "crypto-key-not-for-import" });
      expect(await h.creation.importJob()).toMatchObject({ rule: "crypto-key-not-for-import" });
      expect(h.kms.imports).toBe(0);
    }
  });
});

describe("the import endpoint", () => {
  const post = async (h: CreationHarness, body: string, authorization = "Bearer engine") =>
    call(await serve(h), "POST", "/v1/accounts/new-wallet/import", { authorization, body });
  const base64 = (bytes: number) => Buffer.alloc(bytes, 7).toString("base64");

  it.each([
    ["no wrapped key", {}],
    ["another field", { wrappedKey: base64(512), importJob: "x" }],
    ["511 bytes", { wrappedKey: base64(511) }],
    ["513 bytes", { wrappedKey: base64(513) }],
    ["base64 without its padding", { wrappedKey: base64(512).replace(/=+$/, "") }],
    ["characters that are not base64", { wrappedKey: `%${base64(512)}` }],
    ["a number", { wrappedKey: 7 }],
    ["a list", []],
    ["a body that is too large", { wrappedKey: base64(4096) }],
  ])("refuses %s as malformed, quoting nothing of it, before KMS or the ledger is asked", async (_name, body) => {
    const h = await creationHarness();
    const answer = await post(h, JSON.stringify(body));
    expect(answer).toMatchObject({ status: 400, body: { rule: "malformed-request" } });
    expect(answer.body.reason).not.toMatch(/Bwc/);
    expect(h.kms.requests).toEqual([]);
  });

  it("refuses a caller who is not on the list, on both endpoints", async () => {
    const h = await creationHarness();
    const port = await serve(h);
    for (const endpoint of ["import-job", "import"]) {
      expect(await call(port, "POST", `/v1/accounts/new-wallet/${endpoint}`)).toMatchObject({ status: 401 });
      expect(await call(port, "POST", `/v1/accounts/new-wallet/${endpoint}`, { authorization: "Bearer stranger" })).toMatchObject({ status: 403 });
    }
    expect(h.kms.requests).toEqual([]);
  });

  it("answers 503 when KMS or the ledger cannot be reached, on the read too", async () => {
    const h = await creationHarness();
    const port = await serve(h);
    h.kms.permissions.clear();
    expect(await call(port, "GET", "/v1/accounts/new-wallet", engine)).toMatchObject({ status: 503, body: { rule: "key-service-unavailable" } });
    h.store.unavailable = true;
    expect(await call(port, "POST", "/v1/accounts/new-wallet/import-job", engine)).toMatchObject({ status: 503, body: { rule: "ledger-unavailable" } });
  });

  it("writes the wrapped key nowhere: not in a log line, not in the ledger, whatever the outcome", async () => {
    const outcomes: ((h: CreationHarness) => void)[] = [
      () => undefined,
      (h) => (h.kms.loseImport = "before"),
      (h) => (h.kms.loseImport = "after"),
      (h) => h.kms.permissions.delete("cloudkms.importJobs.useToImport"),
      (h) => (h.store.unavailable = true),
    ];
    for (const arrange of outcomes) {
      const h = await withActiveJob();
      const key = Buffer.from(await wrapped(h));
      arrange(h);
      const answer = await post(h, JSON.stringify({ wrappedKey: key.toString("base64") }));
      h.server.close();
      const written = JSON.stringify([h.logger.lines, [...h.store.documents], answer.body]);
      for (const form of ["base64", "hex", "base64url"] as const) expect(written).not.toContain(key.toString(form).slice(0, 40));
    }
  });
});

describe("the import's record", () => {
  it("names the crypto key, the job and the version, with the wrapped key's hash only", async () => {
    const h = await withActiveJob();
    await h.creation.importKey(await wrapped(h));
    expect(h.store.documents.get(RECORD)?.data).toEqual({
      status: "created",
      cryptoKey: CRYPTO_KEY,
      importJob: [...h.kms.jobs.keys()][0],
      wrappedKeySha256: expect.stringMatching(/^0x[0-9a-f]{64}$/) as Hex,
      highestVersionBefore: "0",
      keyVersion: VERSION_1,
      claimedAt: h.kms.clock.now.toISOString(),
    });
  });

  it.each([
    ["status", "done"],
    ["cryptoKey", "another"],
    ["importJob", null],
    ["wrappedKeySha256", "0x"],
    ["highestVersionBefore", "-1"],
    ["keyVersion", null],
    ["claimedAt", null],
  ])("is refused when its %s is not one this signer writes", async (field, value) => {
    const h = await withActiveJob();
    await h.creation.importKey(await wrapped(h));
    h.store.put(WALLET_IMPORTS, importRecordId(CRYPTO_KEY), { ...h.store.documents.get(RECORD)?.data, [field]: value });
    expect(await state(h)).toBe("ledger-inconsistent");
  });
});
