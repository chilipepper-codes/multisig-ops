// Hand-written validation for JSON read from outside: the request body and the
// configuration file. No schema library (ADR-003 section 1). Every helper
// either returns the value it was asked for or throws InvalidInput naming
// where the input went wrong.

import { getAddress, isAddress, type Address } from "viem";

export class InvalidInput extends Error {}

export function asObject(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInput(`${where} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw new InvalidInput(`${where} must be an array`);
  return value as unknown[];
}

/** No unknown field and no missing one. */
export function exactFields(value: Record<string, unknown>, fields: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new InvalidInput(`${where} has an unknown field \`${key}\``);
  }
  for (const field of fields) {
    if (!(field in value)) throw new InvalidInput(`${where} is missing \`${field}\``);
  }
}

export function matching(value: unknown, regex: RegExp, where: string): string {
  if (typeof value !== "string" || !regex.test(value)) throw new InvalidInput(`${where} is not valid`);
  return value;
}

export function safeInteger(value: unknown, minimum: number, where: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new InvalidInput(`${where} must be an integer of at least ${minimum}`);
  }
  return value;
}

/** A non-negative integer written as a decimal string, at most `maximum`. */
export function decimal(value: unknown, maximum: bigint, where: string): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new InvalidInput(`${where} must be a decimal string`);
  }
  const parsed = BigInt(value);
  if (parsed > maximum) throw new InvalidInput(`${where} is out of range`);
  return parsed;
}

/** A 20-byte address; a mixed-case one must carry a valid checksum. Returned checksummed. */
export function address(value: unknown, where: string): Address {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value) || !isAddress(value)) {
    throw new InvalidInput(`${where} is not a valid address`);
  }
  return getAddress(value);
}

export const MAX_UINT256 = (1n << 256n) - 1n;
export const MAX_UINT64 = (1n << 64n) - 1n;
