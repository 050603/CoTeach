// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const mocks = vi.hoisted(() => ({ admitted: vi.fn(), query: vi.fn(), checkpoint: vi.fn() }));
const earlyGuard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/courses/early-project-write-scope", () => ({ assertEarlyProjectWriteAccess: earlyGuard }));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/db/transaction-retry", () => ({ hasCourseMutationAdmission: mocks.admitted }));
vi.mock("@/lib/db/session-repository", () => ({ lockProjectedCourse: vi.fn() }));
vi.mock("@/lib/evaluation/process-checkpoints", () => ({ recordProcessCheckpoint: mocks.checkpoint }));
import { commitDocumentArchive, type DocumentArchiveCommit } from "./document-finalize";
const tx = { $queryRaw: mocks.query } as unknown as Prisma.TransactionClient;
const input = (originalPayload: unknown = { view: { content: "<p>文稿</p>", version: 3 }, extra: { retained: true } }): DocumentArchiveCommit => ({
  courseId: "course", studentId: "student", participationId: "person", offeringId: "offering", sessionVersion: 7,
  submissionId: "submission", submissionViewId: "view-id", originalPayload, expectedVersion: 3,
  receiptKey: "receipt", fingerprint: "fingerprint", requestId: "request", title: "a/b:文稿", uploadId: "upload",
  storageKey: "file.docx", size: 123, sha256: "hash", sourceHtml: "<p>文稿</p>",
});
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-27T10:11:12.345Z"));
  mocks.admitted.mockReturnValue(true);
  mocks.query.mockImplementation(async (sql, ...values) => sql.join("?").includes('UPDATE "DomainEvent" d SET payload')
    ? [{ mutationVersion: 19 }]
    : [{ payload: { ...JSON.parse(values.at(-1)), sequence: 17 }, reused: false, error_code: null }]);
});
afterEach(() => vi.useRealTimers());
describe("atomic archive commit and delivery metadata", () => {
  it("rejects an unapproved early archive before invoking the atomic commit", async () => {
    earlyGuard.mockRejectedValueOnce(Object.assign(new Error("entry required"), { code: "EARLY_PROJECT_ENTRY_REQUIRED" }));
    await expect(commitDocumentArchive(tx, input())).rejects.toMatchObject({ code: "EARLY_PROJECT_ENTRY_REQUIRED" });
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("passes original CAS and JS-prepared draft to the atomic helper, then records its exact locked version", async () => {
    const mark = vi.fn(); const original = input(); const result = await commitDocumentArchive(tx, original, mark);
    expect(mocks.query).toHaveBeenCalledTimes(2);
    const [sql, contextJson, originalJson, draftJson, receiptJson] = mocks.query.mock.calls[0];
    expect(sql.join("?")).toContain("openpbl_document_archive_commit_v1");
    expect(JSON.parse(originalJson)).toEqual(original.originalPayload);
    expect(JSON.parse(draftJson)).toEqual({ view: { content: "<p>文稿</p>", version: 4, status: "submitted", submittedAt: "2026-09-27T10:11:12.345Z" }, extra: { retained: true } });
    expect(JSON.parse(contextJson)).toMatchObject({ sessionVersion: 7, filename: "a_b_文稿.docx", sourceHtml: "<p>文稿</p>", submittedAt: "2026-09-27T10:11:12.345Z" });
    expect(result.payload).toEqual({ ...JSON.parse(receiptJson), sequence: 17, mutationVersion: 19 });
    expect(result.payload).toMatchObject({ sourceVersion: 3, submissionVersion: 4, stageKey: "make", submissionId: "view-id", size: 123 });
    const [metadataSql, ...metadataValues] = mocks.query.mock.calls[1];
    expect(metadataSql.join("?")).toContain('ci."runtimeConfig" -> \'version\'');
    expect(metadataSql.join("?")).toContain('RETURNING d.payload -> \'mutationVersion\' AS "mutationVersion"');
    expect(metadataValues).toEqual(["course", "receipt", "student", "person"]);
    expect(mark.mock.calls).toEqual([["lock_scope_write"]]);
  });
  it("freezes the optional revision note in the draft and immutable receipt", async () => {
    const result = await commitDocumentArchive(tx, { ...input(), revisionNote: "补充测试依据" });
    expect(result.payload.revisionNote).toBe("补充测试依据");
    expect(JSON.parse(mocks.query.mock.calls[0][3]).view.revisionNote).toBe("补充测试依据");
  });
  it.each([null, [], "scalar", { view: null, retained: true }, { view: false, retained: true }, { view: 0, retained: true }, { view: "", retained: true }, { view: [], retained: true }, { content: "legacy-flat", version: 3 }])("keeps existing JS object/view semantics for %j", async original => {
    await commitDocumentArchive(tx, input(original));
    const plain = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const base = plain(original);
    const draft = { ...plain(base.view ?? base), version: 4, status: "submitted", submittedAt: "2026-09-27T10:11:12.345Z" };
    expect(JSON.parse(mocks.query.mock.calls[0][3])).toEqual(base.view ? { ...base, view: draft } : draft);
  });
  it.each([["UNAUTHENTICATED", 401], ["STUDENT_SCOPE_MISMATCH", 403], ["IDEMPOTENCY_CONFLICT", 409], ["DRAFT_VERSION_CONFLICT", 409], ["COURSE_LOCKED", 409]])("maps explicit %s result without additional SQL", async (code, status) => {
    mocks.query.mockResolvedValue([{ payload: null, reused: false, error_code: code }]);
    await expect(commitDocumentArchive(tx, input())).rejects.toMatchObject({ code, status });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, 6])("returns a replay receipt with mutationVersion %j unchanged instead of assigning the current version", async mutationVersion => {
    const receipt = { versionId: "original-version", sequence: 8, submittedAt: "old", fingerprint: "original", ...(mutationVersion === undefined ? {} : { mutationVersion }) };
    mocks.query.mockResolvedValue([{ payload: receipt, reused: true, error_code: null }]);
    expect(await commitDocumentArchive(tx, input())).toEqual({ payload: receipt, reused: true });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it("records the exact post-write version on the separate-query fallback", async () => {
    mocks.admitted.mockReturnValue(false);
    mocks.query.mockResolvedValueOnce([{ userStatus: "ACTIVE", userRole: "STUDENT", sessionVersion: 7,
      researchKey: "research", instanceStatus: "TEACHING", offeringStatus: "OPEN", enrollmentStatus: "ACTIVE",
      archivedAt: null, unchanged: true, receipt: null, sequence: 17 }]);
    mocks.query.mockResolvedValueOnce([{ id: "version" }]);
    const result = await commitDocumentArchive(tx, input());
    expect(result.payload).toMatchObject({ sequence: 17, mutationVersion: 19 });
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls[2][0].join("?")).toContain('UPDATE "DomainEvent" d SET payload');
  });
  it.each([true, false])("records the new V2 formal submission in the archive transaction (admitted: %s)", async admitted => {
    mocks.admitted.mockReturnValue(admitted);
    const implementation = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql, ...values) => {
      if (sql.join("?").includes('UPDATE "DomainEvent" d SET payload')) {
        return [{ mutationVersion: 19, processEvaluationEnabled: true }];
      }
      return implementation(sql, ...values);
    });
    if (!admitted) {
      mocks.query.mockResolvedValueOnce([{ userStatus: "ACTIVE", userRole: "STUDENT", sessionVersion: 7,
        researchKey: "research", instanceStatus: "TEACHING", offeringStatus: "OPEN", enrollmentStatus: "ACTIVE",
        archivedAt: null, unchanged: true, receipt: null, sequence: 17 }]);
      mocks.query.mockResolvedValueOnce([{ id: "version" }]);
    }
    const result = await commitDocumentArchive(tx, input());
    expect(result.payload.mutationVersion).toBe(19);
    expect(mocks.checkpoint).toHaveBeenCalledExactlyOnceWith(tx, {
      instanceId: "course", offeringId: "offering", participationId: "person", actorId: "student",
      kind: "practice-submission", occurredAt: new Date(result.payload.submittedAt as string), triggerKey: "receipt",
      submissionKey: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });
  it.each([undefined, 6])("does not reassign version %j when a fallback receipt wins during rendering", async mutationVersion => {
    mocks.admitted.mockReturnValue(false);
    const receipt = { fingerprint: "fingerprint", versionId: "original-version", ...(mutationVersion === undefined ? {} : { mutationVersion }) };
    mocks.query.mockResolvedValueOnce([{ userStatus: "ACTIVE", userRole: "STUDENT", sessionVersion: 7,
      enrollmentStatus: "ACTIVE", receipt }]);
    expect(await commitDocumentArchive(tx, input())).toEqual({ payload: receipt, reused: true });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.checkpoint).not.toHaveBeenCalled();
  });
  it("propagates metadata failure so the enclosing transaction rolls back the entire archive", async () => {
    const error = new Error("metadata write failed");
    const implementation = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementationOnce(implementation).mockRejectedValueOnce(error);
    await expect(commitDocumentArchive(tx, input())).rejects.toBe(error);
  });
  it("propagates database rejection verbatim instead of hiding rollback/timeout failures", async () => {
    const error = new Error("injected audit failure"); mocks.query.mockRejectedValue(error);
    await expect(commitDocumentArchive(tx, input())).rejects.toBe(error);
  });
  it.each([[], [{ payload: {}, reused: false, error_code: "UNKNOWN" }], [{ payload: null, reused: false, error_code: null }]].map(result => ({ result })))("rejects invalid function result %j", async ({ result }) => {
    mocks.query.mockResolvedValue(result); await expect(commitDocumentArchive(tx, input())).rejects.toThrow(/Document archive commit/);
  });
});
