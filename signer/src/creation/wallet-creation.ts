// A wallet's creation (ADR-003 section 8): the import job, the import of the
// key wrapped in the owner's browser, and what the account shows meanwhile.
//
// At most one usable key is ever imported into the account's crypto key:
//   1. nothing is imported while the crypto key holds any version that is or
//      could become usable. Only IMPORT_FAILED cannot: KMS has discarded what
//      was sent. (KMS can import again INTO such a version, or a destroyed
//      one, but only when the request names it, which this signer never does.)
//   2. the import is claimed in the ledger before KMS is asked, under the
//      version of the record that was read, so two requests cannot both ask;
//   3. a claim is released on proof only: KMS refused the request, or the
//      version it made is IMPORT_FAILED. An import whose outcome is unknown
//      and that shows no version is never sent again, since the first could
//      still land; the way on is a new crypto key in the configuration.
//   4. the same wrapped key sent again never imports a second time once a
//      version was made for it: it reports what became of that version. The
//      padding is random, so a key wrapped again is another wrapped key.
//
// The signer never sees the key unwrapped, and neither the wrapped key nor a
// request's body is logged.

import { sha256, type Address } from "viem";
import type { AccountBeingCreated } from "../config.js";
import { addressOfPublicKey, parseSecp256k1Pem } from "../kms/public-key.js";
import { MalformedRecord } from "../ledger/records.js";
import { LedgerUnavailable, type LedgerStore, type Precondition } from "../ledger/store.js";
import type { Logger } from "../log.js";
import { isRefusal, refuse, type Refusal } from "../refusal.js";
import type { CreationKms, ImportJob, ImportOutcome, KeyVersion } from "./creation-kms.js";
import { decodeImportRecord, encodeImportRecord, importRecordId, WALLET_IMPORTS, type ImportRecord } from "./import-record.js";

/** Import jobs per crypto key, each good for three days: two months of tries. */
export const MAX_IMPORT_JOBS = 20;

/**
 * A job this close to its expiry is not handed out any more: the owner still
 * has the seed's screen to go through before the browser wraps to it.
 */
export const IMPORT_JOB_MARGIN_MS = 60 * 60 * 1000;

export type CreationState =
  | "no-import-job" // none yet, or the last one expired
  | "import-job-pending"
  | "import-job-active"
  | "import-pending"
  | "imported"
  | "import-failed" // may be tried again, with the key wrapped again
  | "import-outcome-unknown"
  | "key-version-not-usable"; // disabled, destroyed, or a state this signer does not know

export interface CreationView {
  readonly state: CreationState;
  /** The job to wrap to; null when there is none, or none is needed any more. */
  readonly importJob: {
    readonly state: "pending" | "active";
    readonly publicKeyPem: string | null;
    readonly expiresAt: string | null;
  } | null;
  readonly keyVersion: {
    /** What the owner pins as `kmsKeyVersion`. */
    readonly name: string;
    readonly kmsState: string;
    /** Derived from the version's public key once it is enabled: what the owner compares, then pins as `address`. */
    readonly address: Address | null;
    readonly failureReason: string | null;
    /**
     * Whether this signer's own import made the version, by its ledger. False
     * for one that was in the crypto key before, or was made outside this
     * service: the owner then has more than the address to go by.
     */
    readonly importedByThisSigner: boolean;
  } | null;
}

export interface AccountBeingCreatedView {
  readonly id: string;
  readonly kind: string;
  readonly instance: string;
  readonly creation: CreationView;
}

export interface WalletCreationParts {
  readonly account: AccountBeingCreated;
  readonly instance: string;
  readonly kms: CreationKms;
  readonly ledgerStore: LedgerStore;
  readonly logger: Logger;
  readonly now: () => Date;
}

/** Where the import stands, from the ledger's record and the crypto key's versions. */
type Import =
  | { readonly at: "open" } // nothing was imported, and nothing can still be
  | { readonly at: "made"; readonly version: KeyVersion; readonly byThisSigner: boolean }
  | { readonly at: "failed"; readonly version: KeyVersion }
  | { readonly at: "unknown" };

interface Standing {
  readonly stands: Import;
  readonly record: ImportRecord | undefined;
  readonly precondition: Precondition;
  readonly highestVersion: number;
}

export class WalletCreation {
  constructor(private readonly parts: WalletCreationParts) {}

  /** The account as it is read while it is being created. Writes nothing. */
  async view(): Promise<AccountBeingCreatedView | Refusal> {
    const { account, instance } = this.parts;
    const creation = await this.guarded("read", async () => this.creationView((await this.standing()).stands));
    return isRefusal(creation) ? creation : { id: account.id, kind: account.kind, instance, creation };
  }

  /** The usable import job, created if there is none. Safe to call again: the app polls it until the job is active. */
  importJob(): Promise<CreationView | Refusal> {
    return this.guarded("import-job", async () => {
      const { stands } = await this.standing();
      if (stands.at === "made") return refuse("import-already-made");
      if (stands.at === "unknown") return refuse("import-outcome-unknown");
      if (!(await this.parts.kms.isKeyForImport())) return refuse("crypto-key-not-for-import");
      const found = await this.findImportJob(IMPORT_JOB_MARGIN_MS);
      if (found.job !== undefined) return this.creationView(stands, found.job);
      if (found.nextId === undefined) return refuse("import-jobs-used-up");
      const created = await this.parts.kms.createImportJob(found.nextId);
      if (created !== undefined) this.log("import-job-created", { importJob: created.name });
      // Another request created it at the same time: that one is the job.
      const job = created ?? (await this.parts.kms.importJob(found.nextId));
      if (job === undefined) return refuse("key-service-unavailable");
      return this.creationView(stands, job);
    });
  }

  importKey(wrappedKey: Uint8Array): Promise<CreationView | Refusal> {
    return this.guarded("import", async () => {
      const wrappedKeySha256 = sha256(wrappedKey);
      const { stands, record, precondition, highestVersion } = await this.standing();
      const sameRequest = record?.wrappedKeySha256 === wrappedKeySha256;
      if (stands.at === "unknown") return refuse("import-outcome-unknown");
      // The same request again is told what the key holds, whoever made it:
      // the read says whether this signer did.
      if (stands.at === "made" && !sameRequest) return refuse("import-already-made");
      if (stands.at === "made" || (stands.at === "failed" && sameRequest)) return this.creationView(stands);

      if (!(await this.parts.kms.isKeyForImport())) return refuse("crypto-key-not-for-import");
      // No margin here: a key wrapped to a job that was handed out in time is
      // imported as long as the job lasts.
      const { job } = await this.findImportJob(0);
      if (job?.state !== "ACTIVE") return refuse("import-job-not-active");

      const claim: ImportRecord = {
        status: "asked",
        cryptoKey: this.parts.account.kmsCryptoKey,
        importJob: job.name,
        wrappedKeySha256,
        highestVersionBefore: highestVersion,
        keyVersion: null,
        claimedAt: this.parts.now().toISOString(),
      };
      const claimed = await this.write(claim, precondition);
      if (claimed === undefined) return refuse("ledger-conflict", "No key was imported by this request.");
      this.log("import-asked", { importJob: job.name });

      let outcome: ImportOutcome;
      try {
        outcome = await this.parts.kms.importWrappedKey(job.name, wrappedKey);
      } catch (error) {
        this.warn("import-outcome-unknown", error);
        return refuse("import-outcome-unknown");
      }
      if (outcome.result === "rejected") {
        await this.recordOutcome({ ...claim, status: "rejected" }, claimed);
        return refuse("import-rejected", outcome.reason);
      }
      const { version } = outcome;
      this.log("import-made", { keyVersion: version.name, kmsState: version.state });
      await this.recordOutcome({ ...claim, status: "created", keyVersion: version.name }, claimed);
      return this.creationView(importOf(version, true));
    });
  }

  private async standing(): Promise<Standing> {
    const { account, kms, ledgerStore } = this.parts;
    // The record is read before the versions: a claim made after this read
    // fails this request's own claim, whatever the versions showed.
    const stored = await ledgerStore.get(WALLET_IMPORTS, importRecordId(account.kmsCryptoKey));
    const record = stored === undefined ? undefined : decodeImportRecord(stored.data, account.kmsCryptoKey);
    const versions = await kms.versions();
    return {
      stands: whereTheImportStands(record, versions),
      record,
      precondition: stored === undefined ? { mustNotExist: true } : { version: stored.version },
      highestVersion: Math.max(0, ...versions.map((version) => version.number)),
    };
  }

  /**
   * The account's jobs are named {crypto key}-import-{1, 2, …}, and the usable
   * one is the newest, while it lasts: the next is made only once the newest
   * has expired, or is within `margin` of it. So no record of them is needed,
   * two requests at once make one job, and the import uses the job the app was
   * last handed.
   */
  private async findImportJob(margin: number): Promise<{ job: ImportJob | undefined; nextId: string | undefined }> {
    const cryptoKeyId = this.parts.account.kmsCryptoKey.split("/").at(-1) as string;
    let newest: ImportJob | undefined;
    let nextId: string | undefined;
    for (let n = 1; n <= MAX_IMPORT_JOBS && nextId === undefined; n += 1) {
      const id = `${cryptoKeyId}-import-${n}`;
      const job = await this.parts.kms.importJob(id);
      if (job === undefined) nextId = id;
      else newest = job;
    }
    return newest !== undefined && !this.hasExpired(newest, margin) ? { job: newest, nextId: undefined } : { job: undefined, nextId };
  }

  private hasExpired(job: ImportJob, margin: number): boolean {
    return job.state === "EXPIRED" || (job.expireTime !== undefined && Date.parse(job.expireTime) - margin <= this.parts.now().getTime());
  }

  private async creationView(stands: Import, knownJob?: ImportJob): Promise<CreationView> {
    if (stands.at === "made") {
      const { name, state } = stands.version;
      const enabled = state === "ENABLED";
      const address = enabled ? addressOfPublicKey(parseSecp256k1Pem(await this.parts.kms.publicKeyPem(name))) : null;
      return {
        state: enabled ? "imported" : state === "PENDING_IMPORT" ? "import-pending" : "key-version-not-usable",
        importJob: null,
        keyVersion: { name, kmsState: state, address, failureReason: null, importedByThisSigner: stands.byThisSigner },
      };
    }
    if (stands.at === "unknown") return { state: "import-outcome-unknown", importJob: null, keyVersion: null };
    const job = knownJob ?? (await this.findImportJob(IMPORT_JOB_MARGIN_MS)).job;
    const importJob =
      job === undefined
        ? null
        : {
            state: job.state === "ACTIVE" ? ("active" as const) : ("pending" as const),
            publicKeyPem: job.publicKeyPem ?? null,
            expiresAt: job.expireTime ?? null,
          };
    if (stands.at === "failed") {
      const { name, state, importFailureReason } = stands.version;
      return {
        state: "import-failed",
        importJob,
        keyVersion: { name, kmsState: state, address: null, failureReason: importFailureReason ?? null, importedByThisSigner: true },
      };
    }
    return { state: importJob === null ? "no-import-job" : `import-job-${importJob.state}`, importJob, keyVersion: null };
  }

  /** The new version of the record, or undefined when another request changed it first. */
  private async write(record: ImportRecord, precondition: Precondition): Promise<string | undefined> {
    const id = importRecordId(record.cryptoKey);
    const result = await this.parts.ledgerStore.commit([
      { collection: WALLET_IMPORTS, id, data: encodeImportRecord(record), precondition },
    ]);
    return result.status === "committed" ? result.versions[0] : undefined;
  }

  /**
   * KMS has answered, and the caller is told what it said whether or not this
   * write succeeds. Without it the record stays an import with no answer: a
   * version that is there is shown, not as this signer's, and nothing more is
   * imported.
   */
  private async recordOutcome(record: ImportRecord, claimedVersion: string): Promise<void> {
    try {
      const written = await this.write(record, { version: claimedVersion });
      if (written === undefined) throw new Error("the record changed since it was claimed");
    } catch (error) {
      this.warn("import-outcome-not-recorded", error);
    }
  }

  /** Every failure to reach the ledger or KMS becomes a refusal, and every refusal is logged by its rule. */
  private async guarded<T>(what: string, run: () => Promise<T | Refusal>): Promise<T | Refusal> {
    let outcome: T | Refusal;
    try {
      outcome = await run();
    } catch (error) {
      if (error instanceof LedgerUnavailable) outcome = refuse("ledger-unavailable", "No key was imported by this request.");
      else if (error instanceof MalformedRecord) outcome = refuse("ledger-inconsistent", error.message);
      else {
        this.warn("creation-kms-failed", error);
        outcome = refuse("key-service-unavailable");
      }
    }
    if (isRefusal(outcome)) this.log("refused", { rule: outcome.rule, asked: what });
    return outcome;
  }

  private log(event: string, fields: Record<string, string>): void {
    this.parts.logger.info(event, { account: this.parts.account.id, ...fields });
  }

  private warn(event: string, error: unknown): void {
    this.parts.logger.warn(event, { account: this.parts.account.id, error: error instanceof Error ? error.message : "unknown" });
  }
}

function whereTheImportStands(record: ImportRecord | undefined, versions: readonly KeyVersion[]): Import {
  const claimed = record?.status === "asked" || record?.status === "created" ? record : undefined;
  // The version this signer's import made is the one KMS answered with, and
  // no other. An import that got no answer has none: a version numbered after
  // the claim may be anyone's, so it is never shown as this signer's, and a
  // failed one never frees the claim for another import.
  const answered = claimed?.keyVersion ?? null;
  const own = answered === null ? undefined : versions.find((version) => version.name === answered);
  const couldBeUsable = (version: KeyVersion | undefined) => version !== undefined && version.state !== "IMPORT_FAILED";
  const usable = couldBeUsable(own) ? own : versions.find(couldBeUsable);
  if (usable !== undefined) return importOf(usable, usable === own);
  if (own !== undefined) return importOf(own, true);
  if (claimed === undefined) return { at: "open" };
  if (answered === null) return { at: "unknown" };
  // KMS answered with this version and does not list it yet.
  return importOf({ name: answered, number: 0, state: "PENDING_IMPORT", importFailureReason: undefined }, true);
}

function importOf(version: KeyVersion, byThisSigner: boolean): Import {
  return version.state === "IMPORT_FAILED" ? { at: "failed", version } : { at: "made", version, byThisSigner };
}
