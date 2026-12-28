// The service: its image's registry, the secrets with the node endpoints, and
// the Cloud Run service itself (ADR-003 sections 1, 3 and 10).

import * as gcp from "@pulumi/gcp";
import * as pulumi from "@pulumi/pulumi";
import type { NodeEndpoint } from "./config.ts";

export const SERVICE = "signer";
export const REGISTRY = "signer";

export function declareRegistry(project: string, region: string, dependsOn: pulumi.Resource[]): gcp.artifactregistry.Repository {
  return new gcp.artifactregistry.Repository(
    "images",
    {
      project,
      location: region,
      repositoryId: REGISTRY,
      format: "DOCKER",
      description: "The signer's images, built and pushed by the owner. Deployed by digest.",
      dockerConfig: { immutableTags: true },
    },
    { dependsOn },
  );
}

export interface NodeSecret {
  readonly endpoint: NodeEndpoint;
  readonly secret: gcp.secretmanager.Secret;
  readonly grant: pulumi.Resource;
}

/**
 * The secrets, without their values: a value is added by hand
 * (docs/runbook.md), so that it is in no program, state or repository.
 */
export function declareNodeSecrets(args: {
  readonly project: string;
  readonly endpoints: readonly NodeEndpoint[];
  readonly signer: gcp.serviceaccount.Account;
  readonly dependsOn: pulumi.Resource[];
}): NodeSecret[] {
  const { project, endpoints, signer, dependsOn } = args;
  return endpoints.map((endpoint) => {
    const secret = new gcp.secretmanager.Secret(
      endpoint.secretName,
      { project, secretId: endpoint.secretName, replication: { auto: {} } },
      { dependsOn },
    );
    const grant = new gcp.secretmanager.SecretIamBinding(endpoint.secretName, {
      project,
      secretId: secret.secretId,
      role: "roles/secretmanager.secretAccessor",
      members: [signer.member],
    });
    return { endpoint, secret, grant };
  });
}

export function declareService(args: {
  readonly project: string;
  readonly region: string;
  readonly signer: gcp.serviceaccount.Account;
  readonly engineServiceAccount: string;
  readonly registry: gcp.artifactregistry.Repository;
  readonly release: { readonly imageDigest: string; readonly configFile: string };
  readonly nodeSecrets: readonly NodeSecret[];
  /** Everything the service reads as it starts, and the alerts that watch it. */
  readonly dependsOn: pulumi.Resource[];
}): gcp.cloudrunv2.Service {
  const { project, region, signer, engineServiceAccount, registry, release, nodeSecrets, dependsOn } = args;

  const service = new gcp.cloudrunv2.Service(
    "signer",
    {
      project,
      location: region,
      name: SERVICE,
      // The engine calls from another project, over the run.app address. What
      // keeps everyone else out is the invoker role below, checked by Cloud Run
      // before the service runs, and then the service's own list of callers.
      ingress: "INGRESS_TRAFFIC_ALL",
      invokerIamDisabled: false,
      deletionProtection: true,
      template: {
        serviceAccount: signer.email,
        scaling: { minInstanceCount: 0, maxInstanceCount: 3 },
        containers: [
          {
            image: pulumi.interpolate`${region}-docker.pkg.dev/${project}/${registry.repositoryId}/signer@${release.imageDigest}`,
            ports: { containerPort: 8080 },
            resources: { limits: { cpu: "1", memory: "512Mi" } },
            envs: [
              { name: "SIGNER_CONFIG", value: release.configFile },
              ...nodeSecrets.map(({ endpoint, secret }) => ({
                name: `SIGNER_NODE_ENDPOINT_${endpoint.chainId}`,
                // config.ts refuses a release whose endpoints have no version.
                valueSource: { secretKeyRef: { secret: secret.secretId, version: String(endpoint.version) } },
              })),
            ],
          },
        ],
      },
      traffics: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", percent: 100 }],
    },
    { dependsOn: [...dependsOn, ...nodeSecrets.map(({ grant }) => grant)] },
  );

  // All the invokers there are, not one more: a binding replaces the role's
  // members, so another one added by hand is removed by the next deploy.
  new gcp.cloudrunv2.ServiceIamBinding("engine-invokes", {
    project,
    location: region,
    name: service.name,
    role: "roles/run.invoker",
    members: [`serviceAccount:${engineServiceAccount}`],
  });
  return service;
}
