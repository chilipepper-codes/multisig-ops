// The Firestore REST client against fixtures written from the documented
// shapes (test/fixtures/firestore.ts): not a live call.

import { describe, expect, it } from "vitest";
import { FirestoreStore, FIRESTORE_BASE_URL } from "../src/ledger/firestore-store.js";
import { LedgerUnavailable } from "../src/ledger/store.js";
import { FakeFetch, googleError, json, staticToken } from "./support/fake-fetch.js";
import { commitResponse, DATABASE, documentResponse } from "./fixtures/firestore.js";

function store(fetch: FakeFetch): FirestoreStore {
  return new FirestoreStore("signer-test-project", "(default)", staticToken, fetch.fetch);
}

describe("FirestoreStore.get", () => {
  it("reads a document's string and null fields, with its updateTime as the version", async () => {
    const fetch = new FakeFetch().answer(
      json(200, documentResponse("nonce-claims", "a-1-7", { attemptId: { stringValue: "x" }, signedRaw: { nullValue: null } }, "2026-12-10T12:00:01.5Z")),
    );
    expect(await store(fetch).get("nonce-claims", "a-1-7")).toEqual({
      data: { attemptId: "x", signedRaw: null },
      version: "2026-12-10T12:00:01.5Z",
    });
    expect(fetch.requests).toEqual([
      {
        url: `${FIRESTORE_BASE_URL}/${DATABASE}/documents/nonce-claims/a-1-7`,
        method: "GET",
        headers: { Authorization: "Bearer ya29.test-token" },
        body: undefined,
      },
    ]);
  });

  it("reads a document with no fields as empty", async () => {
    const response = documentResponse("c", "d", {}, "t1") as Record<string, unknown>;
    delete response.fields;
    expect(await store(new FakeFetch().answer(json(200, response))).get("c", "d")).toEqual({ data: {}, version: "t1" });
  });

  it("returns nothing on 404", async () => {
    expect(await store(new FakeFetch().answer(googleError(404, "NOT_FOUND"))).get("c", "d")).toBeUndefined();
  });

  it.each([
    ["another document's name", documentResponse("c", "other", {}, "t1")],
    ["an integer field", documentResponse("c", "d", { n: { integerValue: "1" } }, "t1")],
    ["a field that is not an object", documentResponse("c", "d", { n: 1 }, "t1")],
    ["fields that are not an object", { ...documentResponse("c", "d", {}, "t1"), fields: "x" }],
    ["no updateTime", { ...documentResponse("c", "d", {}, "t1"), updateTime: undefined }],
  ])("treats %s as the ledger being unavailable", async (_name, body) => {
    await expect(store(new FakeFetch().answer(json(200, body))).get("c", "d")).rejects.toThrow(LedgerUnavailable);
  });

  it("treats a network failure, a token failure or a server error as unavailable", async () => {
    await expect(store(new FakeFetch().answer(new Error("reset"))).get("c", "d")).rejects.toThrow(LedgerUnavailable);
    await expect(store(new FakeFetch().answer(googleError(503, "UNAVAILABLE"))).get("c", "d")).rejects.toThrow(
      LedgerUnavailable,
    );
    const failingTokens = { token: () => Promise.reject(new Error("metadata server down")) };
    await expect(new FirestoreStore("signer-test-project", "(default)", failingTokens, new FakeFetch().fetch).get("c", "d")).rejects.toThrow(LedgerUnavailable);
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const oddTokens = { token: () => Promise.reject("odd") };
    await expect(new FirestoreStore("signer-test-project", "(default)", oddTokens, new FakeFetch().fetch).get("c", "d")).rejects.toThrow("Firestore could not be reached");
  });
});

describe("FirestoreStore.commit", () => {
  it("sends every write in one commit, with exists:false or updateTime preconditions", async () => {
    const fetch = new FakeFetch().answer(json(200, commitResponse(["t2", "t3"])));
    const result = await store(fetch).commit([
      { collection: "nonce-claims", id: "a-1-7", data: { attemptId: "x", signedRaw: null }, precondition: { mustNotExist: true } },
      { collection: "attempt-index", id: "a-1-ff", data: { nonce: "7" }, precondition: { version: "t1" } },
    ]);
    expect(result).toEqual({ status: "committed", versions: ["t2", "t3"] });
    expect(fetch.requests).toEqual([
      {
        url: `${FIRESTORE_BASE_URL}/${DATABASE}/documents:commit`,
        method: "POST",
        headers: { Authorization: "Bearer ya29.test-token", "Content-Type": "application/json" },
        body: {
          writes: [
            {
              update: {
                name: `${DATABASE}/documents/nonce-claims/a-1-7`,
                fields: { attemptId: { stringValue: "x" }, signedRaw: { nullValue: null } },
              },
              currentDocument: { exists: false },
            },
            {
              update: { name: `${DATABASE}/documents/attempt-index/a-1-ff`, fields: { nonce: { stringValue: "7" } } },
              currentDocument: { updateTime: "t1" },
            },
          ],
        },
      },
    ]);
  });

  it.each(["ALREADY_EXISTS", "FAILED_PRECONDITION", "ABORTED"])("reads %s as a conflict", async (status) => {
    const fetch = new FakeFetch().answer(googleError(status === "ALREADY_EXISTS" ? 409 : 400, status));
    expect(await store(fetch).commit([{ collection: "c", id: "d", data: {}, precondition: { mustNotExist: true } }])).toEqual({
      status: "conflict",
    });
  });

  it.each([
    ["a server error", googleError(500, "INTERNAL")],
    ["a body that is not JSON", new Response("oops", { status: 200 })],
    ["one write result too few", json(200, commitResponse([]))],
    ["a write result without updateTime", json(200, { writeResults: [{}] })],
    ["a write result that is not an object", json(200, { writeResults: [null] })],
  ])("treats %s as unavailable", async (_name, response) => {
    await expect(
      store(new FakeFetch().answer(response)).commit([{ collection: "c", id: "d", data: {}, precondition: { mustNotExist: true } }]),
    ).rejects.toThrow(LedgerUnavailable);
  });
});
