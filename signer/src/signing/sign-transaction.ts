// The signed transaction's assembly (ADR-003 section 4):
//   1. keccak256 of the unsigned EIP-1559 transaction is the digest;
//   2. the key signs it and answers in DER;
//   3. the DER is read strictly and a high S is normalised by the signer itself;
//   4. KMS gives no recovery id, so both are tried, and the one that recovers
//      the account's own address is kept;
//   5. if neither does, nothing is returned.

import {
  hexToBytes,
  keccak256,
  numberToHex,
  recoverAddress,
  serializeTransaction,
  type Address,
  type Hex,
  type TransactionSerializableEIP1559,
} from "viem";
import { MalformedSignature, normaliseLowS, parseDerSignature, type Signature } from "../kms/der.js";
import type { SigningKey } from "../kms/signing-key.js";

export interface SignedTransaction {
  /** The serialized signed transaction, ready to broadcast. */
  readonly raw: Hex;
  /** Its hash, as the chain will know it. */
  readonly hash: Hex;
}

/** The key could not be asked, or its answer failed a check. */
export class KeyUnavailable extends Error {}

/** Neither recovery id gives the account's address. */
export class SignatureNotRecoverable extends Error {}

export async function signTransaction(
  key: SigningKey,
  accountAddress: Address,
  transaction: TransactionSerializableEIP1559,
): Promise<SignedTransaction> {
  const digest = keccak256(serializeTransaction(transaction));

  let signature: Signature;
  try {
    signature = normaliseLowS(parseDerSignature(await key.signDigest(hexToBytes(digest))));
  } catch (error) {
    if (error instanceof MalformedSignature) throw new KeyUnavailable(`the key's signature is malformed: ${error.message}`);
    throw new KeyUnavailable(error instanceof Error ? error.message : "the key failed");
  }

  const r = numberToHex(signature.r, { size: 32 });
  const s = numberToHex(signature.s, { size: 32 });
  const yParity = await findRecoveryId(digest, r, s, accountAddress);
  if (yParity === undefined) {
    throw new SignatureNotRecoverable("neither recovery id gives the account's address");
  }

  const raw = serializeTransaction(transaction, { r, s, yParity });
  return { raw, hash: keccak256(raw) };
}

async function findRecoveryId(digest: Hex, r: Hex, s: Hex, accountAddress: Address): Promise<0 | 1 | undefined> {
  for (const yParity of [0, 1] as const) {
    let recovered: Address;
    try {
      recovered = await recoverAddress({ hash: digest, signature: { r, s, yParity } });
    } catch {
      continue; // no point on the curve for this recovery id
    }
    if (recovered.toLowerCase() === accountAddress.toLowerCase()) return yParity;
  }
  return undefined;
}
