// The project itself: the APIs it uses and nothing else, and the audit logs
// the alerts read (ADR-003 section 11).

import * as gcp from "@pulumi/gcp";

const APIS = [
  "artifactregistry.googleapis.com",
  "cloudkms.googleapis.com",
  "cloudresourcemanager.googleapis.com",
  "firestore.googleapis.com",
  "iam.googleapis.com",
  "logging.googleapis.com",
  "monitoring.googleapis.com",
  "run.googleapis.com",
  "secretmanager.googleapis.com",
];

export function enableApis(project: string): gcp.projects.Service[] {
  return APIS.map((service) => new gcp.projects.Service(service, { project, service, disableOnDestroy: false }));
}

/**
 * Data Access audit logs, off by default. No identity is exempted: an
 * exemption is how a use of the key would go unrecorded.
 *
 * - KMS: AsymmetricSign is a DATA_READ entry.
 * - Firestore is configured under Datastore's service name, and its entries
 *   then carry firestore.googleapis.com. Writes are DATA_WRITE entries, except
 *   that the documentation lists the older v1beta1 Commit and BatchWrite under
 *   DATA_READ: without DATA_READ, a write through them could go unrecorded.
 */
export function enableAuditLogs(project: string, dependsOn: gcp.projects.Service[]): gcp.projects.IAMAuditConfig[] {
  return [
    { name: "kms-audit-logs", service: "cloudkms.googleapis.com" },
    { name: "firestore-audit-logs", service: "datastore.googleapis.com" },
  ].map(
    ({ name, service }) =>
      new gcp.projects.IAMAuditConfig(
        name,
        {
          project,
          service,
          auditLogConfigs: [{ logType: "ADMIN_READ" }, { logType: "DATA_READ" }, { logType: "DATA_WRITE" }],
        },
        { dependsOn },
      ),
  );
}
