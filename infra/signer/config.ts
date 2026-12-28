// The stack's configuration, read strictly: a wrong value stops the preview
// with a sentence instead of reaching Google. Pulumi.example.yaml shows every
// value; README.md says what each one is.

import * as pulumi from "@pulumi/pulumi";

/** One chain's node endpoint: the secret that holds its URL, and which version of it. */
export interface NodeEndpoint {
  readonly chainId: number;
  readonly secretName: string;
  /** Pinned, never `latest`: another endpoint is then a deploy, which raises an alert. */
  readonly version: number | undefined;
}

export interface StackConfig {
  readonly project: string;
  readonly region: string;
  /** The engine's service account, in the app's project: the one identity that may call the service. */
  readonly engineServiceAccount: string;
  readonly alertPhoneNumber: pulumi.Output<string>;
  readonly alertEmail: pulumi.Output<string>;
  readonly nodeEndpoints: readonly NodeEndpoint[];
  /** What the service runs; undefined on the very first deploy, before an image exists. */
  readonly release: { readonly imageDigest: string; readonly configFile: string } | undefined;
  /**
   * The wallet keys, by name, each empty until a wallet is imported into it. A
   * second name is added when an import's outcome stays unknown: the signer
   * never sends that import again, and the wallet is created in a new key.
   */
  readonly walletKeys: readonly string[];
  /** The key a wallet is being created in, only while it is (ADR-003 section 8). */
  readonly walletCreation: string | undefined;
}

export class InvalidConfig extends Error {}

const SERVICE_ACCOUNT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const CONFIG_FILE = /^config\/[a-z0-9.-]+\.json$/;
/** At most 50 characters: the signer names its import jobs `{key}-import-{n}`, and KMS allows 63. */
const WALLET_KEY = /^[A-Za-z0-9_-]{1,50}$/;
const SECRET = /^[A-Za-z0-9_-]{1,255}$/;
const PHONE_NUMBER = /^\+[1-9][0-9]{6,14}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function readConfig(): StackConfig {
  const config = new pulumi.Config("signer");
  const nodeEndpoints = readNodeEndpoints(config.requireObject<unknown>("nodeEndpoints"));

  const walletKeys = readWalletKeys(config.getObject<unknown>("walletKeys") ?? ["trading"]);
  const walletCreation = config.get("walletCreation");
  if (walletCreation !== undefined && !walletKeys.includes(walletCreation)) {
    throw new InvalidConfig("signer:walletCreation must name one of signer:walletKeys, or be absent when no wallet is being created");
  }

  const imageDigest = config.get("imageDigest");
  const configFile = config.get("configFile");
  if ((imageDigest === undefined) !== (configFile === undefined)) {
    throw new InvalidConfig("signer:imageDigest and signer:configFile are set together, or neither (the first deploy)");
  }
  const release =
    imageDigest === undefined || configFile === undefined
      ? undefined
      : {
          imageDigest: matching(imageDigest, DIGEST, "signer:imageDigest must be sha256: and 64 hexadecimal digits, never a tag"),
          configFile: matching(configFile, CONFIG_FILE, "signer:configFile must be a file of the image's config/ directory"),
        };
  if (release !== undefined && nodeEndpoints.some((endpoint) => endpoint.version === undefined)) {
    throw new InvalidConfig("signer:nodeEndpoints: every endpoint needs the version of its secret before the service is deployed");
  }

  return {
    project: new pulumi.Config("gcp").require("project"),
    region: matching(config.require("region"), /^[a-z]+-[a-z]+[0-9]+$/, "signer:region must be a region, e.g. europe-west1"),
    // Exactly one service account: the pattern leaves no way to write a group,
    // a user, allUsers or allAuthenticatedUsers here.
    engineServiceAccount: matching(
      config.require("engineServiceAccount"),
      SERVICE_ACCOUNT,
      "signer:engineServiceAccount must be a service account's address",
    ),
    alertPhoneNumber: config
      .requireSecret("alertPhoneNumber")
      .apply((value) => matching(value, PHONE_NUMBER, "signer:alertPhoneNumber must be + and digits, with the country code")),
    alertEmail: config.requireSecret("alertEmail").apply((value) => matching(value, EMAIL, "signer:alertEmail must be an e-mail address")),
    nodeEndpoints,
    release,
    walletKeys,
    walletCreation,
  };
}

function readWalletKeys(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new InvalidConfig("signer:walletKeys must list at least one key");
  const names = raw.map((name: unknown) => {
    if (typeof name !== "string") throw new InvalidConfig("signer:walletKeys must be a list of names");
    return matching(name, WALLET_KEY, "signer:walletKeys: a name is 1 to 50 letters, digits, - or _");
  });
  if (new Set(names).size !== names.length) throw new InvalidConfig("signer:walletKeys names a key twice");
  return names;
}

function readNodeEndpoints(raw: unknown): NodeEndpoint[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new InvalidConfig("signer:nodeEndpoints must list at least one chain");
  const endpoints = raw.map((entry: unknown): NodeEndpoint => {
    const { chainId, secretName, version, ...unknown } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (!isPositiveInteger(chainId)) throw new InvalidConfig("signer:nodeEndpoints: chainId must be a positive integer");
    if (typeof secretName !== "string" || !SECRET.test(secretName)) {
      // Not echoed: a URL pasted here by mistake holds the node's key.
      throw new InvalidConfig(`signer:nodeEndpoints: chain ${chainId}: secretName must be a secret's name, not its value`);
    }
    if (version !== undefined && !isPositiveInteger(version)) {
      throw new InvalidConfig(`signer:nodeEndpoints: chain ${chainId}: version must be the number of a secret version, not "latest"`);
    }
    if (Object.keys(unknown).length > 0) {
      throw new InvalidConfig(`signer:nodeEndpoints: chain ${chainId}: only chainId, secretName and version are known`);
    }
    return { chainId, secretName, version };
  });
  for (const field of ["chainId", "secretName"] as const) {
    if (new Set(endpoints.map((endpoint) => endpoint[field])).size !== endpoints.length) {
      throw new InvalidConfig(`signer:nodeEndpoints: two entries have the same ${field}`);
    }
  }
  return endpoints;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function matching(value: string, pattern: RegExp, message: string): string {
  if (!pattern.test(value)) throw new InvalidConfig(message);
  return value;
}
