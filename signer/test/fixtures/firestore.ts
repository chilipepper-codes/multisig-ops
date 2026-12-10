// Firestore request and response fixtures.
//
// WRITTEN FROM GOOGLE'S DOCUMENTATION (the REST reference of
// projects.databases.documents.get and .commit, the Document, Value, Write and
// Precondition types, read 2026-12-04), NOT CAPTURED FROM A LIVE CALL. Which
// error a failed "must not exist" precondition returns is itself to verify
// (ADR-003, "To verify at build"); the client reads ALREADY_EXISTS,
// FAILED_PRECONDITION and ABORTED as a conflict.

export const DATABASE = "projects/signer-test-project/databases/(default)";

export function documentResponse(collection: string, id: string, fields: Record<string, unknown>, updateTime: string) {
  return {
    name: `${DATABASE}/documents/${collection}/${id}`,
    fields,
    createTime: "2026-12-10T12:00:00.000000Z",
    updateTime,
  };
}

export function commitResponse(updateTimes: readonly string[]) {
  return {
    writeResults: updateTimes.map((updateTime) => ({ updateTime })),
    commitTime: updateTimes[0] ?? "2026-12-10T12:00:00.000000Z",
  };
}
