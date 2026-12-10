// The ledger's storage in Firestore, over its REST API with Node's own fetch
// (ADR-003 sections 1 and 5).
//
// FROM THE DOCUMENTATION, NOT YET FROM A LIVE CALL (ADR-003, "To verify at
// build"; proved on the test instance):
//   GET  {database}/documents/{collection}/{id}
//        -> 200 { "name", "fields": { f: { "stringValue" } | { "nullValue": null } },
//                 "createTime", "updateTime" }, or 404 when there is none
//   POST {database}/documents:commit
//        body { "writes": [ { "update": { "name", "fields" },
//                             "currentDocument": { "exists": false } | { "updateTime" } } ] }
//        -> 200 { "writeResults": [ { "updateTime" } ], "commitTime" }
//        A commit applies all its writes or none.
//   A failed precondition: the status Firestore returns is itself to verify
//   (ADR-003). ALREADY_EXISTS, FAILED_PRECONDITION and ABORTED are read as a
//   conflict; every other failure as "unavailable". Either way nothing is
//   signed: the rules refuse, and the same intent may be sent again.
//
// A document's version is its updateTime.

import type { AccessTokenSource } from "../google/access-token.js";
import { GoogleApiError, GOOGLE_TIMEOUT_MS, readJsonObject, type Fetch } from "../google/http.js";
import {
  LedgerUnavailable,
  type CommitResult,
  type DocumentData,
  type DocumentWrite,
  type LedgerStore,
  type StoredDocument,
} from "./store.js";

export const FIRESTORE_BASE_URL = "https://firestore.googleapis.com/v1";
const CONFLICT_STATUSES = ["ALREADY_EXISTS", "FAILED_PRECONDITION", "ABORTED"];

export class FirestoreStore implements LedgerStore {
  private readonly databaseName: string;

  constructor(
    project: string,
    database: string,
    private readonly tokens: AccessTokenSource,
    private readonly fetchFn: Fetch,
    private readonly baseUrl: string = FIRESTORE_BASE_URL,
  ) {
    this.databaseName = `projects/${project}/databases/${database}`;
  }

  async get(collection: string, id: string): Promise<StoredDocument | undefined> {
    const response = await this.send(`${this.baseUrl}/${this.documentName(collection, id)}`, { method: "GET" });
    if (response.status === 404) {
      await response.body?.cancel();
      return undefined;
    }
    const body = await this.readBody(response, "Firestore get");
    if (body.name !== this.documentName(collection, id)) {
      throw new LedgerUnavailable("Firestore get: the response names another document");
    }
    return { data: decodeFields(body.fields), version: updateTime(body.updateTime) };
  }

  async commit(writes: readonly DocumentWrite[]): Promise<CommitResult> {
    const requestBody = {
      writes: writes.map((write) => ({
        update: { name: this.documentName(write.collection, write.id), fields: encodeFields(write.data) },
        currentDocument:
          "mustNotExist" in write.precondition ? { exists: false } : { updateTime: write.precondition.version },
      })),
    };
    const response = await this.send(`${this.baseUrl}/${this.databaseName}/documents:commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
    let body: Record<string, unknown>;
    try {
      body = await readJsonObject(response, "Firestore commit");
    } catch (error) {
      if (error instanceof GoogleApiError && CONFLICT_STATUSES.includes(error.googleStatus ?? "")) {
        return { status: "conflict" };
      }
      throw new LedgerUnavailable(error instanceof Error ? error.message : "Firestore commit failed");
    }
    const results = body.writeResults;
    if (!Array.isArray(results) || results.length !== writes.length) {
      throw new LedgerUnavailable("Firestore commit: one write result per write was expected");
    }
    return {
      status: "committed",
      versions: results.map((result: unknown) =>
        updateTime(typeof result === "object" && result !== null ? (result as Record<string, unknown>).updateTime : undefined),
      ),
    };
  }

  private documentName(collection: string, id: string): string {
    return `${this.databaseName}/documents/${collection}/${id}`;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      const token = await this.tokens.token();
      return await this.fetchFn(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new LedgerUnavailable(error instanceof Error ? error.message : "Firestore could not be reached");
    }
  }

  private async readBody(response: Response, what: string): Promise<Record<string, unknown>> {
    try {
      return await readJsonObject(response, what);
    } catch (error) {
      throw new LedgerUnavailable(error instanceof Error ? error.message : `${what} failed`);
    }
  }
}

/** Only strings and nulls are written (store.ts); anything else read back is refused. */
function encodeFields(data: DocumentData): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    fields[key] = value === null ? { nullValue: null } : { stringValue: value };
  }
  return fields;
}

function decodeFields(fields: unknown): DocumentData {
  if (fields === undefined) return {};
  if (typeof fields !== "object" || fields === null) {
    throw new LedgerUnavailable("Firestore: fields is not an object");
  }
  const data: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(fields as Record<string, unknown>)) {
    const field = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
    if (typeof field.stringValue === "string") data[key] = field.stringValue;
    else if ("nullValue" in field) data[key] = null;
    else throw new LedgerUnavailable(`Firestore: field ${key} is neither a string nor null`);
  }
  return data;
}

function updateTime(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new LedgerUnavailable("Firestore: no updateTime");
  }
  return value;
}
