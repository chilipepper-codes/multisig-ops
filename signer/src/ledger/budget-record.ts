// The budget for unlisted tokens, as the ledger holds it (ADR-003 section 6;
// README, "The budget").
//
//   budgets/{address}-{chain}
//       one per (account, chain): the debits still inside the rolling window,
//       each the buy's attempt id, when it was first signed, and the dollars
//       it spent, in micro-dollars. Written in the same commit as the buy's
//       nonce claims, on the version read (or "must not exist"), so that two
//       buys cannot both pass a budget that fits one.

import type { Address } from "viem";
import { MalformedRecord } from "./records.js";
import type { DocumentData } from "./store.js";

export const BUDGETS = "budgets";

export interface Debit {
  readonly attemptId: string;
  /** ISO time the buy was first claimed. */
  readonly at: string;
  readonly microDollars: bigint;
}

export function budgetId(address: Address, chainId: number): string {
  return `${address.toLowerCase()}-${chainId}`;
}

export function encodeBudget(debits: readonly Debit[]): DocumentData {
  return {
    debits: JSON.stringify(debits.map((d) => ({ attemptId: d.attemptId, at: d.at, microDollars: d.microDollars.toString() }))),
  };
}

export function decodeBudget(data: DocumentData): Debit[] {
  const text = data.debits;
  if (typeof text !== "string") throw new MalformedRecord("budget debits are missing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MalformedRecord("budget debits are not JSON");
  }
  if (!Array.isArray(parsed)) throw new MalformedRecord("budget debits are not a list");
  return parsed.map((entry: unknown) => {
    const d = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const { attemptId, at, microDollars } = d;
    if (
      typeof attemptId !== "string" ||
      typeof at !== "string" ||
      Number.isNaN(Date.parse(at)) ||
      typeof microDollars !== "string" ||
      !/^(?:0|[1-9][0-9]*)$/.test(microDollars)
    ) {
      throw new MalformedRecord("a budget debit is malformed");
    }
    return { attemptId, at, microDollars: BigInt(microDollars) };
  });
}
