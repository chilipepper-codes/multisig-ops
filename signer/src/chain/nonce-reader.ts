// The chain's count of the account's mined transactions: the next nonce it
// will accept. Section 5 reads it to tell whether a nonce is consumed ("the
// chain counts the nonces, not the ledger"). Behind a small interface: the
// JSON-RPC reader below, and a fake in tests.
//
// A trade that needs this read and cannot get it is refused; a way out never
// asks for it (ADR-003 section 5, D26).

import type { Address } from "viem";
import type { Fetch } from "../google/http.js";
import { JsonRpcEndpoints } from "./json-rpc.js";

export interface ChainNonceReader {
  /** The account's transaction count at the latest block. Throws when it cannot be read. */
  transactionCount(chainId: number, address: Address): Promise<bigint>;
}

/** Over the signer's own node endpoint per chain (json-rpc.ts). */
export class JsonRpcNonceReader implements ChainNonceReader {
  private readonly rpc: JsonRpcEndpoints;

  constructor(endpoints: ReadonlyMap<number, string>, fetchFn: Fetch) {
    this.rpc = new JsonRpcEndpoints(endpoints, fetchFn);
  }

  transactionCount(chainId: number, address: Address): Promise<bigint> {
    return this.rpc.quantity(chainId, "eth_getTransactionCount", [address, "latest"]);
  }
}
