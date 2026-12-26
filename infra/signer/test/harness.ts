// Runs the program under Pulumi's mocks (no engine, no cloud, no credentials)
// and records every resource it declares, with the inputs Google's provider
// would receive. The shape follows portfolio-tools' infra/quant-data/test.

import * as pulumi from "@pulumi/pulumi";

export const PROJECT = "example-signer-project";
export const PROJECT_NUMBER = "123456789012";
export const REGION = "europe-west1";
export const ENGINE = "engine@example-app-project.iam.gserviceaccount.com";
export const SIGNER = `signer@${PROJECT}.iam.gserviceaccount.com`;
export const DIGEST = `sha256:${"ab".repeat(32)}`;

/** The first deploy: no image yet, no secret version. */
export const FIRST_DEPLOY: Record<string, string> = {
  "gcp:project": PROJECT,
  "signer:region": REGION,
  "signer:engineServiceAccount": ENGINE,
  "signer:alertPhoneNumber": "+10000000000",
  "signer:alertEmail": "owner@example.com",
  "signer:nodeEndpoints": JSON.stringify([
    { chainId: 8453, secretName: "signer-node-base" },
    { chainId: 4663, secretName: "signer-node-robinhood" },
  ]),
};

/** The service running, no wallet being created. */
export const RUNNING: Record<string, string> = {
  ...FIRST_DEPLOY,
  "signer:nodeEndpoints": JSON.stringify([
    { chainId: 8453, secretName: "signer-node-base", version: 1 },
    { chainId: 4663, secretName: "signer-node-robinhood", version: 3 },
  ]),
  "signer:imageDigest": DIGEST,
  "signer:configFile": "config/live.json",
};

export const CREATING: Record<string, string> = { ...RUNNING, "signer:walletCreation": "trading" };

/** An import's outcome stayed unknown, and the wallet is created again in a second key. */
export const CREATING_IN_A_SECOND_KEY: Record<string, string> = {
  ...RUNNING,
  "signer:walletKeys": JSON.stringify(["trading", "trading-2"]),
  "signer:walletCreation": "trading-2",
};

export interface Declared {
  readonly type: string;
  readonly name: string;
  readonly inputs: Record<string, unknown>;
  readonly protect: boolean;
}

export interface Run {
  readonly resources: Declared[];
  readonly outputs: Record<string, unknown>;
  /** The resources of a type, e.g. `kms/cryptoKey:CryptoKey`. */
  readonly ofType: (type: string) => Declared[];
  readonly one: (type: string) => Declared;
}

export async function run(config: Record<string, string>): Promise<Run> {
  const resources: Declared[] = [];
  const protectedNames = new Set<string>();
  let declared = 0;

  pulumi.runtime.setAllConfig(config);
  await pulumi.runtime.setMocks(
    {
      newResource({ type, name, inputs }) {
        const given = inputs as Record<string, unknown>;
        if (type !== "pulumi:pulumi:Stack") {
          resources.push({ type, name, inputs: given, protect: protectedNames.has(`${type}::${name}`) });
        }
        return { id: `${name}-id`, state: { ...given, ...computed(type, name, given) } };
      },
      call({ token, inputs }) {
        const given = inputs as Record<string, unknown>;
        if (token === "gcp:organizations/getIAMPolicy:getIAMPolicy") return { policyData: JSON.stringify({ bindings: given.bindings }) };
        if (token === "gcp:organizations/getProject:getProject") return { ...given, number: PROJECT_NUMBER };
        throw new Error(`the program calls ${token}, which the harness does not know`);
      },
    },
    "signer",
    "live",
    false,
  );

  // A value refused inside an `apply` rejects the resources that use it, where
  // nobody awaits: collected here, the first one fails the run.
  const rejections: unknown[] = [];
  const before = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => void rejections.push(reason));
  try {
    const { default: program } = await import("../index.ts");
    let failure: unknown;
    const outputs = (await pulumi.runtime.runInPulumiStack(() => {
      pulumi.runtime.registerStackTransformation(({ type, name, opts }) => {
        if (type !== "pulumi:pulumi:Stack") declared += 1;
        if (opts.protect === true) protectedNames.add(`${type}::${name}`);
        return undefined;
      });
      // Kept and thrown below: rejecting here would end the test's process.
      try {
        return Promise.resolve(program());
      } catch (error) {
        failure = error;
        return Promise.resolve({});
      }
    })) as Record<string, unknown>;
    // The mocks register asynchronously: wait for every declared resource.
    for (let i = 0; i < 400 && rejections.length === 0 && resources.length < declared; i++) await sleep(5);
    await sleep(20);
    if (failure !== undefined) throw toError(failure);
    if (rejections.length > 0) throw toError(rejections[0]);
    if (resources.length < declared) throw new Error(`${declared} resources declared, ${resources.length} registered`);

    const ofType = (type: string) => resources.filter((resource) => resource.type === `gcp:${type}`);
    return {
      resources,
      outputs: (await settled(outputs)) as Record<string, unknown>,
      ofType,
      one: (type) => {
        const [found, ...others] = ofType(type);
        if (found === undefined || others.length > 0) throw new Error(`not exactly one resource of type ${type}`);
        return found;
      },
    };
  } finally {
    process.removeAllListeners("unhandledRejection");
    for (const listener of before) process.on("unhandledRejection", listener);
  }
}

/** What the cloud would answer for the values the program reads back. */
function computed(type: string, name: string, inputs: Record<string, unknown>): Record<string, unknown> {
  switch (type) {
    case "gcp:serviceaccount/account:Account": {
      const email = `${String(inputs.accountId)}@${PROJECT}.iam.gserviceaccount.com`;
      return { email, member: `serviceAccount:${email}` };
    }
    case "gcp:projects/iAMCustomRole:IAMCustomRole":
      return { name: `projects/${PROJECT}/roles/${String(inputs.roleId)}` };
    case "gcp:monitoring/notificationChannel:NotificationChannel":
      return { name: `projects/${PROJECT}/notificationChannels/${name}` };
    default:
      return {};
  }
}

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const settled = (value: unknown) => new Promise((resolve) => (pulumi.output(value) as pulumi.Output<unknown>).apply(resolve));
const toError = (reason: unknown) => (reason instanceof Error ? reason : new Error(String(reason)));
