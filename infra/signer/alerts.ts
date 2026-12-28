// The alerts of ADR-003 section 11, one policy each, and one more on the
// alerts and logs themselves. Every filter reads Cloud
// Audit Logs; the method names are those of Google's audit logging pages for
// each service (README.md, "Sources"). What each alert means and what to do
// when it fires is in docs/runbook.md.
//
// Two rules of the query language these filters rest on:
// - `!=` is FALSE when the field is missing, `NOT field=value` is TRUE. Audit
//   entries sometimes come without the caller's address, and an alert on "any
//   identity but the signer" must fire for those, so it is always `NOT … =`.
// - `=` and `:` ignore letter case; a regular expression (`=~`) does not, and
//   is not anchored unless it says so. A dot is written `[.]`, which means the
//   same whatever the query language does to a backslash in a string.
//
// Attempts that were refused match too. That is wanted.

import * as gcp from "@pulumi/gcp";
import * as pulumi from "@pulumi/pulumi";

const lines = (...conditions: string[]): string => conditions.join("\n");
const notBy = (account: string): string => `NOT protoPayload.authenticationInfo.principalEmail="${account}"`;

/**
 * Firestore's methods that only read. The alert fires on every method that is
 * NOT one of these, so that a way of writing this list does not know (an
 * import, a restore, a time-to-live rule, a method added later) raises it.
 */
export const FIRESTORE_READS =
  "[.](Get|List|BatchGet|Run)[A-Za-z]+$|[.](Listen|PartitionQuery|BeginTransaction|Rollback)$";

/**
 * Any deploy in the project, not only of this service: another service or job
 * can run as the signer's account and ask the key as if it were the signer.
 */
export const CLOUD_RUN_DEPLOYS = "[.](Services|Jobs|WorkerPools)[.](Create|Update|Replace)[A-Za-z]+$";

export interface Alert {
  readonly name: string;
  readonly title: string;
  readonly filter: (signerEmail: string) => string;
}

export const ALERTS: readonly Alert[] = [
  {
    name: "signature-by-another-identity",
    title: "Signer: a signature asked by an identity that is not the signer",
    filter: (signer) =>
      lines('protoPayload.serviceName="cloudkms.googleapis.com"', 'protoPayload.methodName=~"AsymmetricSign$"', notBy(signer)),
  },
  {
    name: "ledger-write-by-another-identity",
    title: "Signer: the ledger written by an identity that is not the signer",
    filter: (signer) =>
      lines(
        'protoPayload.serviceName=("firestore.googleapis.com" OR "datastore.googleapis.com")',
        `NOT protoPayload.methodName=~"${FIRESTORE_READS}"`,
        notBy(signer),
      ),
  },
  {
    // Section 11 asks for a new key version or import job. This takes every
    // change KMS records as Admin Activity instead: a version enabled again
    // undoes the freeze, a version destroyed is the wallet gone, and neither
    // makes anything new. It also takes a method added later.
    name: "key-or-import-job-change",
    title: "Signer: a key, a key version or an import job was created or changed",
    filter: () => lines('protoPayload.serviceName="cloudkms.googleapis.com"', 'log_id("cloudaudit.googleapis.com/activity")'),
  },
  {
    // A policy set on anything; a bucket's, which has its own method name
    // (not in Google's page: the runbook's test confirms it); every change IAM itself records (accounts, their keys, roles, federation); and an
    // API switched on, which brings accounts and grants of its own.
    name: "permission-change",
    title: "Signer: permissions changed in the project",
    filter: () =>
      [
        'protoPayload.methodName:"SetIamPolicy"',
        'protoPayload.methodName:"setIamPermissions"',
        '(protoPayload.serviceName="iam.googleapis.com" AND log_id("cloudaudit.googleapis.com/activity"))',
        '(protoPayload.serviceName="serviceusage.googleapis.com" AND protoPayload.methodName:"EnableService")',
      ].join("\nOR "),
  },
  {
    // Not in section 11's list as first written: whoever can switch an alert
    // off, drop its channel or keep entries out of the log silences the five
    // above. Every change Monitoring or Logging records as Admin Activity
    // (alert policies, channels, sinks, exclusions, log buckets) raises this
    // one. Deleting this very alert may not be delivered: the monthly check
    // of docs/runbook.md stays.
    name: "alerting-or-logging-change",
    title: "Signer: the alerts or the logs were changed",
    filter: () =>
      lines(
        'protoPayload.serviceName=("monitoring.googleapis.com" OR "logging.googleapis.com")',
        'log_id("cloudaudit.googleapis.com/activity")',
      ),
  },
  {
    // Someone who mints a token for the signer's account is, to every other
    // log, the signer. Google writes these four methods to the Data Access
    // log whatever the audit configuration says. The service itself is given
    // its token by Cloud Run and is not expected here (not read: to confirm
    // on the first deploy).
    name: "token-for-the-signer-account",
    title: "Signer: a token or signature was asked in the name of the signer's account",
    filter: (signer) => lines('protoPayload.serviceName="iamcredentials.googleapis.com"', `resource.labels.email_id="${signer}"`),
  },
  {
    name: "new-revision",
    title: "Signer: a new revision of the service, or another deploy",
    filter: () => lines('protoPayload.serviceName="run.googleapis.com"', `protoPayload.methodName=~"${CLOUD_RUN_DEPLOYS}"`),
  },
];

export function declareAlerts(args: {
  readonly project: string;
  readonly signer: gcp.serviceaccount.Account;
  readonly phoneNumber: pulumi.Input<string>;
  readonly email: pulumi.Input<string>;
  readonly dependsOn: pulumi.Resource[];
}): { readonly policies: pulumi.Resource[]; readonly phoneChannel: pulumi.Output<string> } {
  const { project, signer, phoneNumber, email, dependsOn } = args;

  // Two channels: for Google, SMS "isn't a fully reliable notification channel
  // type", and it asks for a second one of another kind beside it. The SMS one is
  // silent until the owner enters the code Google sends it (docs/runbook.md).
  const phone = new gcp.monitoring.NotificationChannel(
    "owner-phone",
    { project, displayName: "Owner's phone (SMS)", type: "sms", labels: { number: phoneNumber } },
    { dependsOn },
  );
  const mail = new gcp.monitoring.NotificationChannel(
    "owner-email",
    { project, displayName: "Owner's e-mail", type: "email", labels: { email_address: email } },
    { dependsOn },
  );

  const policies = ALERTS.map(
    ({ name, title, filter }) =>
      new gcp.monitoring.AlertPolicy(name, {
        project,
        displayName: title,
        severity: "CRITICAL",
        combiner: "OR",
        conditions: [{ displayName: title, conditionMatchedLog: { filter: signer.email.apply(filter) } }],
        // The shortest interval Google allows between two notifications.
        alertStrategy: { notificationRateLimit: { period: "300s" } },
        notificationChannels: [phone.name, mail.name],
        documentation: {
          mimeType: "text/markdown",
          content: `If you did not just do this yourself, freeze first and read after: docs/runbook.md, "Freeze". Then "When an alert fires", \`${name}\`.`,
        },
      }),
  );
  return { policies, phoneChannel: phone.name };
}
