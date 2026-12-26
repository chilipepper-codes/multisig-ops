// The instance's configuration: one JSON file per instance in this repository,
// validated at startup (ADR-003 section 9). The service refuses to start on an
// unknown field, a missing one, or (in start.ts) an account whose configured
// address is not the one its key gives.
//
// An account has one of two shapes (section 8, the wallet's creation):
//   - it has a key: `address` and `kmsKeyVersion`;
//   - it is being created: `kmsCryptoKey`, the empty import-only key its seed's
//     key is imported into, and no address yet.
// Any other mix refuses the start. The two are kept in two lists, so that no
// code that signs can be handed an account without an address.
//
// The trading policy's fields of section 9 (routers, reserve assets, listed
// tokens, the budget) are read in trade-config.ts.

import { zeroAddress, type Address } from "viem";
import {
  address,
  asArray,
  asObject,
  decimal,
  exactFields,
  InvalidInput,
  matching,
  MAX_UINT256,
  MAX_UINT64,
  safeInteger,
} from "./strict-json.js";
import { readTradeConfig, TRADE_FIELDS, type TradeConfig } from "./trade-config.js";

/** The account kinds this release knows. Phase 6 adds the Safe's app key. */
export const ACCOUNT_KINDS = ["trading-wallet"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export interface ChainConfig {
  readonly chainId: number;
  readonly name: string;
  /** The wallet's destination list: where a way out may send funds (D26). */
  readonly destinations: readonly Address[];
  /** The fee ceiling for trades, per chain (section 5). Ways out have their own bound, below. */
  readonly tradeMaxFeePerGasWei: bigint;
  /** The cap on a trade's gas limit, per chain (section 5, "What the ceiling must cover"). */
  readonly tradeMaxGas: bigint;
  /**
   * A way out's own fee bound (section 5; owner, 2026-12-10): a fixed number
   * read at start, never a figure computed from prices. Past it, the owner
   * signs with break-glass or uses the seed.
   */
  readonly wayOutMaxFeePerGasWei: bigint;
  readonly wayOutMaxGas: bigint;
  /**
   * Spenders an approval reset is signed for besides the listed routers and
   * their Permit2 (section 6, "The approval reset is signed for known
   * spenders only"): routers taken off the list since, kept for revoking only.
   */
  readonly revokeOnlySpenders: readonly Address[];
  /** The Secret Manager secret holding this chain's node endpoint; its value is never in a file. */
  readonly nodeEndpointSecret: string;
  /** Routers, reserve assets, listed tokens, the budget (trade-config.ts). */
  readonly trade: TradeConfig;
}

export interface AccountConfig {
  /** The name the engine and the app use for the account, e.g. `trading`. */
  readonly id: string;
  readonly kind: AccountKind;
  /** The address its key gives; checked against the key at startup. */
  readonly address: Address;
  /** projects/…/locations/…/keyRings/…/cryptoKeys/…/cryptoKeyVersions/… */
  readonly kmsKeyVersion: string;
  readonly chains: readonly ChainConfig[];
}

/** An account whose key is still to be imported (section 8). It signs nothing. */
export interface AccountBeingCreated {
  readonly id: string;
  readonly kind: AccountKind;
  /** projects/…/locations/…/keyRings/…/cryptoKeys/…, without a version. The import job goes in its key ring. */
  readonly kmsCryptoKey: string;
  /** Read and checked now, so that pinning the address later changes nothing else. */
  readonly chains: readonly ChainConfig[];
}

export interface SignerConfig {
  /** A label for logs and the accounts endpoint, e.g. `test` or `live`. */
  readonly instance: string;
  /** The audience the callers' identity tokens must carry: the service's URL. */
  readonly audience: string;
  /** The service accounts allowed to call (the engine's). */
  readonly callers: readonly string[];
  readonly firestore: { readonly project: string; readonly database: string };
  /** The accounts that have a key. */
  readonly accounts: readonly AccountConfig[];
  readonly accountsBeingCreated: readonly AccountBeingCreated[];
}

export class ConfigError extends Error {}

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const KEY_VERSION =
  /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]{1,63}\/cryptoKeys\/[A-Za-z0-9_-]{1,63}\/cryptoKeyVersions\/[1-9][0-9]*$/;
// The key's own name is held to 50 characters here (KMS allows 63), so that the
// import jobs' names, made from it, fit KMS's 63 (creation/wallet-creation.ts).
const CRYPTO_KEY =
  /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]{1,63}\/cryptoKeys\/[A-Za-z0-9_-]{1,50}$/;
const GCP_PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const FIRESTORE_DATABASE = /^(?:\(default\)|[a-z][a-z0-9-]{2,61}[a-z0-9])$/;
const SECRET_NAME = /^[A-Za-z0-9_-]{1,255}$/;
const HTTPS_URL = /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._~/-]*)?$/;

export function parseConfig(json: unknown): SignerConfig {
  try {
    return readConfig(json);
  } catch (error) {
    if (error instanceof InvalidInput) throw new ConfigError(`configuration: ${error.message}`);
    throw error;
  }
}

function readConfig(json: unknown): SignerConfig {
  const raw = asObject(json, "the configuration");
  exactFields(raw, ["instance", "audience", "callers", "firestore", "accounts"], "the configuration");

  const callers = asArray(raw.callers, "callers").map((caller, i) => matching(caller, EMAIL, `callers[${i}]`));
  if (callers.length === 0) throw new InvalidInput("callers must name at least one service account");
  noDuplicates(callers, "callers");

  const firestoreRaw = asObject(raw.firestore, "firestore");
  exactFields(firestoreRaw, ["project", "database"], "firestore");

  const read = asArray(raw.accounts, "accounts").map((account, i) => readAccount(account, `accounts[${i}]`));
  if (read.length === 0) throw new InvalidInput("accounts must hold at least one account");
  const accounts = read.filter((account) => "address" in account);
  const accountsBeingCreated = read.filter((account) => "kmsCryptoKey" in account);
  noDuplicates(read.map((a) => a.id), "account ids");
  noDuplicates(accounts.map((a) => a.address.toLowerCase()), "account addresses");
  // A wallet is never created into a key that another account uses.
  noDuplicates(accountsBeingCreated.map((a) => a.kmsCryptoKey), "the crypto keys of the accounts being created");
  const keysInUse = accounts.map((a) => a.kmsKeyVersion.split("/cryptoKeyVersions/")[0]);
  if (accountsBeingCreated.some((a) => keysInUse.includes(a.kmsCryptoKey))) {
    throw new InvalidInput("an account being created names the crypto key of an account that has a key");
  }

  return {
    instance: matching(raw.instance, ID, "instance"),
    audience: matching(raw.audience, HTTPS_URL, "audience"),
    callers,
    firestore: {
      project: matching(firestoreRaw.project, GCP_PROJECT, "firestore.project"),
      database: matching(firestoreRaw.database, FIRESTORE_DATABASE, "firestore.database"),
    },
    accounts,
    accountsBeingCreated,
  };
}

function readAccount(json: unknown, where: string): AccountConfig | AccountBeingCreated {
  const raw = asObject(json, where);
  const beingCreated = "kmsCryptoKey" in raw;
  if (beingCreated && ("address" in raw || "kmsKeyVersion" in raw)) {
    throw new InvalidInput(
      `${where} must name either \`address\` and \`kmsKeyVersion\` (it has a key) or \`kmsCryptoKey\` (it is being created), not both`,
    );
  }
  exactFields(raw, beingCreated ? ["id", "kind", "kmsCryptoKey", "chains"] : ["id", "kind", "address", "kmsKeyVersion", "chains"], where);
  const kind = raw.kind;
  if (typeof kind !== "string" || !(ACCOUNT_KINDS as readonly string[]).includes(kind)) {
    throw new InvalidInput(`${where}.kind must be one of ${ACCOUNT_KINDS.join(", ")}`);
  }
  const accountAddress = beingCreated ? undefined : address(raw.address, `${where}.address`);
  const chains = asArray(raw.chains, `${where}.chains`).map((chain, i) =>
    readChain(chain, `${where}.chains[${i}]`, accountAddress),
  );
  if (chains.length === 0) throw new InvalidInput(`${where}.chains must hold at least one chain`);
  noDuplicates(chains.map((c) => String(c.chainId)), `${where} chain ids`);
  const common = { id: matching(raw.id, ID, `${where}.id`), kind: kind as AccountKind, chains };
  if (accountAddress === undefined) {
    return { ...common, kmsCryptoKey: matching(raw.kmsCryptoKey, CRYPTO_KEY, `${where}.kmsCryptoKey`) };
  }
  return {
    ...common,
    address: accountAddress,
    kmsKeyVersion: matching(raw.kmsKeyVersion, KEY_VERSION, `${where}.kmsKeyVersion`),
  };
}

function readChain(json: unknown, where: string, accountAddress: Address | undefined): ChainConfig {
  const raw = asObject(json, where);
  exactFields(raw, CHAIN_FIELDS, where);
  const destinations = asArray(raw.destinations, `${where}.destinations`).map((d, i) =>
    address(d, `${where}.destinations[${i}]`),
  );
  noDuplicates(destinations.map((d) => d.toLowerCase()), `${where}.destinations`);
  // The wallet itself is not a destination: a transfer to itself is the cancel,
  // which is recognised as such (README, "Choices"). An account being created
  // has no address yet; the check then runs when its address is pinned.
  if (accountAddress !== undefined && destinations.some((d) => d.toLowerCase() === accountAddress.toLowerCase())) {
    throw new InvalidInput(`${where}.destinations must not hold the wallet's own address`);
  }
  const fees = readFeeBounds(raw, where);
  const trade = readTradeConfig(raw, where);
  return {
    chainId: safeInteger(raw.chainId, 1, `${where}.chainId`),
    name: matching(raw.name, ID, `${where}.name`),
    destinations,
    ...fees,
    revokeOnlySpenders: readRevokeOnlySpenders(raw, trade, where),
    trade,
    nodeEndpointSecret: matching(raw.nodeEndpointSecret, SECRET_NAME, `${where}.nodeEndpointSecret`),
  };
}

const CHAIN_FIELDS = [
  "chainId",
  "name",
  "destinations",
  "tradeMaxFeePerGasWei",
  "tradeMaxGas",
  "wayOutMaxFeePerGasWei",
  "wayOutMaxGas",
  "revokeOnlySpenders",
  "nodeEndpointSecret",
  ...TRADE_FIELDS,
] as const;

/** The least gas any transaction takes: a gas limit below it is a mistake. */
const MIN_GAS = 21_000n;

/**
 * The fee bounds of section 5, for trades and for ways out. Two checks tie
 * them together (README, "Choices"): a way out's fee ceiling is at least 110%
 * of the trade's, so that a cancel can always replace a trade stuck at the
 * trade's ceiling (nodes ask a replacement for 10% more); and every gas cap
 * allows at least a plain transfer.
 */
function readFeeBounds(
  raw: Record<string, unknown>,
  where: string,
): Pick<ChainConfig, "tradeMaxFeePerGasWei" | "tradeMaxGas" | "wayOutMaxFeePerGasWei" | "wayOutMaxGas"> {
  const tradeMaxFeePerGasWei = decimal(raw.tradeMaxFeePerGasWei, MAX_UINT256, `${where}.tradeMaxFeePerGasWei`);
  if (tradeMaxFeePerGasWei === 0n) throw new InvalidInput(`${where}.tradeMaxFeePerGasWei must be above zero`);
  const wayOutMaxFeePerGasWei = decimal(raw.wayOutMaxFeePerGasWei, MAX_UINT256, `${where}.wayOutMaxFeePerGasWei`);
  if (wayOutMaxFeePerGasWei * 10n < tradeMaxFeePerGasWei * 11n) {
    throw new InvalidInput(`${where}.wayOutMaxFeePerGasWei must be at least 110% of tradeMaxFeePerGasWei`);
  }
  const tradeMaxGas = decimal(raw.tradeMaxGas, MAX_UINT64, `${where}.tradeMaxGas`);
  const wayOutMaxGas = decimal(raw.wayOutMaxGas, MAX_UINT64, `${where}.wayOutMaxGas`);
  if (tradeMaxGas < MIN_GAS) throw new InvalidInput(`${where}.tradeMaxGas must be at least ${MIN_GAS}`);
  if (wayOutMaxGas < MIN_GAS) throw new InvalidInput(`${where}.wayOutMaxGas must be at least ${MIN_GAS}`);
  return { tradeMaxFeePerGasWei, tradeMaxGas, wayOutMaxFeePerGasWei, wayOutMaxGas };
}

/**
 * The spenders kept for revoking only. An address that is already a known
 * spender (a listed router, or the Permit2 a listed router names) is refused
 * as a mistake: a router taken off the list is moved here, not copied.
 */
function readRevokeOnlySpenders(raw: Record<string, unknown>, trade: TradeConfig, where: string): readonly Address[] {
  const spenders = asArray(raw.revokeOnlySpenders, `${where}.revokeOnlySpenders`).map((s, i) =>
    address(s, `${where}.revokeOnlySpenders[${i}]`),
  );
  noDuplicates(spenders.map((s) => s.toLowerCase()), `${where}.revokeOnlySpenders`);
  if (spenders.includes(zeroAddress)) throw new InvalidInput(`${where}.revokeOnlySpenders must not hold the zero address`);
  const routerSpenders = trade.routers.flatMap((r) => (r.template === "universal-router-2.1.2" ? [r.address, r.permit2] : [r.address]));
  if (spenders.some((s) => routerSpenders.includes(s))) {
    throw new InvalidInput(`${where}.revokeOnlySpenders must not hold a listed router or its Permit2`);
  }
  return spenders;
}

function noDuplicates(values: readonly string[], what: string): void {
  if (new Set(values).size !== values.length) throw new InvalidInput(`${what} hold a duplicate`);
}

/** The account by that name that has a key; never one being created. */
export function findAccount(config: SignerConfig, id: string): AccountConfig | undefined {
  return config.accounts.find((account) => account.id === id);
}

export function findAccountBeingCreated(config: SignerConfig, id: string): AccountBeingCreated | undefined {
  return config.accountsBeingCreated.find((account) => account.id === id);
}

export function findChain(account: AccountConfig, chainId: number): ChainConfig | undefined {
  return account.chains.find((chain) => chain.chainId === chainId);
}
