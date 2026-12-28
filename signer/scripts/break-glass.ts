// Break-glass (ADR-003 section 11, ADR-002 D26): the owner signs ONE EIP-1559
// transaction with the wallet's KMS key, from their own machine and their own
// cloud identity, without the signer service. No rule of the signer applies:
// no destination list, no budget, no ledger. The procedure, with the
// permission it needs and the alert it raises, is in docs/runbook.md.
//
//   pnpm exec tsc -p tsconfig.scripts.json
//   BREAK_GLASS_ACCESS_TOKEN="$(gcloud auth print-access-token)" \
//     node dist/tools/scripts/break-glass.js --key-version projects/… --address 0x… \
//     --chain-id 8453 --nonce 12 --to 0x… --value-wei 1000000000000000 \
//     --gas 21000 --max-fee-per-gas-wei 50000000 --max-priority-fee-per-gas-wei 1000000
//
// It prints the signed transaction and does not broadcast it: it needs no node
// endpoint, and the owner sends what they have read, from where they choose.
//
// The access token is read from the environment, removed from it, sent only in
// the header of the calls to KMS, and never printed or written.

import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatGwei,
  size,
  type Address,
  type Hex,
  type TransactionSerializableEIP1559,
} from "viem";
import type { Fetch } from "../src/google/http.js";
import { KmsRestKey } from "../src/kms/kms-rest.js";
import { addressOfPublicKey, parseSecp256k1Pem } from "../src/kms/public-key.js";
import type { SigningKey } from "../src/kms/signing-key.js";
import { signTransaction, type SignedTransaction } from "../src/signing/sign-transaction.js";
import { address, decimal, InvalidInput, matching, MAX_UINT256, MAX_UINT64, safeInteger } from "../src/strict-json.js";

export const TOKEN_VARIABLE = "BREAK_GLASS_ACCESS_TOKEN";
/** What the owner types to have the key asked. */
export const CONFIRMATION = "sign";

const KEY_VERSION = /^projects\/[a-z0-9-]+\/locations\/[a-z0-9-]+\/keyRings\/[\w-]+\/cryptoKeys\/[\w-]+\/cryptoKeyVersions\/[1-9][0-9]*$/;
/** The least gas any transaction takes: a limit below it is a mistake. */
const MIN_GAS = 21_000n;

export class BreakGlassRefused extends Error {}

export interface BreakGlassRequest {
  readonly keyVersion: string;
  /** The wallet's address, as the owner knows it: the key must give this one. */
  readonly walletAddress: Address;
  readonly transaction: TransactionSerializableEIP1559 & { readonly to: Address };
}

/** Reads the command line strictly: every field is required, none is guessed. */
export function readRequest(argv: readonly string[]): BreakGlassRequest {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      "key-version": { type: "string" },
      address: { type: "string" },
      "chain-id": { type: "string" },
      nonce: { type: "string" },
      to: { type: "string" },
      "value-wei": { type: "string" },
      gas: { type: "string" },
      "max-fee-per-gas-wei": { type: "string" },
      "max-priority-fee-per-gas-wei": { type: "string" },
      data: { type: "string" },
      "transfer-recipient": { type: "string" },
      "transfer-amount": { type: "string" },
    },
  });

  const gas = decimal(values.gas, MAX_UINT64, "--gas");
  if (gas < MIN_GAS) throw new InvalidInput(`--gas must be at least ${MIN_GAS}`);
  const maxFeePerGas = decimal(values["max-fee-per-gas-wei"], MAX_UINT256, "--max-fee-per-gas-wei");
  const maxPriorityFeePerGas = decimal(values["max-priority-fee-per-gas-wei"], MAX_UINT256, "--max-priority-fee-per-gas-wei");
  if (maxPriorityFeePerGas > maxFeePerGas) {
    throw new InvalidInput("--max-priority-fee-per-gas-wei must not be above --max-fee-per-gas-wei");
  }

  return {
    keyVersion: matching(values["key-version"], KEY_VERSION, "--key-version"),
    walletAddress: address(values.address, "--address"),
    transaction: {
      type: "eip1559",
      chainId: safeInteger(Number(decimal(values["chain-id"], MAX_UINT64, "--chain-id")), 1, "--chain-id"),
      nonce: safeInteger(Number(decimal(values.nonce, MAX_UINT64, "--nonce")), 0, "--nonce"),
      to: address(values.to, "--to"),
      value: decimal(values["value-wei"], MAX_UINT256, "--value-wei"),
      data: readData(values.data, values["transfer-recipient"], values["transfer-amount"]),
      gas,
      maxFeePerGas,
      maxPriorityFeePerGas,
      accessList: [],
    },
  };
}

/** Raw calldata, or a token transfer spelled out (`--to` is then the token), or nothing. */
function readData(data: string | undefined, recipient: string | undefined, amount: string | undefined): Hex {
  if (recipient === undefined && amount === undefined) {
    return matching(data ?? "0x", /^0x(?:[0-9a-fA-F]{2})*$/, "--data") as Hex;
  }
  if (data !== undefined) throw new InvalidInput("--data and --transfer-recipient are two ways to say one thing: give one");
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [address(recipient, "--transfer-recipient"), decimal(amount, MAX_UINT256, "--transfer-amount")],
  });
}

/** The transaction in words, for the owner to read before the key is asked. */
export function describeRequest({ keyVersion, walletAddress, transaction: tx }: BreakGlassRequest): string {
  const value = tx.value ?? 0n;
  const maxFee = (tx.gas ?? 0n) * (tx.maxFeePerGas ?? 0n);
  return [
    "BREAK-GLASS: this signature is not checked by any of the signer's rules.",
    `  key version       ${keyVersion}`,
    `  from (the wallet) ${walletAddress}`,
    `  chain id          ${tx.chainId}`,
    `  nonce             ${tx.nonce ?? 0}`,
    `  to                ${tx.to}`,
    `  value             ${value} wei (${formatEther(value)} of the native coin)`,
    `  call              ${describeCall(tx.data ?? "0x")}`,
    `  gas limit         ${tx.gas ?? 0n}`,
    `  max fee per gas   ${tx.maxFeePerGas ?? 0n} wei (${formatGwei(tx.maxFeePerGas ?? 0n)} gwei), priority ${tx.maxPriorityFeePerGas ?? 0n} wei`,
    `  fees, at most     ${maxFee} wei (${formatEther(maxFee)} of the native coin), plus an L2's data fee`,
  ].join("\n");
}

function describeCall(data: Hex): string {
  if (data === "0x") return "none (a plain transfer)";
  try {
    const call = decodeFunctionData({ abi: erc20Abi, data });
    // Compared byte for byte, so that a call with anything hidden behind the
    // arguments is shown raw, not as the transfer it resembles.
    if (encodeFunctionData({ abi: erc20Abi, ...call }) === data.toLowerCase()) {
      return `token ${call.functionName}(${call.args.join(", ")}), in the token's smallest unit`;
    }
  } catch {
    // Not a token call: shown raw below.
  }
  return `UNKNOWN, ${size(data)} bytes: ${data}`;
}

export interface BreakGlassParts {
  readonly key: SigningKey;
  readonly show: (text: string) => void;
  /** Asks the owner, and returns what they typed. */
  readonly ask: (question: string) => Promise<string>;
}

/**
 * Checks that the key is the wallet's, shows the transaction, asks, signs.
 * signTransaction refuses a signature that does not recover to the wallet.
 */
export async function breakGlass(request: BreakGlassRequest, { key, show, ask }: BreakGlassParts): Promise<SignedTransaction> {
  const keyAddress = addressOfPublicKey(parseSecp256k1Pem(await key.publicKeyPem()));
  if (keyAddress !== request.walletAddress) {
    throw new BreakGlassRefused(`the key gives ${keyAddress}, not the wallet's address ${request.walletAddress}: nothing was signed`);
  }
  show(describeRequest(request));
  if ((await ask(`Type "${CONFIRMATION}" to sign, anything else to stop: `)) !== CONFIRMATION) {
    throw new BreakGlassRefused("not confirmed: nothing was signed");
  }
  return signTransaction(key, request.walletAddress, request.transaction);
}

/** Takes the token out of the environment, so that nothing started later inherits it. */
export function takeAccessToken(environment: Record<string, string | undefined>): string {
  const token = environment[TOKEN_VARIABLE];
  Reflect.deleteProperty(environment, TOKEN_VARIABLE);
  if (token === undefined || !/^[\x21-\x7e]+$/.test(token)) {
    throw new BreakGlassRefused(`${TOKEN_VARIABLE} is not set to an access token (docs/runbook.md, "Break-glass")`);
  }
  return token;
}

async function main(): Promise<void> {
  const token = takeAccessToken(process.env);
  const request = readRequest(process.argv.slice(2));
  // The confirmation is a person's: a pipe cannot give it.
  if (!process.stdin.isTTY) throw new BreakGlassRefused("run it in a terminal: the confirmation is typed by hand");

  const fetchFn: Fetch = (url, init) => fetch(url, init);
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const show = (text: string) => void process.stderr.write(`${text}\n`);
  try {
    const signed = await breakGlass(request, {
      key: new KmsRestKey(request.keyVersion, { token: () => Promise.resolve(token) }, fetchFn),
      show,
      ask: (question) => terminal.question(question),
    });
    show(`Signed, NOT broadcast. Hash: ${signed.hash}\nAnyone holding the line below can send it until its nonce is used:`);
    // Alone on stdout, so that it can be redirected.
    process.stdout.write(`${signed.raw}\n`);
  } finally {
    terminal.close();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`break-glass: ${error instanceof Error ? error.message : "failed"}\n`);
    process.exitCode = 1;
  });
}
