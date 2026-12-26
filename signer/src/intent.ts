// The intent the engine sends (portfolio-tools ADR-014, "The boundary"): the
// attempt id, chain, account, target, calldata, value, gas limit, fees and
// nonce. This file reads a request body into intents, strictly: an unknown
// field, a missing one or a value out of range is refused, never guessed.
//
// Wire form, chosen here (ADR-003 is silent on it; README "Choices"):
//   { "intents": [ {
//       "attemptId": "…", "account": "trading", "chainId": 8453,
//       "to": "0x…", "data": "0x…", "value": "0", "gas": "210000",
//       "maxFeePerGas": "…", "maxPriorityFeePerGas": "…", "nonce": 7 } ] }
// Amounts are decimal strings (they exceed JavaScript's safe integers); the
// chain id and the nonce are JSON integers.

import {
  encodeAbiParameters,
  keccak256,
  serializeTransaction,
  type Address,
  type Hex,
  type TransactionSerializableEIP1559,
} from "viem";
import {
  address,
  asObject,
  decimal,
  exactFields,
  InvalidInput,
  matching,
  MAX_UINT256,
  MAX_UINT64,
  safeInteger,
} from "./strict-json.js";

export interface Intent {
  readonly attemptId: string;
  readonly account: string;
  readonly chainId: number;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly gas: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly nonce: number;
}

/** What an attempt id may be: also how the status endpoint reads one from its path. */
export const ATTEMPT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const INTENT_FIELDS = [
  "attemptId",
  "account",
  "chainId",
  "to",
  "data",
  "value",
  "gas",
  "maxFeePerGas",
  "maxPriorityFeePerGas",
  "nonce",
] as const;

/** Reads `{ "intents": [ … ] }`; the bundle rules are checked by the caller. */
export function parseSignRequest(body: unknown): Intent[] {
  const request = asObject(body, "the request");
  exactFields(request, ["intents"], "the request");
  const intents = request.intents;
  if (!Array.isArray(intents) || intents.length === 0) {
    throw new InvalidInput("`intents` must be a non-empty array");
  }
  return intents.map((intent: unknown, index) => parseIntent(intent, `intents[${index}]`));
}

function parseIntent(value: unknown, where: string): Intent {
  const raw = asObject(value, where);
  exactFields(raw, INTENT_FIELDS, where);
  return {
    attemptId: matching(raw.attemptId, ATTEMPT_ID, `${where}.attemptId`),
    account: matching(raw.account, /^[a-z][a-z0-9-]{0,62}$/, `${where}.account`),
    chainId: safeInteger(raw.chainId, 1, `${where}.chainId`),
    to: address(raw.to, `${where}.to`),
    data: matching(raw.data, /^0x(?:[0-9a-fA-F]{2})*$/, `${where}.data`).toLowerCase() as Hex,
    value: decimal(raw.value, MAX_UINT256, `${where}.value`),
    gas: decimal(raw.gas, MAX_UINT64, `${where}.gas`),
    maxFeePerGas: decimal(raw.maxFeePerGas, MAX_UINT256, `${where}.maxFeePerGas`),
    maxPriorityFeePerGas: decimal(raw.maxPriorityFeePerGas, MAX_UINT256, `${where}.maxPriorityFeePerGas`),
    nonce: safeInteger(raw.nonce, 0, `${where}.nonce`),
  };
}

/** The unsigned EIP-1559 transaction an intent describes. No access list. */
export function unsignedTransaction(intent: Intent): TransactionSerializableEIP1559 {
  return {
    type: "eip1559",
    chainId: intent.chainId,
    nonce: intent.nonce,
    to: intent.to,
    data: intent.data,
    value: intent.value,
    gas: intent.gas,
    maxFeePerGas: intent.maxFeePerGas,
    maxPriorityFeePerGas: intent.maxPriorityFeePerGas,
    accessList: [],
  };
}

/** Everything the intent says, the attempt id included: "the same intent". */
export function intentHash(intent: Intent): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "bytes" }],
      [intent.attemptId, serializeTransaction(unsignedTransaction(intent))],
    ),
  );
}

/**
 * What the transaction does, fees and nonce aside: "the same transaction"
 * of section 5's rule, which is never signed at two nonces.
 */
export function transactionContentHash(intent: Pick<Intent, "to" | "data" | "value">): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }, { type: "bytes" }],
      [intent.to, intent.value, intent.data],
    ),
  );
}
