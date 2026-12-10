// The chain's count of the account's mined transactions: the next nonce it
// will accept. Section 5 reads it to tell whether a nonce is consumed ("the
// chain counts the nonces, not the ledger"). Behind a small interface: the
// JSON-RPC reader below, and a fake in tests.
//
// A trade that needs this read and cannot get it is refused; a way out never
// asks for it (ADR-003 section 5, D26).

import { hexToBigInt, isHex, type Address } from "viem";
import type { Fetch } from "../google/http.js";

export interface ChainNonceReader {
  /** The account's transaction count at the latest block. Throws when it cannot be read. */
  transactionCount(chainId: number, address: Address): Promise<bigint>;
}

const RPC_TIMEOUT_MS = 10_000;

/**
 * Over the signer's own node endpoint per chain (section 6: "through its own
 * node endpoint"). Each read first asks the endpoint for its chain id, so that
 * a misconfigured endpoint cannot answer for another chain. The endpoint's
 * URL holds a key and is never logged or put in an error.
 */
export class JsonRpcNonceReader implements ChainNonceReader {
  constructor(
    private readonly endpoints: ReadonlyMap<number, string>,
    private readonly fetchFn: Fetch,
  ) {}

  async transactionCount(chainId: number, address: Address): Promise<bigint> {
    const endpoint = this.endpoints.get(chainId);
    if (endpoint === undefined) throw new Error(`no node endpoint for chain ${chainId}`);
    const reportedChainId = await this.call(endpoint, "eth_chainId", []);
    if (reportedChainId !== BigInt(chainId)) {
      throw new Error(`the node endpoint for chain ${chainId} serves another chain`);
    }
    return this.call(endpoint, "eth_getTransactionCount", [address, "latest"]);
  }

  private async call(endpoint: string, method: string, params: unknown[]): Promise<bigint> {
    let response: Response;
    try {
      response = await this.fetchFn(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
    } catch {
      // The error from fetch may quote the URL, which holds the key.
      throw new Error(`${method}: the node endpoint could not be reached`);
    }
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
    const body: unknown = await response.json().catch(() => undefined);
    const result = typeof body === "object" && body !== null ? (body as Record<string, unknown>).result : undefined;
    if (typeof result !== "string" || !isHex(result) || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(result)) {
      throw new Error(`${method}: no quantity in the response`);
    }
    return hexToBigInt(result);
  }
}
