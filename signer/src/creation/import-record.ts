// The ledger's record of a wallet's import (ADR-003 section 8):
//
//   wallet-imports/{keccak(crypto key name)}
//       one per crypto key: the import asked of KMS, claimed here before KMS
//       is asked, so that no second one is ever sent while the first could
//       still succeed. It is keyed by the crypto key and not by the account:
//       an account renamed in the configuration cannot import twice into one
//       key, and one started over on a new crypto key starts clean.
//
// The wrapped key itself is never written, only its SHA-256, which tells the
// same request sent again from another one.

import { keccak256, stringToHex, type Hex } from "viem";
import { MalformedRecord } from "../ledger/records.js";
import type { DocumentData } from "../ledger/store.js";

export const WALLET_IMPORTS = "wallet-imports";

const STATUSES = ["asked", "rejected", "created"] as const;

export interface ImportRecord {
  /**
   * asked: claimed, and KMS's answer is not known (yet, or ever);
   * rejected: KMS refused the request and nothing was imported;
   * created: KMS answered with the version it created.
   */
  readonly status: (typeof STATUSES)[number];
  readonly cryptoKey: string;
  readonly importJob: string;
  readonly wrappedKeySha256: Hex;
  /** The key's highest version number when this import was claimed. For whoever reads the record: no decision is taken from it. */
  readonly highestVersionBefore: number;
  /** Set once KMS has answered with the version; null before, and when rejected. */
  readonly keyVersion: string | null;
  readonly claimedAt: string;
}

export function importRecordId(cryptoKeyName: string): string {
  return keccak256(stringToHex(cryptoKeyName)).slice(2);
}

export function encodeImportRecord(record: ImportRecord): DocumentData {
  return { ...record, highestVersionBefore: String(record.highestVersionBefore) };
}

export function decodeImportRecord(data: DocumentData, cryptoKeyName: string): ImportRecord {
  const { status, cryptoKey, importJob, wrappedKeySha256, highestVersionBefore, keyVersion, claimedAt } = data;
  const known = STATUSES.find((name) => name === status);
  if (
    known === undefined ||
    cryptoKey !== cryptoKeyName ||
    typeof importJob !== "string" ||
    typeof wrappedKeySha256 !== "string" ||
    !/^0x[0-9a-f]{64}$/.test(wrappedKeySha256) ||
    typeof highestVersionBefore !== "string" ||
    !/^(?:0|[1-9][0-9]{0,8})$/.test(highestVersionBefore) ||
    keyVersion === undefined ||
    (known === "created") !== (keyVersion !== null) ||
    typeof claimedAt !== "string"
  ) {
    throw new MalformedRecord("the wallet's import record is not one this signer wrote");
  }
  return {
    status: known,
    cryptoKey,
    importJob,
    wrappedKeySha256: wrappedKeySha256 as Hex,
    highestVersionBefore: Number(highestVersionBefore),
    keyVersion,
    claimedAt,
  };
}
