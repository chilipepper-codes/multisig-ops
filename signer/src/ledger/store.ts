// The ledger's storage, behind a small interface with two implementations:
// Firestore over REST (firestore-store.ts) and in memory for tests
// (test/support/memory-store.ts). The rules of section 5 are not here: they
// are in rules/never-send-twice.ts, written once against this interface.
//
// What the interface promises, and Firestore gives (ADR-003 section 5):
//   - a document is created only if it does not exist ("must not exist");
//   - a document is replaced only if it is unchanged since it was read
//     (its version: Firestore's update time);
//   - a commit applies all its writes or none.

/** A document's fields: strings, or null. Amounts are decimal strings. */
export type DocumentData = Readonly<Record<string, string | null>>;

export interface StoredDocument {
  readonly data: DocumentData;
  /** Opaque; changes on every write. */
  readonly version: string;
}

export type Precondition = { readonly mustNotExist: true } | { readonly version: string };

export interface DocumentWrite {
  readonly collection: string;
  readonly id: string;
  readonly data: DocumentData;
  readonly precondition: Precondition;
}

export type CommitResult =
  | { readonly status: "committed"; readonly versions: readonly string[] }
  | { readonly status: "conflict" };

export interface LedgerStore {
  /** The document, or undefined if there is none. Throws LedgerUnavailable. */
  get(collection: string, id: string): Promise<StoredDocument | undefined>;
  /**
   * All the writes or none. "conflict" when a precondition fails; the versions
   * of a committed write are in the order of the writes. Throws
   * LedgerUnavailable when the outcome is unknown or the store cannot be reached.
   */
  commit(writes: readonly DocumentWrite[]): Promise<CommitResult>;
}

export class LedgerUnavailable extends Error {}
