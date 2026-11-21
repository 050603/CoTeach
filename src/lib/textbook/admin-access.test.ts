import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(), list: vi.fn(), textbook: vi.fn(), update: vi.fn(),
  jobs: vi.fn(), latestJob: vi.fn(), updateJob: vi.fn(),
  countSections: vi.fn(), updateRevision: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: {
  user: { findUnique: mocks.user },
  textbook: { findMany: mocks.list, findUnique: mocks.textbook, update: mocks.update },
  generationJob: { findMany: mocks.jobs, findFirst: mocks.latestJob, update: mocks.updateJob },
  textbookSection: { count: mocks.countSections },
  textbookRevision: { update: mocks.updateRevision },
} }));
import { listTextbooks, retryTextbookIngest, updateTextbook } from "./service";

const now = new Date("2026-10-29T00:00:00Z");
const textbook = { id: "textbook", title: "教材", author: null, description: null, maintainerId: "teacher",
  maintainer: { id: "teacher", username: "teacher", displayName: "上传教师" }, status: "ACTIVE", archivedAt: null,
  createdAt: now, updatedAt: now, currentRevision: null, revisions: [] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ role: "ADMIN", status: "ACTIVE" });
  mocks.list.mockResolvedValue([textbook]);
  mocks.textbook.mockResolvedValue(textbook);
  mocks.update.mockResolvedValue({ ...textbook, title: "管理员维护" });
  mocks.jobs.mockResolvedValue([]);
});

describe("textbook administrator permissions", () => {
  it("keeps the shared library and owner display while allowing a mine filter", async () => {
    const all = await listTextbooks();
    expect(all.textbooks[0].owner).toEqual(textbook.maintainer);
    expect(mocks.list.mock.calls[0][0].where).not.toHaveProperty("maintainerId");
    await listTextbooks({ maintainerId: "admin" });
    expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ maintainerId: "admin" }) }));
  });

  it("allows a current administrator to maintain a foreign textbook without changing ownership", async () => {
    await updateTextbook("textbook", "admin", { title: "管理员维护", archived: true });
    expect(mocks.user).toHaveBeenCalledWith({ where: { id: "admin" }, select: { role: true, status: true } });
    const mutation = mocks.update.mock.calls[0][0].data;
    expect(mutation).toMatchObject({ title: "管理员维护", status: "ARCHIVED" });
    expect(mutation).not.toHaveProperty("maintainerId");
  });

  it.each([
    { role: "TEACHER", status: "ACTIVE" },
    { role: "ADMIN", status: "DISABLED" },
    null,
  ])("rejects foreign maintenance and retry when the live administrator grant is absent: %s", async account => {
    mocks.user.mockResolvedValue(account);
    await expect(updateTextbook("textbook", "caller", { title: "不能修改" })).rejects.toMatchObject({ code: "TEXTBOOK_FORBIDDEN" });
    await expect(retryTextbookIngest("textbook", "caller")).rejects.toMatchObject({ code: "TEXTBOOK_FORBIDDEN" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("retains a busy ingest lock for administrators", async () => {
    mocks.textbook.mockResolvedValue({ ...textbook, currentRevision: { id: "revision" } });
    mocks.latestJob.mockResolvedValue({ status: "RUNNING" });
    await expect(retryTextbookIngest("textbook", "admin")).rejects.toMatchObject({ code: "TEXTBOOK_JOB_BUSY" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("retries a failed embedding step using the saved PDF structure even when OCR is still pending", async () => {
    const revision = { id: "revision", status: "WAITING_EMBEDDING", parseVersion: "previous",
      metadata: { format: "PDF", waitingForOcr: true } };
    mocks.textbook.mockResolvedValue({ ...textbook, currentRevisionId: revision.id, currentRevision: revision });
    mocks.latestJob.mockResolvedValue({ id: "job", status: "FAILED", step: "embedding" });
    mocks.countSections.mockResolvedValue(1);
    mocks.updateJob.mockResolvedValue({ id: "job", status: "QUEUED", step: "embedding", createdAt: now, updatedAt: now });

    await expect(retryTextbookIngest("textbook", "admin")).resolves.toMatchObject({
      revisionId: revision.id, job: { status: "queued", step: "embedding" },
    });
    expect(mocks.updateJob).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "job" }, data: expect.objectContaining({ status: "QUEUED", step: "embedding" }),
    }));
    expect(mocks.updateRevision).toHaveBeenCalledWith({ where: { id: revision.id }, data: {
      status: "WAITING_EMBEDDING", readyAt: null, error: null,
    } });
  });
});
