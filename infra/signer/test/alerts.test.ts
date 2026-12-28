// The alerts of ADR-003 section 11: the filter strings, and the expressions in
// them against every method Google's audit logging pages list
// (test/fixtures/audit-methods.json, read 2026-12-26). That the entries look
// so in a real project is a manual check (docs/runbook.md, "Test the alerts").

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLOUD_RUN_DEPLOYS, FIRESTORE_READS } from "../alerts.ts";
import { PROJECT, run, RUNNING, SIGNER } from "./harness.ts";

type Methods = Record<"ADMIN_READ" | "ADMIN_WRITE" | "DATA_READ" | "DATA_WRITE", string[]>;
const documented = JSON.parse(readFileSync(new URL("./fixtures/audit-methods.json", import.meta.url), "utf8")) as Record<
  "firestore" | "kms" | "run" | "iamcredentials",
  Methods
>;
const matching = (pattern: string, methods: readonly string[]) => methods.filter((method) => new RegExp(pattern).test(method));

const NOT_THE_SIGNER = `NOT protoPayload.authenticationInfo.principalEmail="${SIGNER}"`;
const FILTERS: Record<string, string> = {
  "signature-by-another-identity": `protoPayload.serviceName="cloudkms.googleapis.com"
protoPayload.methodName=~"AsymmetricSign$"
${NOT_THE_SIGNER}`,
  "ledger-write-by-another-identity": `protoPayload.serviceName=("firestore.googleapis.com" OR "datastore.googleapis.com")
NOT protoPayload.methodName=~"[.](Get|List|BatchGet|Run)[A-Za-z]+$|[.](Listen|PartitionQuery|BeginTransaction|Rollback)$"
${NOT_THE_SIGNER}`,
  "key-or-import-job-change": `protoPayload.serviceName="cloudkms.googleapis.com"
log_id("cloudaudit.googleapis.com/activity")`,
  "permission-change": `protoPayload.methodName:"SetIamPolicy"
OR protoPayload.methodName:"setIamPermissions"
OR (protoPayload.serviceName="iam.googleapis.com" AND log_id("cloudaudit.googleapis.com/activity"))
OR (protoPayload.serviceName="serviceusage.googleapis.com" AND protoPayload.methodName:"EnableService")`,
  "alerting-or-logging-change": `protoPayload.serviceName=("monitoring.googleapis.com" OR "logging.googleapis.com")
log_id("cloudaudit.googleapis.com/activity")`,
  "token-for-the-signer-account": `protoPayload.serviceName="iamcredentials.googleapis.com"
resource.labels.email_id="${SIGNER}"`,
  "new-revision": `protoPayload.serviceName="run.googleapis.com"
protoPayload.methodName=~"[.](Services|Jobs|WorkerPools)[.](Create|Update|Replace)[A-Za-z]+$"`,
};

describe("the alert policies", () => {
  it("are one per item of section 11, one on the alerts and logs themselves and one on tokens for the signer's account, each with its filter, on, and sent to both channels", async () => {
    const policies = (await run(RUNNING)).ofType("monitoring/alertPolicy:AlertPolicy");
    const filters = policies.map(({ name, inputs }) => {
      const [condition] = inputs.conditions as { conditionMatchedLog: { filter: string } }[];
      return [name, condition?.conditionMatchedLog.filter];
    });
    expect(Object.fromEntries(filters)).toEqual(FILTERS);
    for (const { inputs } of policies) {
      expect(inputs.enabled).not.toBe(false);
      expect(inputs.notificationChannels).toEqual([
        `projects/${PROJECT}/notificationChannels/owner-phone`,
        `projects/${PROJECT}/notificationChannels/owner-email`,
      ]);
    }
  });

  it("reach the owner's phone, and a second kind of channel", async () => {
    const channels = (await run(RUNNING)).ofType("monitoring/notificationChannel:NotificationChannel");
    expect(channels.map(({ inputs }) => inputs.type)).toEqual(["sms", "email"]);
  });
});

describe("the expressions, against the documented methods", () => {
  it("take none of Firestore's writes for a read", () => {
    const { ADMIN_WRITE, DATA_WRITE, DATA_READ } = documented.firestore;
    expect(matching(FIRESTORE_READS, [...ADMIN_WRITE, ...DATA_WRITE])).toEqual([]);
    // Listed under DATA_READ and writes all the same, or able to: these raise the alert.
    const reads = matching(FIRESTORE_READS, DATA_READ);
    expect(DATA_READ.filter((method) => !reads.includes(method))).toEqual([
      "google.firestore.v1.Firestore.ExecutePipeline",
      "google.firestore.v1beta1.Firestore.BatchWrite",
      "google.firestore.v1beta1.Firestore.Commit",
      "google.firestore.v1beta1.Firestore.ExecutePipeline",
    ]);
  });

  it("do not raise the ledger's alert on a look at the project", () => {
    const { ADMIN_READ } = documented.firestore;
    expect(matching(FIRESTORE_READS, ADMIN_READ)).toEqual(ADMIN_READ);
  });

  it("rest on Admin Activity for every change to a key: making one, importing, enabling again, destroying, restoring", () => {
    // The key alert takes the whole Admin Activity log of KMS, which is where
    // Google's page puts each of these, and no read or use of a key.
    const { ADMIN_WRITE, ...others } = documented.kms;
    expect(ADMIN_WRITE).toEqual(
      expect.arrayContaining([
        "CreateCryptoKey",
        "CreateCryptoKeyVersion",
        "CreateImportJob",
        "ImportCryptoKeyVersion",
        "ImportTrustedKeyWrappedCryptoKeyVersion",
        "ExportTrustedKeyWrappedCryptoKeyVersion",
        "UpdateCryptoKeyVersion",
        "UpdateCryptoKeyPrimaryVersion",
        "UpdateCryptoKey",
        "DestroyCryptoKeyVersion",
        "RestoreCryptoKeyVersion",
        "DeleteCryptoKeyVersion",
        "DeleteCryptoKey",
      ]),
    );
    const changes = /^(Create|Import|Export|Update|Destroy|Restore|Delete)/;
    expect(Object.values(others).flat().filter((method) => changes.test(method.split(".").at(-1) as string))).toEqual([]);
  });

  it("take every way of acting as the signer's account that Google logs, with no log to turn on", () => {
    // The page marks all four "enabled by default": the alert needs no audit
    // configuration, and takes the whole service, so a fifth method is caught.
    expect(documented.iamcredentials).toEqual({
      ADMIN_READ: ["GenerateAccessToken", "GenerateIdToken", "SignBlob", "SignJwt"],
      ADMIN_WRITE: [],
      DATA_READ: [],
      DATA_WRITE: [],
    });
  });

  it("find the signature where the program turns the log on", () => {
    expect(matching("AsymmetricSign$", documented.kms.DATA_READ)).toEqual(["AsymmetricSign"]);
  });

  it("take every way of deploying on Cloud Run", () => {
    expect(matching(CLOUD_RUN_DEPLOYS, Object.values(documented.run).flat()).sort()).toEqual([
      "google.cloud.run.v1.Jobs.CreateJob",
      "google.cloud.run.v1.Jobs.ReplaceJob",
      "google.cloud.run.v1.Services.CreateService",
      "google.cloud.run.v1.Services.ReplaceService",
      "google.cloud.run.v2.Jobs.CreateJob",
      "google.cloud.run.v2.Jobs.UpdateJob",
      "google.cloud.run.v2.Services.CreateService",
      "google.cloud.run.v2.Services.UpdateService",
      "google.cloud.run.v2.WorkerPools.CreateWorkerPool",
      "google.cloud.run.v2.WorkerPools.UpdateWorkerPool",
    ]);
  });
});
