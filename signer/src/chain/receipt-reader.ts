// A transaction's receipt, as the signer's own node reports it (ADR-003
// section 5, "A buy that reverted gets its budget back"). The credit rests on
// one fact only: a receipt for a transaction the signer signed for that buy,
// whose status says it reverted. Behind a small interface, like the nonce
// read: the JSON-RPC reader below, and a fake in tests.
//
// How a receipt reports its outcome (EIP-658, read on a fork of Base and of
// Robinhood Chain in test/fork/receipts.test.ts): `status` is "0x1" when the
// transaction succeeded and "0x0" when it reverted; a transaction the node
// does not know has no receipt (`null`). Anything else (no status, another
// value, a receipt for another hash, one without a block) is not read as
// either: the read fails, and a failed read credits nothing.
//
// The receipt is read at the latest block, like the quote. A reorganisation
// that turns a reverted buy into a landed one after its credit is the
// residual ADR-003 accepts on the first chains.

import type { Hex } from "viem";
import type { Fetch } from "../google/http.js";
import { JsonRpcEndpoints } from "./json-rpc.js";

export type ReceiptStatus = "success" | "reverted";

export interface ChainReceiptReader {
  /**
   * The outcome of the transaction with this hash, or null when the node
   * returns no receipt for it. Throws when the receipt cannot be read or is
   * not one it can read strictly.
   */
  receiptStatus(chainId: number, hash: Hex): Promise<ReceiptStatus | null>;
}

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;

/** Over the signer's own node endpoint per chain (json-rpc.ts). */
export class JsonRpcReceiptReader implements ChainReceiptReader {
  private readonly rpc: JsonRpcEndpoints;

  constructor(endpoints: ReadonlyMap<number, string>, fetchFn: Fetch) {
    this.rpc = new JsonRpcEndpoints(endpoints, fetchFn);
  }

  async receiptStatus(chainId: number, hash: Hex): Promise<ReceiptStatus | null> {
    return readReceiptStatus(hash, await this.rpc.result(chainId, "eth_getTransactionReceipt", [hash]));
  }
}

/** A receipt read strictly: for this hash, mined in a block, with a status of 0x1 or 0x0. */
export function readReceiptStatus(hash: Hex, result: unknown): ReceiptStatus | null {
  if (result === null) return null;
  if (typeof result !== "object" || Array.isArray(result)) throw new Error("eth_getTransactionReceipt: not a receipt");
  const receipt = result as Record<string, unknown>;
  if (typeof receipt.transactionHash !== "string" || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
    throw new Error("eth_getTransactionReceipt: the receipt is for another transaction");
  }
  if (typeof receipt.blockNumber !== "string" || !QUANTITY.test(receipt.blockNumber)) {
    throw new Error("eth_getTransactionReceipt: the receipt names no block");
  }
  if (receipt.status === "0x1") return "success";
  if (receipt.status === "0x0") return "reverted";
  throw new Error("eth_getTransactionReceipt: the receipt's status is neither 0x1 nor 0x0");
}
