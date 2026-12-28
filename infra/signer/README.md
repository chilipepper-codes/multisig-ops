# The live signer's cloud project

The Pulumi program for the project the live signer runs in
([ADR-003](../../docs/decisions/003-signer-build.md) section 10). The owner
applies it, from their own machine; nothing else can. The steps are in the
[runbook](../../docs/runbook.md). Security-critical: the owner reads every
change before it merges.

## What it creates

| File | What |
|---|---|
| `project.ts` | The APIs the project uses; Data Access audit logs for KMS and Firestore, nobody exempted |
| `key.ts` | The key ring `signer`; each wallet key (HSM, `EC_SIGN_SECP256K1_SHA256`, import-only, no first version); who may use them |
| `ledger.ts` | The Firestore database `(default)` and the signer's access to it |
| `service.ts` | The image registry; the secrets for the node endpoints, empty; the Cloud Run service and its one invoker |
| `alerts.ts` | The two notification channels, the five alerts of section 11, a sixth on any change to the alerts, their channels or the logs, and a seventh on a token asked in the name of the signer's account |
| `config.ts` | The configuration, read strictly |
| `index.ts` | Puts these together, with the service account `signer` |

The keys, their ring and the ledger are protected: a `pulumi up` or `destroy`
that would delete one fails.

**Not in it:**

- the project, its billing and the state bucket: made once by hand (runbook,
  "First deploy");
- the node endpoints' values: added by hand to the secrets;
- the wallet's key material: imported by the signer while a wallet is created;
- the test instance: it runs in portfolio-tools' dev project, built by its dev
  deploy from a pinned commit of this repository;
- a build service (Cloud Build): the owner builds the image. A build account
  would be one more identity able to change what signs;
- the owner's own access, and any deploy identity.

## Who may do what

| Identity | May | On | How |
|---|---|---|---|
| `signer@<project>` (the service) | `cloudkms.cryptoKeyVersions.useToSign`, `.viewPublicKey` | each wallet key | custom role `walletKeySign`, in the key's own policy |
| | `datastore.databases.get`, `datastore.entities.get`, `.create`, `.update` | the ledger's database | custom role `ledgerReadWrite`, granted on the project under a condition on the database's name |
| | read the value (`roles/secretmanager.secretAccessor`) | each node endpoint's secret | the secret's policy |
| the same, **only while `walletCreation` is set** | `cloudkms.cryptoKeys.get`, `cloudkms.cryptoKeyVersions.create`, `.list` | the one key it names | custom role `walletImportKey` |
| | `cloudkms.importJobs.create`, `.get`, `.useToImport` | the key ring | custom role `walletImportJob`, in the ring's own policy, which is empty otherwise |
| the engine's service account (another project) | call the service (`roles/run.invoker`) | the service | the service's policy |

The program grants nothing to anybody else. Two sets of identities have access
it does not grant:

- **The owner.** The project's Owner role includes signing with the key,
  writing the ledger and deploying.
- **Google's own service agents**, and the default Compute Engine account if
  one appears. Google may give that one the Editor role, which can write the
  ledger and deploy a service as the signer: the runbook checks for it and
  removes the role.

Why custom roles, by what the predefined ones would add:

| Predefined role | Adds | Lacks |
|---|---|---|
| `roles/cloudkms.signerVerifier` | `useToVerify`, `locations.get`, `.list`, `resourcemanager.projects.get` | |
| `roles/cloudkms.importer` | `cryptoKeyVersions.trustedImportExport`, `importJobs.list`, `locations.get`, `.list`, `resourcemanager.projects.get` | `cryptoKeyVersions.create`: the import fails without it |
| `roles/datastore.user` | the rest of `datastore.entities.*` (deleting and listing documents among it), reads of the databases' list and metadata, schemas, namespaces and statistics, `appengine.applications.get`, `resourcemanager.projects.get`, `.list` | |

`cloudkms.cryptoKeyVersions.update` is never granted: it is for importing again
into an existing version, which the signer does not do.

The policy on each key, the invoker's binding and the secrets' bindings replace
what is there: a grant added by hand to one of them is removed by the next
`pulumi up --refresh`. That is also why **a freeze made by revoking the
signer's grant is undone by a `pulumi up --refresh`** (runbook, "Freeze").

The three key roles exist whether or not a wallet is being created; only their
grants come and go. A deleted custom role keeps its name taken for up to 37
days, which would block the next creation.

## Configuration values

`Pulumi.example.yaml` shows the file. The real one, `Pulumi.live.yaml`, names
the real project, accounts and phone number, so it is not committed.

| Value | What it is |
|---|---|
| `gcp:project` | The signer's own project |
| `signer:region` | Where everything is, one that has Cloud HSM |
| `signer:engineServiceAccount` | The one service account that may call the service |
| `signer:alertPhoneNumber` (secret) | `+` and digits. SMS |
| `signer:alertEmail` (secret) | The second channel: for Google, SMS "isn't a fully reliable notification channel type" |
| `signer:nodeEndpoints` | Per chain: `chainId`, `secretName`, and the secret's `version` number once its value is there. Never `latest`: another endpoint is then a deploy, which raises an alert |
| `signer:imageDigest`, `signer:configFile` | What the service runs: the image's digest, and the configuration file inside it. Both absent on the first deploy, which then creates everything but the service |
| `signer:walletKeys` | The wallet keys' names, 1 to 50 characters each. Default: `trading`. Only ever added to |
| `signer:walletCreation` | The key a wallet is being created in. Absent at any other time |

## State

In a versioned bucket of the signer's own project, not in Pulumi's cloud, which
would put a third party's account in the trust path. Secret values in it (the
phone number, the e-mail) are encrypted with a passphrase the owner keeps. The
node endpoints are not in it at all.

## What the key costs

An active HSM key version of this kind is listed at $0.003424658 an hour, about
$2.50 a month (`cloud.google.com/kms/pricing`, read 2026-12-26). A disabled one
still costs; an empty key has no version, and so none of this.

## Tests

```sh
cd infra/signer
pnpm install --frozen-lockfile
pnpm gate          # lint, typecheck, tests
```

The tests run the program under Pulumi's mocks: no cloud, no credentials. They
assert every grant it makes, with the creation switch off and on, and every
alert's filter, checked against the audit method names Google documents. They do
not prove that Google's entries look as documented: the runbook's "Test the
alerts" does.

## Sources

Read on 2026-12-26, under `https://docs.cloud.google.com/`:

| Fact | Page |
|---|---|
| Audit method names and types | `kms/docs/audit-logging`, `firestore/native/docs/audit-logging`, `run/docs/audit-logging`, `iam/docs/audit-logging`, `resource-manager/docs/audit-logging`, `service-usage/docs/audit-logging` |
| Setting a bucket's policy is Admin Activity. **The page gives no method name**: `setIamPermissions` in the filter is unconfirmed until the runbook's test | `storage/docs/audit-logging` |
| Firestore's audit logs are configured as `datastore.googleapis.com` | `firestore/native/docs/audit-logging`, "Notes" |
| `NOT field=value` matches a missing field, `!=` does not | `logging/docs/view/logging-query-language`, "Missing fields" |
| What each role holds | `kms/docs/reference/permissions-and-roles`, `iam/docs/roles-permissions/cloudkms`, `firestore/native/docs/security/iam` |
| The permission each import call needs | `kms/docs/reference/rest/v1/projects.locations.keyRings.importJobs/create`, `…/cryptoKeyVersions/import` |
| A grant held to one Firestore database | `firestore/native/docs/manage-databases`, "Configure per-database access permissions" |
| Pin a secret's version in an environment variable | `run/docs/configuring/services/secrets` |
| The service's address before it exists | `run/docs/triggering/https-request`, "Deterministic URL" |
| SMS needs verifying, and a second channel | `monitoring/api/ref_v3/rest/v3/projects.notificationChannels`, `monitoring/alerts/using-channels-api` |
