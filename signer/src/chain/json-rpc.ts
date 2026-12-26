// The signer's own node endpoint per chain (ADR-003 section 6: "through its
// own node endpoint"), over JSON-RPC. Three readers use it: the nonce read
// (nonce-reader.ts), the calls the quote makes (chain-caller.ts), and the
// receipts a reverted buy's credit reads (receipt-reader.ts).
//
// Each read first asks the endpoint for its chain id, so that a misconfigured
// endpoint cannot answer for another chain. The endpoint's URL holds a key
// and is never logged or put in an error.

import { hexToBigInt, isHex, type Hex } from "viem";
import type { Fetch } from "../google/http.js";

const RPC_TIMEOUT_MS = 10_000;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;

export class JsonRpcEndpoints {
  constructor(
    private readonly endpoints: ReadonlyMap<number, string>,
    private readonly fetchFn: Fetch,
  ) {}

  /** A quantity (eth_getTransactionCount and the like), from the chain's own endpoint. */
  async quantity(chainId: number, method: string, params: unknown[]): Promise<bigint> {
    const endpoint = await this.checkedEndpoint(chainId);
    return toQuantity(method, await this.request(endpoint, method, params));
  }

  /** Bytes (eth_call), from the chain's own endpoint. */
  async data(chainId: number, method: string, params: unknown[]): Promise<Hex> {
    const endpoint = await this.checkedEndpoint(chainId);
    const result = await this.request(endpoint, method, params);
    if (typeof result !== "string" || !DATA.test(result)) throw new Error(`${method}: no data in the response`);
    return result as Hex;
  }

  /**
   * Several requests of one method, each with its own parameters, after a
   * single chain id check: the results as the node gives them, for the
   * caller to read strictly (eth_getTransactionReceipt), one per request, in
   * order, each settled on its own. A failed check throws, failing them all.
   * `signal`, when given, aborts whatever is still pending.
   */
  async results(
    chainId: number,
    method: string,
    paramsList: readonly unknown[][],
    signal?: AbortSignal,
  ): Promise<PromiseSettledResult<unknown>[]> {
    const endpoint = await this.checkedEndpoint(chainId, signal);
    return Promise.allSettled(paramsList.map((params) => this.request(endpoint, method, params, signal)));
  }

  private async checkedEndpoint(chainId: number, signal?: AbortSignal): Promise<string> {
    const endpoint = this.endpoints.get(chainId);
    if (endpoint === undefined) throw new Error(`no node endpoint for chain ${chainId}`);
    const reported = toQuantity("eth_chainId", await this.request(endpoint, "eth_chainId", [], signal));
    if (reported !== BigInt(chainId)) throw new Error(`the node endpoint for chain ${chainId} serves another chain`);
    return endpoint;
  }

  private async request(endpoint: string, method: string, params: unknown[], signal?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal:
          signal === undefined ? AbortSignal.timeout(RPC_TIMEOUT_MS) : AbortSignal.any([AbortSignal.timeout(RPC_TIMEOUT_MS), signal]),
      });
    } catch {
      // The error from fetch may quote the URL, which holds the key.
      throw new Error(`${method}: the node endpoint could not be reached`);
    }
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
    const body: unknown = await response.json().catch(() => undefined);
    if (typeof body !== "object" || body === null) throw new Error(`${method}: the response is not JSON-RPC`);
    // A reverted call comes back as an error; its message is the node's, not ours, and is not repeated.
    if ("error" in body) throw new Error(`${method}: the node answered with an error`);
    return (body as Record<string, unknown>).result;
  }
}

function toQuantity(method: string, result: unknown): bigint {
  if (typeof result !== "string" || !isHex(result) || !QUANTITY.test(result)) {
    throw new Error(`${method}: no quantity in the response`);
  }
  return hexToBigInt(result);
}
