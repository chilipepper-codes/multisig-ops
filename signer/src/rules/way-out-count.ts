// Ways out are counted (ADR-003 section 5; owner, 2026-12-10): at most
// `wayOutMaxPerHour` per wallet and chain in any rolling hour.
//
// The count is kept in the service's memory and reads nothing else: no
// ledger, no chain, no price, no I/O, so it cannot fail. A restart empties it,
// and two instances would each keep their own, which is why the service runs
// as one instance.
//
// A slot is reserved synchronously, before the key is asked, so that requests
// running at the same time cannot overshoot; it is given back when no
// signature came of it. A slot is held for one hour from the moment it was
// reserved, and is free again exactly one hour later.

import type { Address } from "viem";

export const WAY_OUT_COUNT_WINDOW_MS = 3_600_000;

/** A slot held for one way out, until it is signed (kept) or given back. */
export interface WayOutSlot {
  readonly key: string;
  readonly at: number;
}

export class WayOutCount {
  /** The slots held per wallet and chain, in the order they were reserved. */
  private readonly slots = new Map<string, WayOutSlot[]>();

  constructor(private readonly now: () => Date) {}

  /** Reserves a slot now, or says when the next one is free. */
  reserve(address: Address, chainId: number, maxPerHour: number): WayOutSlot | { readonly freeAt: Date } {
    const key = countKey(address, chainId);
    const now = this.now().getTime();
    const held = this.held(key, now);
    if (held.length >= maxPerHour) {
      // The next slot frees when the slot that brings the count under the limit leaves the hour.
      const times = held.map((slot) => slot.at).sort((a, b) => a - b);
      const leaving = times[held.length - maxPerHour] as number;
      return { freeAt: new Date(leaving + WAY_OUT_COUNT_WINDOW_MS) };
    }
    const slot = { key, at: now };
    held.push(slot);
    this.slots.set(key, held);
    return slot;
  }

  /** Gives a slot back: its request got no signature. */
  release(slot: WayOutSlot): void {
    const held = this.slots.get(slot.key) ?? [];
    this.slots.set(slot.key, held.filter((other) => other !== slot));
  }

  /** The ways out signed (or being signed) in the last hour. */
  inLastHour(address: Address, chainId: number): number {
    return this.held(countKey(address, chainId), this.now().getTime()).length;
  }

  private held(key: string, now: number): WayOutSlot[] {
    return (this.slots.get(key) ?? []).filter((slot) => slot.at + WAY_OUT_COUNT_WINDOW_MS > now);
  }
}

function countKey(address: Address, chainId: number): string {
  return `${address.toLowerCase()}-${chainId}`;
}
