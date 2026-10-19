// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";
import type { ShowcaseData } from "./types";
const mocks = vi.hoisted(() => ({ data: vi.fn(), course: vi.fn(), documents: vi.fn(), files: vi.fn(), upsert: vi.fn(), tasks: vi.fn(), events: vi.fn(), threads: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({ prisma: { aiTask: { upsert: mocks.upsert, findMany: mocks.tasks }, aiConversation: { findMany: mocks.threads } } }));
vi.mock("./persistence", () => ({ showcaseStore: { loadCourse: mocks.course, listDocuments: mocks.documents, listFiles: mocks.files } }));
vi.mock("./presentation-service", () => ({ getShowcaseData: mocks.data, ShowcasePresentationError: class extends Error { constructor(public code: string, message: string, public status: number) { super(message); } } }));
vi.mock("@/lib/ai-collaboration/audit-read", () => ({ loadCourseAiInteractionEvents: mocks.events }));
import { buildShowcaseRecommendationResult, enqueueShowcaseRecommendationForStudent, getShowcaseRecommendations, showcaseAnalysisContext, showcaseRecommendationTaskId } from "./recommendation-service";
const teacher = { role: "teacher", sub: "teacher" } as AuthClaims;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.course.mockResolvedValue({ content: { pblOutline: "课程要求", stagePlan: { schemaVersion: 2, stages: [], showcasePlan: { presenterCount: 2 } } }, uiState: {} });
  mocks.data.mockResolvedValue({ students: [{ studentId: "s", name: "学生", artifacts: [{ kind: "document", versionId: "v1", title: "作品", submittedAt: "2026-10-20T00:00:00Z" }] }], queue: [], queueConfig: { selectedStudentIds: [] } });
  mocks.tasks.mockResolvedValue([]); mocks.events.mockResolvedValue([]); mocks.threads.mockResolvedValue([]); mocks.upsert.mockResolvedValue({});
  mocks.documents.mockResolvedValue([]); mocks.files.mockResolvedValue([]);
});

it("rejects students before reading candidates, scores or evidence", async () => {
  await expect(getShowcaseRecommendations("course", { role: "student" } as AuthClaims)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(mocks.data).not.toHaveBeenCalled(); expect(mocks.course).not.toHaveBeenCalled();
});

it("GET only reads while POST fills durable version-specific jobs without modifying teacher selection", async () => {
  const first = await getShowcaseRecommendations("course", teacher);
  expect(first).toMatchObject({ targetCount: 2, targetSource: "plan", recommendedStudentIds: ["s"], pendingCount: 1 });
  expect(mocks.upsert).not.toHaveBeenCalled();
  await getShowcaseRecommendations("course", teacher, true);
  expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ createdById: "s", taskType: "SHOWCASE_RECOMMENDATION", input: expect.objectContaining({ artifactVersionId: "v1" }) }), update: {} }));
});

it("uses distinct cache entries for new artifacts and changed course requirements", () => {
  const context = showcaseAnalysisContext({ pblOutline: "原要求" } as never);
  const task = { schemaVersion: 1 as const, analysisVersion: 1, courseId: "c", studentId: "s", artifactVersionId: "v1", artifactKind: "document" as const, ...context };
  expect(showcaseRecommendationTaskId(task)).not.toBe(showcaseRecommendationTaskId({ ...task, artifactVersionId: "v2" }));
  expect(showcaseRecommendationTaskId(task)).not.toBe(showcaseRecommendationTaskId({ ...task, ...showcaseAnalysisContext({ pblOutline: "新要求" } as never) }));
});

it.each(["document", "pdf"] as const)("reuses the submitted %s analysis when opening recommendations, independent of display metadata", async (kind) => {
  const at = new Date("2026-10-20T00:00:00Z");
  const version = { id: "v1", kind, status: "submitted", submittedAt: at, createdAt: at };
  mocks.documents.mockResolvedValue(kind === "document" ? [version] : []);
  mocks.files.mockResolvedValue(kind === "pdf" ? [version] : []);
  await enqueueShowcaseRecommendationForStudent("course", "s");
  const submittedTask = mocks.upsert.mock.calls[0][0];
  mocks.tasks.mockImplementation(async ({ where }) => where.id.in.includes(submittedTask.where.id)
    ? [{ id: submittedTask.where.id, status: "COMPLETED", output: { qualityScore: 88, reasons: [] }, updatedAt: at }]
    : []);
  mocks.data.mockResolvedValue({ students: [{ studentId: "s", name: "新显示姓名", firstPresentableSubmissionAt: "2026-10-19T01:00:00Z",
    artifacts: [{ kind, versionId: "v1", title: "新作品名称", submittedAt: at.toISOString() }] }], queue: [], queueConfig: { selectedStudentIds: [] } });

  const result = await getShowcaseRecommendations("course", teacher, true);
  const recommendationTask = mocks.upsert.mock.calls[1][0];
  expect(recommendationTask.where.id).toBe(submittedTask.where.id);
  expect(recommendationTask.create.input).toEqual(submittedTask.create.input);
  expect(recommendationTask.create.input).not.toHaveProperty("studentName");
  expect(recommendationTask.create.input).not.toHaveProperty("analysisStatus");
  expect(recommendationTask.create.input).not.toHaveProperty("reasons");
  expect(recommendationTask.create.input).not.toHaveProperty("firstSubmittedAt");
  expect(recommendationTask.create.input).not.toHaveProperty("aiRequestCount");
  expect(result).toMatchObject({ pendingCount: 0, candidates: [{ studentName: "新显示姓名", analysisStatus: "complete", qualityScore: 88 }] });
});

it("counts completed and selected students once and only fills remaining slots", () => {
  const result = buildShowcaseRecommendationResult("course", { targetCount: 3, targetSource: "teacher" }, ["selected", "new", "extra"].map(studentId => ({
    studentId, studentName: studentId, artifactVersionId: studentId, artifactKind: "document", analysisStatus: "pending", reasons: [], aiRequestCount: 0,
  })), { queueConfig: { selectedStudentIds: ["completed", "selected"] }, queue: [{ studentId: "completed", status: "completed" }] } as ShowcaseData);
  expect(result.recommendedStudentIds).toHaveLength(1);
  expect(result.recommendedStudentIds).not.toContain("selected");
});

it("excludes completed reports and preserves a failed analysis as a selectable fallback", async () => {
  mocks.data.mockResolvedValueOnce({ students: [{ studentId: "s", artifacts: [{ kind: "pdf", versionId: "v" }] }], queue: [{ studentId: "s", status: "completed" }] });
  expect((await getShowcaseRecommendations("course", teacher)).candidates).toEqual([]);
  mocks.tasks.mockImplementationOnce(async ({ where }) => [{ id: where.id.in[0], status: "FAILED", output: null, updatedAt: new Date() }]);
  expect((await getShowcaseRecommendations("course", teacher)).candidates[0]).toMatchObject({ analysisStatus: "failed", reasons: [] });
});
