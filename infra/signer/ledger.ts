// The ledger (ADR-003 section 5): one Firestore database, and the signer's
// access to it.

import * as gcp from "@pulumi/gcp";
import * as pulumi from "@pulumi/pulumi";

/** The one database of a project that has a free quota; a named one has none. */
export const LEDGER_DATABASE = "(default)";

/**
 * Read a document, create one, update one, and what a commit asks besides. Not
 * roles/datastore.user, which adds deleting and listing documents: the signer
 * does neither, and a deleted record is a nonce that can be signed again.
 */
export const LEDGER_PERMISSIONS = [
  "datastore.databases.get",
  "datastore.entities.create",
  "datastore.entities.get",
  "datastore.entities.update",
];

export function declareLedger(args: {
  readonly project: string;
  readonly region: string;
  readonly signer: gcp.serviceaccount.Account;
  readonly dependsOn: pulumi.Resource[];
}): { readonly grants: pulumi.Resource[] } {
  const { project, region, signer, dependsOn } = args;

  // Losing the ledger loses the record of what was signed at which nonce.
  const database = new gcp.firestore.Database(
    "ledger",
    {
      project,
      name: LEDGER_DATABASE,
      locationId: region,
      type: "FIRESTORE_NATIVE",
      databaseEdition: "STANDARD",
      deleteProtectionState: "DELETE_PROTECTION_ENABLED",
      deletionPolicy: "PREVENT",
    },
    { dependsOn, protect: true },
  );

  const role = new gcp.projects.IAMCustomRole(
    "ledgerReadWrite",
    { project, roleId: "ledgerReadWrite", title: "Read and write the signer's ledger", permissions: LEDGER_PERMISSIONS, stage: "GA" },
    { dependsOn },
  );

  // Firestore has no policy on a database: the grant is the project's, held to
  // this database by a condition on its name.
  const grant = new gcp.projects.IAMBinding("ledger-read-write", {
    project,
    role: role.name,
    members: [signer.member],
    condition: {
      title: "The ledger's database only",
      expression: pulumi.interpolate`resource.name=="projects/${project}/databases/${database.name}"`,
    },
  });
  return { grants: [grant] };
}
