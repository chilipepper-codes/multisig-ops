// A read-only contract call at the latest block, which the quote makes
// (ADR-003 section 6: "the signer reads the chain itself for this, through
// its own node endpoint"). Behind a small interface, like the nonce read: the
// JSON-RPC caller below, and a fake in tests.
//
// A trade whose quote cannot be read is refused; a way out never calls this.

import type { Address, Hex } from "viem";
import type { Fetch } from "../google/http.js";
import { JsonRpcEndpoints } from "./json-rpc.js";

export interface ChainCaller {
  /** eth_call at the latest block. Throws when the call cannot be made or reverts. */
  call(chainId: number, to: Address, data: Hex): Promise<Hex>;
}

/** Over the signer's own node endpoint per chain (json-rpc.ts). */
export class JsonRpcChainCaller implements ChainCaller {
  private readonly rpc: JsonRpcEndpoints;

  constructor(endpoints: ReadonlyMap<number, string>, fetchFn: Fetch) {
    this.rpc = new JsonRpcEndpoints(endpoints, fetchFn);
  }

  call(chainId: number, to: Address, data: Hex): Promise<Hex> {
    return this.rpc.data(chainId, "eth_call", [{ to, data }, "latest"]);
  }
}
