import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import { emptyResourcePackageDraft, stagePlanFromResourcePackage } from "@/lib/resource-package/types";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";
import type { Course } from "@/lib/session/types";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), load: vi.fn(), save: vi.fn(), design: vi.fn(), content: vi.fn(), file: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { fileAsset: { findFirst: mocks.file } } }));
vi.mock("@/lib/platform/template-access", () => ({ authorizeTemplateRequest: mocks.authorize }));
vi.mock("@/lib/platform/pbl-template-repository", () => ({ loadPblTemplateCourse: mocks.load }));
vi.mock("@/lib/session/server-store", () => ({ updateCourse: mocks.save }));
vi.mock("@/lib/course-generation/job-storage", () => ({ designGenerationJobs: { findUnique: mocks.design }, contentGenerationJobs: { findUnique: mocks.content } }));
import { PATCH } from "./route";

let course: Course;
beforeEach(() => {
  vi.resetAllMocks();
  course = createPblTemplateCourse("course", { name: "知识表示", subject: "人工智能", grade: "本科一年级", hours: 2.25, learningObjectives: ["理解知识表示"] });
  course.version = 10;
  course.status = "ready";
  const draft = { ...emptyResourcePackageDraft(), stageMode: "configurable" as const, courseName: course.name, grade: course.grade, learningObjectives: ["理解知识表示"], totalMinutes: 135,
    knowledgePoints: [{ name: "符号与向量", description: "比较两条路线", subPoints: [] }] };
  draft.stages = draft.stages.map((stage) => ({ ...stage, enabled: ["launch", "ai-learning", "make"].includes(stage.key), durationMin: stage.key === "ai-learning" ? 60 : null }));
  course.content.stagePlan = stagePlanFromResourcePackage(draft);
  course.stages = getStagesForCourseStagePlan(course.content.stagePlan);
  course.content.resourcePackage = { schemaVersion: 2, id: "package", revision: 4, source: { id: "zip", fileName: "资料.zip", url: "/api/uploads/zip" }, documents: {}, draft, confirmedAt: "2026-10-28T00:00:00Z" };
  course.resources = [{ id: "pdf", title: "教师课件", url: "/api/uploads/pdf", type: "PDF", size: "1 MiB", downloadedBy: [], stageKey: "make" }];
  course.aiLearningClassroomId = "lecture";
  course.content._openmaicSceneOutlines = [{ id: "page", type: "slide", title: "知识讲解", stageKey: "ai-learning" }];
  course.content.teacherReview = { signature: "review", classroomId: "lecture" } as NonNullable<Course["content"]["teacherReview"]>;
  mocks.authorize.mockResolvedValue("teacher");
  mocks.load.mockImplementation(async () => course);
  mocks.design.mockResolvedValue(null);
  mocks.content.mockResolvedValue(null);
  mocks.save.mockImplementation(async (_id: string, updater: (value: Course) => Course) => {
    course = { ...updater(course), version: course.version! + 1 };
    return { courses: [course] };
  });
});
const patch = (stageKey: string, enabled: boolean, expectedVersion = 10) => PATCH(new Request("http://localhost/api/courses/course/stage-settings", {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stageKey, enabled, expectedVersion }),
}), { params: Promise.resolve({ courseId: "course" }) });

describe("course stage settings", () => {
  it("turns an optional stage off and back on while retaining all source and lecture assets", async () => {
    const source = structuredClone(course.content.resourcePackage);
    const review = structuredClone(course.content.teacherReview);
    expect((await patch("make", false)).status).toBe(200);
    expect(course.content.stagePlan?.stages).toHaveLength(5);
    expect(course.stages.map((stage) => stage.key)).toEqual(["launch", "ai-learning"]);
    expect(course.resources?.[0].url).toBe("/api/uploads/pdf");
    expect(course.aiLearningClassroomId).toBe("lecture");
    expect(course.content._openmaicSceneOutlines?.[0].id).toBe("page");
    expect(course.content.teacherReview).toEqual(review);
    expect(course.content.resourcePackage).toEqual(source);
    expect(course.content.designWorkspaceRevision).toBeUndefined();
    expect(course.status).toBe("preparing");
    expect((await patch("make", true, 11)).status).toBe(200);
    expect(course.stages.map((stage) => stage.key)).toEqual(["launch", "ai-learning", "make"]);
    expect(course.resources).toHaveLength(1);
    expect(mocks.save).toHaveBeenCalledWith("course", expect.any(Function), { actor: { id: "teacher", role: "teacher" } });
  });
  it("enables an unmentioned phase without assigning invented minutes or generating materials", async () => {
    const response = await patch("showcase", true);
    expect(response.status).toBe(200);
    const saved = (await response.json()).course as Course;
    expect(saved.content.stagePlan?.stages.find((stage) => stage.key === "showcase")).toMatchObject({ enabled: true, durationMin: null });
    expect(saved.stages.map((stage) => stage.key)).toEqual(["launch", "ai-learning", "make", "showcase"]);
    expect(saved.resources).toHaveLength(1);
  });
  it("retains legacy phases present in either the saved plan or classroom when adding switches", async () => {
    course.content.stagePlan!.stageMode = "explicit";
    course.content.stagePlan!.stages = course.content.stagePlan!.stages.filter((stage) => ["ai-learning", "make"].includes(stage.key));
    course.stages = course.stages.filter((stage) => ["launch", "ai-learning"].includes(stage.key));
    expect((await patch("showcase", true)).status).toBe(200);
    expect(course.content.stagePlan?.stageMode).toBe("configurable");
    expect(course.stages.map((stage) => stage.key)).toEqual(["launch", "ai-learning", "make", "showcase"]);
  });
  it("rejects closing knowledge teaching, unknown phases and stale versions", async () => {
    expect((await patch("ai-learning", false)).status).toBe(422);
    expect((await patch("teacher-review", true)).status).toBe(400);
    expect((await patch("make", false, 9)).status).toBe(409);
    expect(course.content.stagePlan?.stages.find((stage) => stage.key === "make")?.enabled).toBe(true);
  });
  it("requires ownership and waits for active generation to finish", async () => {
    mocks.authorize.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    expect((await patch("make", false)).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.content.mockResolvedValue({ status: "running" });
    expect((await patch("make", false)).status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("binds an owned PDF to a closed phase, retains its off state and deduplicates a replay", async () => {
    const uploadId = "8a030000-1111-4111-8111-111111111111";
    mocks.file.mockResolvedValue({ id: uploadId, originalName: "汇报说明.pdf", mimeType: "application/pdf", size: BigInt(2048) });
    const attach = (version: number) => PATCH(new Request("http://localhost/api/courses/course/stage-settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "attach-resource", uploadId, stageKey: "showcase", expectedVersion: version }),
    }), { params: Promise.resolve({ courseId: "course" }) });
    expect((await attach(10)).status).toBe(200);
    expect(course.content.stagePlan?.stages.find((stage) => stage.key === "showcase")?.enabled).toBe(false);
    expect(course.resources?.find((resource) => resource.id === uploadId)).toMatchObject({ stageKey: "showcase", type: "PDF", url: `/api/uploads/${uploadId}`, previewUrl: `/api/uploads/${uploadId}` });
    expect(course.aiLearningClassroomId).toBe("lecture");
    expect((await attach(11)).status).toBe(200);
    expect(course.resources?.filter((resource) => resource.id === uploadId)).toHaveLength(1);
    expect(mocks.file).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ uploadedById: "teacher", offeringId: null, deletedAt: null }) }));
  });
  it("rejects missing files and PPTX without a validated PDF preview", async () => {
    const request = () => new Request("http://localhost/api/courses/course/stage-settings", { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "attach-resource", uploadId: "8a030000-1111-4111-8111-111111111111", stageKey: "launch", expectedVersion: 10 }) });
    mocks.file.mockResolvedValueOnce(null);
    expect((await PATCH(request(), { params: Promise.resolve({ courseId: "course" }) })).status).toBe(422);
    mocks.file.mockResolvedValueOnce({ id: "8a030000-1111-4111-8111-111111111111", originalName: "课件.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", size: BigInt(1000) }).mockResolvedValueOnce(null);
    expect((await PATCH(request(), { params: Promise.resolve({ courseId: "course" }) })).status).toBe(422);
    expect(mocks.save).not.toHaveBeenCalled();
  });

});
