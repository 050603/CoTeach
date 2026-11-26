import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TeacherClaims } from "@/lib/auth/session";
import { getCourseLibraryVisibility, readPrivateTemplateVersion, setCourseLibraryVisibility, readCourseLibraryCards } from "./course-library";
import { createPblTemplateCourse, encodePblTemplate } from "./pbl-template";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  classroomTemplate: { findUnique: vi.fn() },
  classroomTemplateVersion: { findFirst: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  fileAsset: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
const assertReview = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ prisma: db }));
vi.mock("@/lib/db/transaction-retry", () => ({ runMutationTransaction: (operation: (tx: typeof db) => unknown) => operation(db) }));
vi.mock(import("@/lib/course-quality-review/review-service"), async (importOriginal) => ({
  ...await importOriginal(),
  assertCourseTeacherReview: assertReview,
}));

const templateId = "course";
const ownerId = "course-author";
const admin: TeacherClaims = { role: "admin", sub: "admin", username: "admin", displayName: "管理员", sv: 1 };
const owner: TeacherClaims = { role: "teacher", sub: ownerId, username: "author", displayName: "课程作者", sv: 1 };
const otherTeacher: TeacherClaims = { role: "teacher", sub: "another-teacher", username: "other", displayName: "其他教师", sv: 1 };
const published = { id: "version-2", version: 2, librarySharedAt: null };

beforeEach(() => {
  vi.resetAllMocks();
  db.user.findUnique.mockImplementation(async ({ where: { id } }) => ({
    id, role: id === admin.sub ? "ADMIN" : "TEACHER", status: "ACTIVE", sessionVersion: 1,
  }));
  db.classroomTemplate.findUnique.mockResolvedValue({ ownerId, status: "ACTIVE" });
  db.classroomTemplateVersion.findMany.mockResolvedValue([published]);
});

describe("course library compact reads", () => {
  it("confines a requested private version to the given template and viewer's scope", async () => {
    await readPrivateTemplateVersion(owner, templateId, published.id);
    expect(db.classroomTemplateVersion.findFirst).toHaveBeenLastCalledWith({
      where: { id: published.id, templateId, template: { status: { notIn: ["DELETED", "deleted"] }, ownerId } },
      select: { id: true, snapshot: true },
    });
    await readPrivateTemplateVersion(admin, templateId, published.id);
    expect(db.classroomTemplateVersion.findFirst.mock.lastCall?.[0].where.template).not.toHaveProperty("ownerId");
  });
  it("checks management access before reading any card rows", async () => {
    await expect(readCourseLibraryCards(owner, "manage")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("course library visibility", () => {
  it("allows an administrator to open another teacher's course using the author's resource grants", async () => {
    const assetId = "36a7aab0-aa61-49ba-b404-3bfdb558edc1";
    const course = createPblTemplateCourse(templateId, {
      name: "组织课程",
      resources: [{ id: assetId, type: "document", title: "教学资料", size: "1 KB", url: `/api/uploads/${assetId}` }],
    });
    db.classroomTemplateVersion.findUniqueOrThrow.mockResolvedValue({
      ...published, templateId, snapshot: encodePblTemplate(course), libraryAssets: null,
      template: { ownerId },
    });
    db.fileAsset.findMany.mockResolvedValue([{ id: assetId }]);
    db.$queryRaw.mockResolvedValue([{ id: assetId }]);

    await expect(getCourseLibraryVisibility(admin, templateId)).resolves.toMatchObject({ allowed: true, shared: null });
    await expect(setCourseLibraryVisibility(admin, templateId, { open: true, versionId: published.id })).resolves.toMatchObject({
      shared: { id: published.id, number: published.version },
    });
    expect(assertReview).toHaveBeenCalledWith(expect.objectContaining({ id: templateId }), ownerId);
    expect(db.fileAsset.findMany.mock.calls[0][0].where.OR[0].OR).toContainEqual({ uploadedById: ownerId });
    expect(db.classroomTemplateVersion.update).toHaveBeenCalledWith({
      where: { id: published.id },
      data: { librarySharedAt: expect.any(Date), libraryAssets: { classrooms: [], media: [], uploads: [assetId] } },
    });
  });

  it("allows the administrator to close the version they inspected", async () => {
    db.classroomTemplateVersion.findMany.mockResolvedValue([{ ...published, librarySharedAt: new Date() }]);
    await expect(setCourseLibraryVisibility(admin, templateId, { open: false, versionId: "old-version" })).rejects.toMatchObject({
      code: "VERSION_CHANGED",
    });
    expect(db.classroomTemplateVersion.update).not.toHaveBeenCalled();
    await expect(setCourseLibraryVisibility(admin, templateId, { open: false, versionId: published.id })).resolves.toMatchObject({ shared: null });
    expect(db.classroomTemplateVersion.update).toHaveBeenCalledWith({
      where: { id: published.id }, data: { librarySharedAt: null },
    });
  });

  it("continues to authorize the author and reject a different ordinary teacher", async () => {
    await expect(getCourseLibraryVisibility(owner, templateId)).resolves.toMatchObject({ allowed: true });
    await expect(getCourseLibraryVisibility(otherTeacher, templateId)).resolves.toEqual({ allowed: false, published: null, shared: null });
    await expect(setCourseLibraryVisibility(otherTeacher, templateId, { open: true, versionId: published.id })).rejects.toMatchObject({
      status: 403,
    });
    expect(db.classroomTemplateVersion.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("rejects archived courses and drafts even for administrators", async () => {
    db.classroomTemplate.findUnique.mockResolvedValueOnce({ ownerId, status: "ARCHIVED" });
    await expect(setCourseLibraryVisibility(admin, templateId, { open: true, versionId: published.id })).rejects.toMatchObject({ status: 403 });
    db.classroomTemplateVersion.findMany.mockResolvedValue([]);
    await expect(setCourseLibraryVisibility(admin, templateId, { open: true, versionId: "draft" })).rejects.toMatchObject({
      code: "VERSION_CHANGED",
    });
    expect(db.classroomTemplateVersion.update).not.toHaveBeenCalled();
  });
});
