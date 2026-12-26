// The ledger's storage in memory, for tests: the same promises as Firestore
// (store.ts): "must not exist", "unchanged since read", all writes or none.
// It can be made unavailable, and a hook runs just before a commit applies,
// so that a test can play a concurrent request.

import {
  LedgerUnavailable,
  type CommitResult,
  type DocumentWrite,
  type LedgerStore,
  type StoredDocument,
} from "../../src/ledger/store.js";

export class MemoryStore implements LedgerStore {
  readonly documents = new Map<string, StoredDocument>();
  unavailable = false;
  commits = 0;
  beforeCommit: (() => void) | undefined;
  private nextVersion = 1;

  get(collection: string, id: string): Promise<StoredDocument | undefined> {
    if (this.unavailable) return Promise.reject(new LedgerUnavailable("memory store: unavailable"));
    return Promise.resolve(this.documents.get(`${collection}/${id}`));
  }

  commit(writes: readonly DocumentWrite[]): Promise<CommitResult> {
    if (this.unavailable) return Promise.reject(new LedgerUnavailable("memory store: unavailable"));
    const hook = this.beforeCommit;
    this.beforeCommit = undefined;
    hook?.();
    for (const write of writes) {
      const existing = this.documents.get(`${write.collection}/${write.id}`);
      const holds =
        "mustNotExist" in write.precondition
          ? existing === undefined
          : existing !== undefined && existing.version === write.precondition.version;
      if (!holds) return Promise.resolve({ status: "conflict" });
    }
    this.commits += 1;
    const versions = writes.map((write) => {
      const version = `v${this.nextVersion++}`;
      this.documents.set(`${write.collection}/${write.id}`, { data: { ...write.data }, version });
      return version;
    });
    return Promise.resolve({ status: "committed", versions });
  }

  /** Writes a document directly, as tampering or an earlier state would. */
  put(collection: string, id: string, data: Record<string, string | null>): void {
    this.documents.set(`${collection}/${id}`, { data, version: `v${this.nextVersion++}` });
  }
}
