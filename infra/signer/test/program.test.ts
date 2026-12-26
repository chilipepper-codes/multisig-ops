// The security properties of ADR-003 sections 8, 10 and 11, read off what the
// program declares.

import { describe, expect, it } from "vitest";
import {
  CREATING,
  CREATING_IN_A_SECOND_KEY,
  DIGEST,
  ENGINE,
  FIRST_DEPLOY,
  PROJECT,
  REGION,
  run,
  RUNNING,
  SIGNER,
  type Run,
} from "./harness.ts";

const SIGNER_MEMBER = `serviceAccount:${SIGNER}`;
const customRole = (id: string) => `projects/${PROJECT}/roles/${id}`;

/** One line per grant the program makes, whatever resource makes it: on what, the role, to whom. */
function grants({ resources }: Run): string[] {
  return resources
    .flatMap(({ type, name, inputs }) => {
      const on = `${type.replace(/^gcp:.*:/, "")} ${name}`;
      if (typeof inputs.policyData === "string") {
        const { bindings } = JSON.parse(inputs.policyData) as { bindings: { role: string; members: string[] }[] };
        return bindings.map(({ role, members }) => `${on}: ${role} -> ${members.join()}`);
      }
      const members = inputs.members ?? (inputs.member === undefined ? undefined : [inputs.member]);
      return members === undefined ? [] : [`${on}: ${String(inputs.role)} -> ${(members as string[]).join()}`];
    })
    .sort();
}

const STANDING_GRANTS = [
  `ServiceIamBinding engine-invokes: roles/run.invoker -> serviceAccount:${ENGINE}`,
  `CryptoKeyIAMPolicy wallet-key-trading: ${customRole("walletKeySign")} -> ${SIGNER_MEMBER}`,
  `IAMBinding ledger-read-write: ${customRole("ledgerReadWrite")} -> ${SIGNER_MEMBER}`,
  `SecretIamBinding signer-node-base: roles/secretmanager.secretAccessor -> ${SIGNER_MEMBER}`,
  `SecretIamBinding signer-node-robinhood: roles/secretmanager.secretAccessor -> ${SIGNER_MEMBER}`,
];
const IMPORT_JOB_GRANT = `KeyRingIAMPolicy key-ring: ${customRole("walletImportJob")} -> ${SIGNER_MEMBER}`;

describe("the wallet's keys", () => {
  it("are secp256k1 signing keys in the HSM that take imported versions only, and start empty", async () => {
    const keys = (await run(CREATING_IN_A_SECOND_KEY)).ofType("kms/cryptoKey:CryptoKey");
    expect(keys.map(({ inputs }) => inputs.name)).toEqual(["trading", "trading-2"]);
    for (const { inputs } of keys) {
      expect(inputs).toMatchObject({
        purpose: "ASYMMETRIC_SIGN",
        versionTemplate: { algorithm: "EC_SIGN_SECP256K1_SHA256", protectionLevel: "HSM" },
        importOnly: true,
        skipInitialVersionCreation: true,
      });
    }
  });

  it("cannot be destroyed by the program, nor can their ring or the ledger", async () => {
    const result = await run(RUNNING);
    expect(result.one("kms/cryptoKey:CryptoKey")).toMatchObject({ protect: true, inputs: { deletionPolicy: "PREVENT" } });
    expect(result.one("kms/keyRing:KeyRing").protect).toBe(true);
    expect(result.one("firestore/database:Database")).toMatchObject({
      protect: true,
      inputs: { deletionPolicy: "PREVENT", deleteProtectionState: "DELETE_PROTECTION_ENABLED" },
    });
  });

  it("are given no version and no import job by the program", async () => {
    const result = await run(CREATING);
    expect(result.resources.filter(({ type }) => /CryptoKeyVersion|ImportJob/i.test(type))).toEqual([]);
  });
});

describe("who may do what", () => {
  it("is exactly this, with no wallet being created", async () => {
    expect(grants(await run(RUNNING))).toEqual([...STANDING_GRANTS].sort());
  });

  it("holds the key ring's whole policy, empty with no wallet being created", async () => {
    const bindings = async (config: Parameters<typeof run>[0]) =>
      (JSON.parse((await run(config)).one("kms/keyRingIAMPolicy:KeyRingIAMPolicy").inputs.policyData as string) as { bindings: unknown }).bindings;
    expect(await bindings(RUNNING)).toEqual([]);
    expect(await bindings(CREATING)).toEqual([{ role: customRole("walletImportJob"), members: [SIGNER_MEMBER] }]);
  });

  it("gains exactly the two import grants while a wallet is created", async () => {
    const importKeyGrant = `CryptoKeyIAMPolicy wallet-key-trading: ${customRole("walletImportKey")} -> ${SIGNER_MEMBER}`;
    expect(grants(await run(CREATING))).toEqual([...STANDING_GRANTS, IMPORT_JOB_GRANT, importKeyGrant].sort());
  });

  it("lets a second key take an import, and the first one no more", async () => {
    const second = ["walletKeySign", "walletImportKey"].map((id) => `CryptoKeyIAMPolicy wallet-key-trading-2: ${customRole(id)} -> ${SIGNER_MEMBER}`);
    expect(grants(await run(CREATING_IN_A_SECOND_KEY))).toEqual([...STANDING_GRANTS, IMPORT_JOB_GRANT, ...second].sort());
  });

  it("rests on roles that hold these permissions and no other", async () => {
    const roles = (await run(CREATING)).ofType("projects/iAMCustomRole:IAMCustomRole");
    expect(Object.fromEntries(roles.map(({ inputs }) => [inputs.roleId, inputs.permissions]))).toEqual({
      walletKeySign: ["cloudkms.cryptoKeyVersions.useToSign", "cloudkms.cryptoKeyVersions.viewPublicKey"],
      walletImportJob: ["cloudkms.importJobs.create", "cloudkms.importJobs.get", "cloudkms.importJobs.useToImport"],
      walletImportKey: ["cloudkms.cryptoKeys.get", "cloudkms.cryptoKeyVersions.create", "cloudkms.cryptoKeyVersions.list"],
      ledgerReadWrite: ["datastore.databases.get", "datastore.entities.create", "datastore.entities.get", "datastore.entities.update"],
    });
  });

  it("never includes the public, a person or a group", async () => {
    for (const config of [FIRST_DEPLOY, RUNNING, CREATING, CREATING_IN_A_SECOND_KEY]) {
      const result = await run(config);
      expect(JSON.stringify(result.resources)).not.toMatch(/allUsers|allAuthenticatedUsers|"(user|group|domain):/);
    }
  });

  it("holds the ledger's grant to the ledger's database", async () => {
    expect((await run(RUNNING)).one("projects/iAMBinding:IAMBinding").inputs.condition).toMatchObject({
      expression: `resource.name=="projects/${PROJECT}/databases/(default)"`,
    });
  });

  it("creates one service account and no key file for it", async () => {
    const result = await run(CREATING);
    expect(result.ofType("serviceaccount/account:Account")).toHaveLength(1);
    expect(result.resources.filter(({ type }) => type.includes("serviceaccount/key"))).toEqual([]);
  });
});

interface ServiceInputs {
  readonly template: { readonly serviceAccount: string; readonly containers: readonly { readonly image: string; readonly envs: unknown[] }[] };
}

describe("the service", () => {
  const TYPE = "cloudrunv2/service:Service";

  it("runs the owner's image by digest, from the project's own registry, as the signer", async () => {
    const { template } = (await run(RUNNING)).one(TYPE).inputs as unknown as ServiceInputs;
    expect(template.serviceAccount).toBe(SIGNER);
    expect(template.containers.map(({ image }) => image)).toEqual([`${REGION}-docker.pkg.dev/${PROJECT}/signer/signer@${DIGEST}`]);
  });

  it("keeps Cloud Run's own check of the caller on", async () => {
    expect((await run(RUNNING)).one(TYPE).inputs).toMatchObject({ invokerIamDisabled: false, deletionProtection: true });
  });

  it("takes each node endpoint from a pinned secret version, never as a value", async () => {
    const { template } = (await run(RUNNING)).one(TYPE).inputs as unknown as ServiceInputs;
    expect(template.containers[0]?.envs).toEqual([
      { name: "SIGNER_CONFIG", value: "config/live.json" },
      { name: "SIGNER_NODE_ENDPOINT_8453", valueSource: { secretKeyRef: { secret: "signer-node-base", version: "1" } } },
      { name: "SIGNER_NODE_ENDPOINT_4663", valueSource: { secretKeyRef: { secret: "signer-node-robinhood", version: "3" } } },
    ]);
  });

  it("is all that the first deploy, which has no image, leaves out", async () => {
    const names = ({ resources }: Run) => resources.map(({ type, name }) => `${type} ${name}`).sort();
    const first = names(await run(FIRST_DEPLOY));
    expect(first.filter((name) => name.startsWith("gcp:cloudrunv2/"))).toEqual([]);
    expect(first).toEqual(names(await run(RUNNING)).filter((name) => !name.startsWith("gcp:cloudrunv2/")));
  });

  it("has an address known before it exists", async () => {
    expect((await run(FIRST_DEPLOY)).outputs.serviceUrl).toBe("https://signer-123456789012.europe-west1.run.app");
  });
});

describe("secrets", () => {
  it("are created without a value", async () => {
    const result = await run(CREATING);
    expect(result.ofType("secretmanager/secret:Secret").map(({ inputs }) => inputs.secretId)).toEqual(["signer-node-base", "signer-node-robinhood"]);
    expect(result.resources.filter(({ type }) => /secretVersion/i.test(type))).toEqual([]);
    expect(JSON.stringify(result.resources)).not.toMatch(/https:\/\/|secretData/);
  });
});

describe("the audit logs", () => {
  it("record every use of the key and every read and write of the ledger, with no identity exempted", async () => {
    const configs = (await run(RUNNING)).ofType("projects/iAMAuditConfig:IAMAuditConfig");
    const all = [{ logType: "ADMIN_READ" }, { logType: "DATA_READ" }, { logType: "DATA_WRITE" }];
    expect(configs.map(({ inputs }) => [inputs.service, inputs.auditLogConfigs])).toEqual([
      ["cloudkms.googleapis.com", all],
      ["datastore.googleapis.com", all],
    ]);
  });
});

describe("the configuration", () => {
  const endpoints = (value: unknown) => ({ "signer:nodeEndpoints": JSON.stringify(value) });
  const keys = (value: unknown) => ({ "signer:walletKeys": JSON.stringify(value) });
  it.each<[string, Record<string, string>, RegExp]>([
    ["the public as the engine", { "signer:engineServiceAccount": "allUsers" }, /service account's address/],
    ["a person as the engine", { "signer:engineServiceAccount": "someone@example.com" }, /service account's address/],
    ["an image by tag", { "signer:imageDigest": "latest" }, /never a tag/],
    ["a configuration outside the image's directory", { "signer:configFile": "../live.json" }, /config\/ directory/],
    ["a phone number without its country code", { "signer:alertPhoneNumber": "0600000000" }, /country code/],
    ["the latest version of a secret", endpoints([{ chainId: 1, secretName: "a", version: "latest" }]), /not "latest"/],
    ["a release with an endpoint not yet filled", endpoints([{ chainId: 1, secretName: "a" }]), /needs the version/],
    ["one chain twice", endpoints([1, 2].map((version) => ({ chainId: 1, secretName: `s${version}`, version }))), /same chainId/],
    ["an unknown field", endpoints([{ chainId: 1, secretName: "a", version: 1, url: "x" }]), /only chainId/],
    ["no endpoint", endpoints([]), /at least one chain/],
    ["no wallet key", keys([]), /at least one key/],
    ["a wallet key named twice", keys(["trading", "trading"]), /twice/],
    ["a wallet key whose import jobs' names would not fit", keys(["k".repeat(51)]), /1 to 50/],
    ["a creation in a key that is not listed", { "signer:walletCreation": "other" }, /one of signer:walletKeys/],
    ["a creation switch that names no key", { "signer:walletCreation": "true" }, /one of signer:walletKeys/],
  ])("refuses %s", async (_what, change, message) => {
    await expect(run({ ...RUNNING, ...change })).rejects.toThrow(message);
  });

  it("refuses an endpoint's URL in place of its secret's name, without repeating it", async () => {
    const failure: unknown = await run({ ...RUNNING, ...endpoints([{ chainId: 1, secretName: "https://node.example/v2/KEY", version: 1 }]) }).catch(
      (error: unknown) => error,
    );
    expect(String(failure)).toMatch(/not its value/);
    expect(String(failure)).not.toContain("KEY");
  });

  it("refuses an image without its configuration file", async () => {
    await expect(run({ ...FIRST_DEPLOY, "signer:imageDigest": DIGEST })).rejects.toThrow(/set together/);
  });
});
