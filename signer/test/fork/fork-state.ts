// The committed state a fork test runs on (ADR-003, "Tests": "an anvil fork
// pinned to a block, run from a committed state dump with no node key").
//
// anvil's own dump of a fork holds what it changed locally, not what it
// fetched, so the capture (capture.ts) builds the state from the fetches
// themselves: every account, code and storage slot anvil read from the live
// node, through a local relay, while it ran the fork scenario at the pinned
// block. Loaded into a fresh anvil with no fork and no network, that state
// answers the same scenario exactly as the live chain did. The capture checks
// this before it writes anything. (The same method as portfolio-tools'
// execution engine, written again here: this repository does not depend on
// that one.)

import { keccak256, type Hex } from "viem";

export interface ForkBlock {
  readonly number: Hex;
  readonly timestamp: Hex;
  readonly gasLimit: Hex;
  readonly baseFeePerGas: Hex;
  readonly mixHash: Hex;
}

export interface ForkAccount {
  readonly balance: Hex;
  readonly nonce: number;
  readonly codeHash: Hex | null;
  readonly storage: Record<string, Hex>;
}

export interface ForkState {
  readonly chainId: number;
  readonly block: ForkBlock;
  /** Each distinct code once, by its hash: many pools share one. */
  readonly codes: Record<string, Hex>;
  readonly accounts: Record<string, ForkAccount>;
}

/** One read anvil made of the live node while forking, as the relay recorded it. */
export interface StateRead {
  readonly method: string;
  readonly params: readonly unknown[];
  readonly result: unknown;
}

/**
 * Arbitrum's ArbSys precompile, which an Orbit chain (Robinhood Chain) has
 * and anvil does not: the live node answers its code as the 0xfe marker. The
 * state holds a stand-in that returns the block number for any call (ArbSys's
 * arbBlockNumber()), the one thing a swap's contracts could ask of it:
 * NUMBER, PUSH1 0, MSTORE, PUSH1 32, PUSH1 0, RETURN.
 */
export const ARBSYS_ADDRESS = "0x0000000000000000000000000000000000000064";
export const ARBSYS_STAND_IN: Hex = "0x4360005260206000f3";

function word(value: string): Hex {
  return `0x${BigInt(value).toString(16).padStart(64, "0")}`;
}

interface MutableAccount {
  balance: Hex;
  nonce: number;
  code: Hex;
  storage: Record<string, Hex>;
}

/** The state from the reads anvil made; anything but accounts, code, storage and the block is ignored. */
export function forkStateFromReads(chainId: number, reads: readonly StateRead[], codeOverrides: Record<string, Hex> = {}): ForkState {
  let block: ForkBlock | undefined;
  const accounts = new Map<string, MutableAccount>();
  const account = (address: string): MutableAccount => {
    const key = address.toLowerCase();
    let found = accounts.get(key);
    if (found === undefined) {
      found = { balance: "0x0", nonce: 0, code: "0x", storage: {} };
      accounts.set(key, found);
    }
    return found;
  };
  for (const read of reads) {
    const [first, second] = read.params as [string, string];
    switch (read.method) {
      case "eth_getBlockByNumber": {
        const answer = read.result as Record<string, Hex | undefined> | null;
        if (answer !== null && block === undefined) {
          block = {
            number: answer.number as Hex,
            timestamp: answer.timestamp as Hex,
            gasLimit: answer.gasLimit as Hex,
            baseFeePerGas: answer.baseFeePerGas ?? "0x0",
            mixHash: answer.mixHash ?? `0x${"0".repeat(64)}`,
          };
        }
        break;
      }
      case "eth_getAccountInfo": {
        const answer = read.result as { balance: Hex; nonce: Hex | number; code: Hex };
        const target = account(first);
        target.balance = answer.balance;
        target.nonce = Number(answer.nonce);
        target.code = answer.code;
        break;
      }
      case "eth_getBalance":
        account(first).balance = read.result as Hex;
        break;
      case "eth_getTransactionCount":
        account(first).nonce = Number(read.result);
        break;
      case "eth_getCode":
        account(first).code = read.result as Hex;
        break;
      case "eth_getStorageAt":
        account(first).storage[word(second)] = word(read.result as string);
        break;
    }
  }
  if (block === undefined) throw new Error("the reads hold no block");
  for (const [address, code] of Object.entries(codeOverrides)) account(address).code = code;
  const codes: Record<string, Hex> = {};
  const compact: Record<string, ForkAccount> = {};
  for (const [address, { balance, nonce, code, storage }] of [...accounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let codeHash: Hex | null = null;
    if (code !== "0x") {
      codeHash = keccak256(code);
      codes[codeHash] = code;
    }
    const sorted = Object.fromEntries(Object.entries(storage).sort(([a], [b]) => a.localeCompare(b)));
    compact[address] = { balance, nonce, codeHash, storage: sorted };
  }
  return { chainId, block, codes, accounts: compact };
}

/** anvil's `--load-state` format, as its own `anvil_dumpState` writes it (anvil 1.7). */
export function toAnvilState(state: ForkState): unknown {
  const accounts: Record<string, unknown> = {};
  for (const [address, account] of Object.entries(state.accounts)) {
    accounts[address] = {
      nonce: account.nonce,
      balance: account.balance,
      code: account.codeHash === null ? "0x" : state.codes[account.codeHash],
      storage: account.storage,
    };
  }
  const emptyRoot = "0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421";
  const zeroWord = `0x${"0".repeat(64)}`;
  // The pinned block itself: anvil serves it as the latest only when it is in `blocks`.
  const header = {
    parentHash: zeroWord,
    sha3Uncles: "0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347",
    miner: "0x0000000000000000000000000000000000000000",
    stateRoot: emptyRoot,
    transactionsRoot: emptyRoot,
    receiptsRoot: emptyRoot,
    logsBloom: `0x${"0".repeat(512)}`,
    difficulty: "0x0",
    number: state.block.number,
    gasLimit: state.block.gasLimit,
    gasUsed: "0x0",
    timestamp: state.block.timestamp,
    extraData: "0x",
    mixHash: state.block.mixHash,
    nonce: "0x0000000000000000",
    baseFeePerGas: state.block.baseFeePerGas,
    withdrawalsRoot: emptyRoot,
    blobGasUsed: "0x0",
    excessBlobGas: "0x0",
    parentBeaconBlockRoot: zeroWord,
    requestsHash: "0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  };
  return {
    block: {
      number: state.block.number,
      beneficiary: "0x0000000000000000000000000000000000000000",
      timestamp: state.block.timestamp,
      gas_limit: Number(BigInt(state.block.gasLimit)),
      basefee: Number(BigInt(state.block.baseFeePerGas)),
      difficulty: state.block.mixHash,
      prevrandao: state.block.mixHash,
      blob_excess_gas_and_price: { excess_blob_gas: 0, blob_gasprice: 1 },
    },
    accounts,
    best_block_number: Number(BigInt(state.block.number)),
    blocks: [{ header, transactions: [], ommers: [], withdrawals: [] }],
    transactions: [],
    historical_states: null,
  };
}

/**
 * anvil's arguments for a committed state: its chain id, and its clock at the
 * pinned block (without --timestamp, a loaded anvil's clock is the wall
 * clock, and a block at the pinned block's time would be refused).
 */
export function loadStateArgs(stateFile: string, state: ForkState): string[] {
  return [
    "--load-state", stateFile,
    "--chain-id", String(state.chainId),
    "--timestamp", String(BigInt(state.block.timestamp)),
    "--no-mining",
  ];
}
