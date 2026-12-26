// The trading policy's part of a chain's configuration (ADR-003 sections 6, 7
// and 9): the routers with their template, the reserve assets, the listed
// tokens with their pools and tolerances, the pool that prices ether, and the
// budget for unlisted tokens. Read strictly, like the rest of the file
// (config.ts): an unknown field, a missing one or an inconsistent value
// refuses the start.

import { zeroAddress, type Address } from "viem";
import { address, asArray, asObject, decimal, exactFields, InvalidInput, safeInteger } from "./strict-json.js";

/** The templates this release holds (section 7). A new one is a new release. */
export const TEMPLATES = ["universal-router-2.1.2", "aerodrome-router"] as const;
export type TemplateName = (typeof TEMPLATES)[number];

export type RouterConfig =
  | {
      readonly template: "universal-router-2.1.2";
      readonly address: Address;
      /** Permit2, through which this router pulls the wallet's tokens. */
      readonly permit2: Address;
    }
  | {
      readonly template: "aerodrome-router";
      readonly address: Address;
      /** The pool factory every route must name (the router's default factory). */
      readonly poolFactory: Address;
    };

/** Native ether is the zero address, as Uniswap v4 writes it. */
export const NATIVE = zeroAddress;

export interface ReserveAsset {
  readonly token: Address;
  /** A dollar stablecoin is valued at one dollar a unit; ether through its listed pool. */
  readonly kind: "dollar-stablecoin" | "ether";
  readonly decimals: number;
}

export type ListedPool =
  | { readonly kind: "uniswap-v2"; readonly pair: Address }
  | { readonly kind: "aerodrome-v2"; readonly pool: Address }
  | {
      readonly kind: "uniswap-v4";
      /** Uniswap's V4Quoter on this chain. */
      readonly quoter: Address;
      readonly fee: number;
      readonly tickSpacing: number;
      readonly hooks: Address;
    };

export interface ListedToken {
  readonly token: Address;
  /** The listed pool's other asset: the only one this token trades against. */
  readonly otherAsset: Address;
  readonly pool: ListedPool;
  /** How far below the signer's own quote a minimum may be, in basis points. */
  readonly toleranceBps: number;
}

export interface Budget {
  /** Whole dollars the wallet may spend on unlisted tokens in any window. */
  readonly dollars: bigint;
  /** The rolling window, in seconds. */
  readonly windowSeconds: number;
}

export interface TradeConfig {
  readonly routers: readonly RouterConfig[];
  readonly reserveAssets: readonly ReserveAsset[];
  readonly listedTokens: readonly ListedToken[];
  /** The listed token whose pool values ether in dollars; null when no reserve asset is ether. */
  readonly etherPricedBy: Address | null;
  readonly budget: Budget;
}

export const TRADE_FIELDS = ["routers", "reserveAssets", "listedTokens", "etherPricedBy", "budget"] as const;

const MAX_TOLERANCE_BPS = 9_999;
const MIN_WINDOW_SECONDS = 60;
const MAX_WINDOW_SECONDS = 30 * 24 * 3600;
const UINT24_MAX = 0xff_ffff;
const INT24_MAX = 0x7f_ffff;

export function readTradeConfig(raw: Record<string, unknown>, where: string): TradeConfig {
  const routers = asArray(raw.routers, `${where}.routers`).map((r, i) => readRouter(r, `${where}.routers[${i}]`));
  noDuplicates(routers.map((r) => r.address.toLowerCase()), `${where}.routers`);

  const reserveAssets = asArray(raw.reserveAssets, `${where}.reserveAssets`).map((r, i) =>
    readReserveAsset(r, `${where}.reserveAssets[${i}]`),
  );
  noDuplicates(reserveAssets.map((r) => r.token.toLowerCase()), `${where}.reserveAssets`);

  const listedTokens = asArray(raw.listedTokens, `${where}.listedTokens`).map((t, i) =>
    readListedToken(t, `${where}.listedTokens[${i}]`),
  );
  noDuplicates(listedTokens.map((t) => t.token.toLowerCase()), `${where}.listedTokens`);

  const etherPricedBy = raw.etherPricedBy === null ? null : address(raw.etherPricedBy, `${where}.etherPricedBy`);
  checkEtherPricing(etherPricedBy, reserveAssets, listedTokens, where);

  return { routers, reserveAssets, listedTokens, etherPricedBy, budget: readBudget(raw.budget, `${where}.budget`) };
}

function readRouter(json: unknown, where: string): RouterConfig {
  const raw = asObject(json, where);
  const template = raw.template;
  if (template === "universal-router-2.1.2") {
    exactFields(raw, ["template", "address", "permit2"], where);
    return { template, address: address(raw.address, `${where}.address`), permit2: address(raw.permit2, `${where}.permit2`) };
  }
  if (template === "aerodrome-router") {
    exactFields(raw, ["template", "address", "poolFactory"], where);
    return {
      template,
      address: address(raw.address, `${where}.address`),
      poolFactory: address(raw.poolFactory, `${where}.poolFactory`),
    };
  }
  throw new InvalidInput(`${where}.template must be one of ${TEMPLATES.join(", ")}`);
}

function readReserveAsset(json: unknown, where: string): ReserveAsset {
  const raw = asObject(json, where);
  exactFields(raw, ["token", "kind", "decimals"], where);
  const token = address(raw.token, `${where}.token`);
  const decimals = safeInteger(raw.decimals, 0, `${where}.decimals`);
  if (raw.kind === "ether") {
    if (decimals !== 18) throw new InvalidInput(`${where}.decimals must be 18 for ether`);
    return { token, kind: "ether", decimals };
  }
  if (raw.kind === "dollar-stablecoin") {
    if (token === NATIVE) throw new InvalidInput(`${where}.token: the native coin is not a stablecoin`);
    if (decimals > 36) throw new InvalidInput(`${where}.decimals must be at most 36`);
    return { token, kind: "dollar-stablecoin", decimals };
  }
  throw new InvalidInput(`${where}.kind must be dollar-stablecoin or ether`);
}

function readListedToken(json: unknown, where: string): ListedToken {
  const raw = asObject(json, where);
  exactFields(raw, ["token", "otherAsset", "pool", "toleranceBps"], where);
  const token = address(raw.token, `${where}.token`);
  const otherAsset = address(raw.otherAsset, `${where}.otherAsset`);
  if (token === otherAsset) throw new InvalidInput(`${where}.otherAsset must differ from the token`);
  const pool = readPool(raw.pool, `${where}.pool`);
  // Only Uniswap v4 pools hold the native coin; the v2-style pools hold ERC-20s.
  if (pool.kind !== "uniswap-v4" && (token === NATIVE || otherAsset === NATIVE)) {
    throw new InvalidInput(`${where}: a ${pool.kind} pool holds no native coin`);
  }
  const toleranceBps = safeInteger(raw.toleranceBps, 0, `${where}.toleranceBps`);
  if (toleranceBps > MAX_TOLERANCE_BPS) throw new InvalidInput(`${where}.toleranceBps must be below 10000`);
  return { token, otherAsset, pool, toleranceBps };
}

function readPool(json: unknown, where: string): ListedPool {
  const raw = asObject(json, where);
  if (raw.kind === "uniswap-v2") {
    exactFields(raw, ["kind", "pair"], where);
    return { kind: "uniswap-v2", pair: address(raw.pair, `${where}.pair`) };
  }
  if (raw.kind === "aerodrome-v2") {
    exactFields(raw, ["kind", "pool"], where);
    return { kind: "aerodrome-v2", pool: address(raw.pool, `${where}.pool`) };
  }
  if (raw.kind === "uniswap-v4") {
    exactFields(raw, ["kind", "quoter", "fee", "tickSpacing", "hooks"], where);
    const fee = safeInteger(raw.fee, 0, `${where}.fee`);
    if (fee > UINT24_MAX) throw new InvalidInput(`${where}.fee must fit in 24 bits`);
    const tickSpacing = safeInteger(raw.tickSpacing, 1, `${where}.tickSpacing`);
    if (tickSpacing > INT24_MAX) throw new InvalidInput(`${where}.tickSpacing must fit in a signed 24-bit integer`);
    return {
      kind: "uniswap-v4",
      quoter: address(raw.quoter, `${where}.quoter`),
      fee,
      tickSpacing,
      hooks: address(raw.hooks, `${where}.hooks`),
    };
  }
  throw new InvalidInput(`${where}.kind must be uniswap-v2, aerodrome-v2 or uniswap-v4`);
}

/**
 * "Ether is valued through its own listed pool" (section 6). Where ether is a
 * reserve asset, one listed token must be ether (native or wrapped) with a
 * dollar stablecoin as its pool's other asset; it is named here. Where no
 * reserve asset is ether, nothing is named.
 */
function checkEtherPricing(
  etherPricedBy: Address | null,
  reserveAssets: readonly ReserveAsset[],
  listedTokens: readonly ListedToken[],
  where: string,
): void {
  const etherReserves = reserveAssets.filter((r) => r.kind === "ether");
  if (etherReserves.length === 0) {
    if (etherPricedBy !== null) throw new InvalidInput(`${where}.etherPricedBy must be null: no reserve asset is ether`);
    return;
  }
  if (etherPricedBy === null) throw new InvalidInput(`${where}.etherPricedBy must name ether's listed token`);
  const listed = listedTokens.find((t) => t.token === etherPricedBy);
  if (listed === undefined || !etherReserves.some((r) => r.token === listed.token)) {
    throw new InvalidInput(`${where}.etherPricedBy must be a listed token that is an ether reserve asset`);
  }
  const other = reserveAssets.find((r) => r.token === listed.otherAsset);
  if (other?.kind !== "dollar-stablecoin") {
    throw new InvalidInput(`${where}.etherPricedBy: its pool's other asset must be a dollar-stablecoin reserve asset`);
  }
}

function readBudget(json: unknown, where: string): Budget {
  const raw = asObject(json, where);
  exactFields(raw, ["dollars", "windowSeconds"], where);
  const dollars = decimal(raw.dollars, 10n ** 12n, `${where}.dollars`);
  const windowSeconds = safeInteger(raw.windowSeconds, MIN_WINDOW_SECONDS, `${where}.windowSeconds`);
  if (windowSeconds > MAX_WINDOW_SECONDS) throw new InvalidInput(`${where}.windowSeconds must be at most 30 days`);
  return { dollars, windowSeconds };
}

function noDuplicates(values: readonly string[], what: string): void {
  if (new Set(values).size !== values.length) throw new InvalidInput(`${what} hold a duplicate`);
}

export function findRouter(trade: TradeConfig, target: Address): RouterConfig | undefined {
  return trade.routers.find((router) => router.address === target);
}

export function findListed(trade: TradeConfig, token: Address): ListedToken | undefined {
  return trade.listedTokens.find((listed) => listed.token === token);
}

export function findReserve(trade: TradeConfig, token: Address): ReserveAsset | undefined {
  return trade.reserveAssets.find((reserve) => reserve.token === token);
}
