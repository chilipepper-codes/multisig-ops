// The live signer's cloud project (ADR-003 section 10). What it creates and
// who may do what: README.md. How the owner applies it: docs/runbook.md.

import * as gcp from "@pulumi/gcp";
import * as pulumi from "@pulumi/pulumi";
import { declareAlerts } from "./alerts.ts";
import { readConfig } from "./config.ts";
import { declareWalletKeys } from "./key.ts";
import { declareLedger } from "./ledger.ts";
import { enableApis, enableAuditLogs } from "./project.ts";
import { declareNodeSecrets, declareRegistry, declareService, SERVICE } from "./service.ts";

export default function program(): Record<string, unknown> {
  const { project, region, release, ...config } = readConfig();

  const apis = enableApis(project);
  const auditLogs = enableAuditLogs(project, apis);

  // The one identity that signs. It has no key file: only Cloud Run runs as it.
  const signer = new gcp.serviceaccount.Account(
    "signer",
    { project, accountId: "signer", displayName: "The signer service" },
    { dependsOn: apis },
  );

  const { policies: alerts, phoneChannel } = declareAlerts({
    project,
    signer,
    phoneNumber: config.alertPhoneNumber,
    email: config.alertEmail,
    dependsOn: apis,
  });
  const { keys, grants: keyGrants } = declareWalletKeys({
    project,
    region,
    signer,
    names: config.walletKeys,
    creation: config.walletCreation,
    dependsOn: apis,
  });
  const { grants: ledgerGrants } = declareLedger({ project, region, signer, dependsOn: apis });
  const registry = declareRegistry(project, region, apis);
  const nodeSecrets = declareNodeSecrets({ project, endpoints: config.nodeEndpoints, signer, dependsOn: apis });

  if (release !== undefined) {
    declareService({
      project,
      region,
      signer,
      engineServiceAccount: config.engineServiceAccount,
      registry,
      release,
      nodeSecrets,
      dependsOn: [...auditLogs, ...alerts, ...keyGrants, ...ledgerGrants],
    });
  }

  const { number: projectNumber } = gcp.organizations.getProjectOutput({ projectId: project });
  return {
    signerServiceAccount: signer.email,
    /** By name: `kmsCryptoKey` in the signer's configuration while the wallet is created. */
    walletCryptoKeys: Object.fromEntries([...keys].map(([name, key]) => [name, key.id])),
    imageRepository: pulumi.interpolate`${region}-docker.pkg.dev/${project}/${registry.repositoryId}/signer`,
    /** Known before the first deploy, so it can be `audience` in the signer's configuration. */
    serviceUrl: pulumi.interpolate`https://${SERVICE}-${projectNumber}.${region}.run.app`,
    /** To verify by hand before it delivers anything. */
    alertPhoneChannel: phoneChannel,
    walletCreation: config.walletCreation ?? "off",
  };
}
