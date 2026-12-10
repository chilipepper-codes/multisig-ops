// The approval reset on a fork (ADR-003 section 6, "The approval reset is
// signed for known spenders only"), run after a vector's swap, on the same
// anvil, with one of the vector's ERC-20s (the token in, or the token out when
// ether went in):
//   1. for each spender the signer knows on that chain (the vector's router,
//      the Permit2 it names, and a spender kept for revoking only), the
//      wallet approves it an amount, as a bundle that landed in part leaves
//      it; the signer's recognition takes approve(spender, 0) for the way out
//      `approval-to-zero`; signed and mined, it lands and the allowance is
//      zero;
//   2. an approval to a spender the signer does not know (made with the seed
//      elsewhere, say) is left as it is: the signer refuses its reset with
//      `approval-reset-unknown-spender`, and nothing is sent.
// Signed with anvil key 0, as scenario.ts signs; nothing leaves 127.0.0.1.

import { createPublicClient, encodeFunctionData, getAddress, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { AccountConfig, ChainConfig } from "../../src/config.js";
import type { Intent } from "../../src/intent.js";
import { recogniseWayOut } from "../../src/policy/ways-out.js";
import { isRefusal } from "../../src/refusal.js";
import { readSwap } from "../../src/templates/templates.js";
import { NATIVE, type RouterConfig } from "../../src/trade-config.js";
import { ANVIL_KEY_0 } from "../support/anvil.js";
import { rewriteSender, TEST_WALLET, withoutTrailingBytes, type VectorTransaction } from "./scenario.js";
import { routerOf, ROUTERS } from "./vectors.js";

/** A router taken off the list, kept for revoking only: any address that is not a contract of the vector's. */
export const FORK_REVOKE_ONLY_SPENDER: Address = getAddress("0x000000000000000000000000000000000000a11c");
/** A spender the signer does not know. */
export const FORK_UNKNOWN_SPENDER: Address = getAddress("0x000000000000000000000000000000000000beef");

const ERC20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);
const GAS = 300_000n;
const MAX_FEE = 100_000_000_000n;
const LEFT_BY_A_BUNDLE = 123_456_789n;

export interface ResetOutcome {
  readonly token: Address;
  /** Per known spender: what the signer read the reset as, and the allowance before and after it landed. */
  readonly resets: readonly { spender: Address; recognised: string; status: string; before: string; after: string }[];
  /** The unknown spender's reset: the rule that refused it, and its allowance, untouched. */
  readonly unknown: { rule: string; allowance: string };
}

export async function runApprovalResets(url: string, transaction: VectorTransaction, fetchFn: typeof fetch): Promise<ResetOutcome> {
  const client = createPublicClient({ transport: http(url, { fetchFn }) });
  const rpc = (method: string, params: unknown[]): Promise<unknown> => client.request({ method, params } as never);
  const router = routerOf(transaction.chainId, transaction.to) as RouterConfig;
  const data = rewriteSender(withoutTrailingBytes(transaction.input, router), transaction.from, TEST_WALLET);
  const reading = readSwap({ to: router.address, data, value: BigInt(transaction.value) }, TEST_WALLET, router);
  if (isRefusal(reading)) throw new Error(`${transaction.hash}: the template refuses it: ${reading.rule}`);
  const token = reading.tokenIn === NATIVE ? reading.tokenOut : reading.tokenIn;

  const { account, chain } = forkConfig(transaction.chainId);
  const wallet = privateKeyToAccount(ANVIL_KEY_0);
  const allowance = (spender: Address): Promise<bigint> =>
    client.readContract({ address: token, abi: ERC20, functionName: "allowance", args: [TEST_WALLET, spender] });
  const send = async (spender: Address, amount: bigint): Promise<string> => {
    const raw = await wallet.signTransaction({
      type: "eip1559",
      chainId: transaction.chainId,
      nonce: await client.getTransactionCount({ address: TEST_WALLET }),
      to: token,
      data: approve(spender, amount),
      gas: GAS,
      maxFeePerGas: MAX_FEE,
      maxPriorityFeePerGas: 1n,
    });
    const hash = (await rpc("eth_sendRawTransaction", [raw])) as Hex;
    await rpc("evm_mine", []);
    return (await client.getTransactionReceipt({ hash })).status;
  };

  const known = [
    router.address,
    ...(router.template === "universal-router-2.1.2" ? [router.permit2] : []),
    FORK_REVOKE_ONLY_SPENDER,
  ];
  const resets: ResetOutcome["resets"][number][] = [];
  for (const spender of known) {
    await send(spender, LEFT_BY_A_BUNDLE);
    const before = await allowance(spender);
    const recognised = recogniseWayOut(resetIntent(transaction.chainId, token, spender), account, chain);
    if (recognised !== "approval-to-zero") throw new Error(`${spender}: the reset is not a way out`);
    const status = await send(spender, 0n);
    resets.push({ spender, recognised, status, before: before.toString(), after: (await allowance(spender)).toString() });
  }

  await send(FORK_UNKNOWN_SPENDER, LEFT_BY_A_BUNDLE);
  const refused = recogniseWayOut(resetIntent(transaction.chainId, token, FORK_UNKNOWN_SPENDER), account, chain);
  return {
    token,
    resets,
    unknown: {
      rule: isRefusal(refused) ? refused.rule : String(refused),
      allowance: (await allowance(FORK_UNKNOWN_SPENDER)).toString(),
    },
  };
}

function approve(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: ERC20, functionName: "approve", args: [spender, amount] });
}

function resetIntent(chainId: number, token: Address, spender: Address): Intent {
  return {
    attemptId: "reset",
    account: "trading",
    chainId,
    to: token,
    data: approve(spender, 0n),
    value: 0n,
    gas: GAS,
    maxFeePerGas: MAX_FEE,
    maxPriorityFeePerGas: 1n,
    nonce: 0,
  };
}

/** The chain as the signer would be configured for it: every router of the vectors on that chain, one spender kept for revoking. */
function forkConfig(chainId: number): { account: AccountConfig; chain: ChainConfig } {
  const chain: ChainConfig = {
    chainId,
    name: "fork",
    destinations: [],
    tradeMaxFeePerGasWei: MAX_FEE,
    tradeMaxGas: 3_000_000n,
    wayOutMaxFeePerGasWei: MAX_FEE * 2n,
    wayOutMaxGas: GAS,
    wayOutMaxPerHour: 100,
    revokeOnlySpenders: [FORK_REVOKE_ONLY_SPENDER],
    nodeEndpointSecret: "signer-node-fork",
    trade: {
      routers: Object.entries(ROUTERS)
        .filter(([key]) => key.startsWith(`${chainId}:`))
        .map(([, router]) => router),
      reserveAssets: [],
      listedTokens: [],
      etherPricedBy: null,
      budget: { dollars: 0n, windowSeconds: 3600 },
    },
  };
  const account: AccountConfig = {
    id: "trading",
    kind: "trading-wallet",
    address: TEST_WALLET,
    kmsKeyVersion: "projects/signer-test-project/locations/europe-west1/keyRings/signer/cryptoKeys/trading/cryptoKeyVersions/1",
    chains: [chain],
  };
  return { account, chain };
}
