// The wallet's keys and who may use it (ADR-003 sections 2, 4 and 8).

import * as gcp from "@pulumi/gcp";
import * as pulumi from "@pulumi/pulumi";

export const KEY_RING = "signer";

/** All the running service needs: sign, and read the public key it checks at start. */
export const SIGN_PERMISSIONS = ["cloudkms.cryptoKeyVersions.useToSign", "cloudkms.cryptoKeyVersions.viewPublicKey"];

/**
 * What an import needs, in two parts because the job belongs to the key ring
 * and the version to the key. Google's roles/cloudkms.importer is not used: it
 * carries more (trustedImportExport, importJobs.list) and lacks
 * cryptoKeyVersions.create, without which nothing imports.
 */
export const IMPORT_JOB_PERMISSIONS = [
  "cloudkms.importJobs.create",
  "cloudkms.importJobs.get",
  "cloudkms.importJobs.useToImport",
];
export const IMPORT_KEY_PERMISSIONS = [
  // Checks, before anything is imported, that the key is import-only and in the HSM.
  "cloudkms.cryptoKeys.get",
  "cloudkms.cryptoKeyVersions.create",
  "cloudkms.cryptoKeyVersions.list",
];

export interface WalletKeys {
  readonly keys: ReadonlyMap<string, gcp.kms.CryptoKey>;
  /** The grants the service must have before it starts: it reads its keys first. */
  readonly grants: pulumi.Resource[];
}

export function declareWalletKeys(args: {
  readonly project: string;
  readonly region: string;
  readonly signer: gcp.serviceaccount.Account;
  readonly names: readonly string[];
  /** The key a wallet is being created in, if one is. */
  readonly creation: string | undefined;
  readonly dependsOn: pulumi.Resource[];
}): WalletKeys {
  const { project, region, signer, names, creation, dependsOn } = args;
  const keyRing = new gcp.kms.KeyRing("signer", { project, location: region, name: KEY_RING }, { dependsOn, protect: true });

  // The three roles are always defined and grant nothing by themselves. Only
  // the grants follow the switch: a deleted custom role keeps its name for up
  // to 37 days, which would block the next wallet's creation.
  const signRole = customRole(project, "walletKeySign", "Sign with a wallet's key", SIGN_PERMISSIONS, dependsOn);
  const importJobRole = customRole(project, "walletImportJob", "Create and use an import job", IMPORT_JOB_PERMISSIONS, dependsOn);
  const importKeyRole = customRole(project, "walletImportKey", "Import a version into a wallet's key", IMPORT_KEY_PERMISSIONS, dependsOn);

  const keys = new Map<string, gcp.kms.CryptoKey>();
  const grants: pulumi.Resource[] = [];
  for (const name of names) {
    // Protected twice: destroying a key destroys its versions, and the version
    // is the wallet. So a name is never taken off the list, only added.
    const key = new gcp.kms.CryptoKey(
      `wallet-key-${name}`,
      {
        keyRing: keyRing.id,
        name,
        purpose: "ASYMMETRIC_SIGN",
        versionTemplate: { algorithm: "EC_SIGN_SECP256K1_SHA256", protectionLevel: "HSM" },
        importOnly: true,
        skipInitialVersionCreation: true,
        deletionPolicy: "PREVENT",
      },
      { protect: true },
    );
    keys.set(name, key);

    // The key's whole policy, not one grant added to it: whatever else was
    // granted on the key is removed by the next `pulumi up --refresh`. KMS has
    // no policy on a version, so the grant is on the key whatever number the
    // import's version gets.
    grants.push(
      new gcp.kms.CryptoKeyIAMPolicy(`wallet-key-${name}`, {
        cryptoKeyId: key.id,
        policyData: gcp.organizations.getIAMPolicyOutput({
          bindings: [
            { role: signRole.name, members: [signer.member] },
            ...(name === creation ? [{ role: importKeyRole.name, members: [signer.member] }] : []),
          ],
        }).policyData,
      }),
    );
  }

  // The ring's whole policy too, empty while no wallet is being created: a
  // grant on the ring is inherited by every key in it, so one added by hand
  // is removed by the next `pulumi up --refresh`, and shows as a difference
  // in `pulumi preview --refresh`.
  grants.push(
    new gcp.kms.KeyRingIAMPolicy("key-ring", {
      keyRingId: keyRing.id,
      policyData: gcp.organizations.getIAMPolicyOutput({
        bindings: creation === undefined ? [] : [{ role: importJobRole.name, members: [signer.member] }],
      }).policyData,
    }),
  );
  return { keys, grants };
}

function customRole(
  project: string,
  roleId: string,
  title: string,
  permissions: string[],
  dependsOn: pulumi.Resource[],
): gcp.projects.IAMCustomRole {
  return new gcp.projects.IAMCustomRole(roleId, { project, roleId, title, permissions, stage: "GA" }, { dependsOn });
}
