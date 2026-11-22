// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course, CourseContent, StudentAiProgress } from "@/lib/session/types";
import type { Scene } from "@openmaic/lib/types/stage";
import type { CourseEvidenceItem, CourseEvidenceSource } from "@/lib/textbook/course-evidence-types";

const mocks = vi.hoisted(() => ({ instance: vi.fn(), design: vi.fn(), stat: vi.fn(), read: vi.fn() }));
vi.mock("node:fs", () => ({ promises: { stat: mocks.stat } }));
vi.mock("@/lib/db/client", () => ({ prisma: { classroomInstance: { findFirst: mocks.instance } } }));
vi.mock("@/lib/db/classroom-design-cache", () => ({ readClassroomDesign: mocks.design }));
vi.mock("@openmaic/lib/server/classroom-storage", () => ({ CLASSROOMS_DIR: "/classrooms", readClassroom: mocks.read,
  isValidClassroomId: (value: string) => /^[a-zA-Z0-9_-]+$/.test(value) }));
import { adoptedProjectSources, boundedProjectSources, createProjectLectureCache, resolveProjectCourseContext, wantsCompleteProjectRubric } from "./project-course-context";

const source = (overrides: Partial<CourseEvidenceSource> = {}): CourseEvidenceSource => ({
  textbookId: "book", textbookTitle: "软件测试基础", revisionId: "revision", revisionVersion: 1,
  sectionId: "selected", sectionPath: ["第三章", "边界值分析"], sourceBlockId: "original", ...overrides,
});
const evidence = (overrides: Partial<CourseEvidenceItem> = {}): CourseEvidenceItem => ({
  id: "evidence", kind: "concept", title: "边界值分析", content: "模型整理内容不能冒充原文", source: source(),
  completeSourceBlocks: [{ sourceBlockId: "original", content: "边界值分析应覆盖有效边界和无效边界。", source: source() }], ...overrides,
});
function contentFixture(): Partial<CourseContent> {
  return { knowledgePoints: [{ id: "kp", name: "边界值分析", description: "边界值分析方法", evidenceItemIds: ["evidence"] }],
    textbookSelections: [{ revisionId: "revision", primary: true, sectionIds: ["selected"] }],
    courseEvidence: { schemaVersion: 2, version: 1, fingerprint: "evidence-version", createdAt: "2026-10-31T00:00:00Z",
      retrievalMode: "hybrid", selections: [], mappings: [], warnings: [], items: [evidence()] },
    evaluationPlan: { dimensions: [{ id: "default-course", name: "边界覆盖", weight: 100, description: "说明边界值分析的测试依据。" }], overallRubric: "" },
  };
}
function page(overrides: Record<string, unknown> = {}): Scene {
  return { id: "page", outlineId: "outline", title: "边界值分析", type: "slide", stageKey: "ai-learning",
    audience: "student", generationPurpose: "knowledge-teaching", knowledgePointIds: ["kp"], teachingUnitIds: ["unit"],
    content: { type: "slide", canvas: { elements: [{ type: "text", content: "<p>有效边界</p><p>无效边界</p>" }] } },
    actions: [{ id: "speech", type: "speech", text: "边界值分析要考虑合法范围的两侧。" }], ...overrides,
  } as unknown as Scene;
}
let content: Partial<CourseContent>;
let runtime: Record<string, unknown>;
let mainPages: Scene[];
let fileIdentity = 0;
const input = (studentId = "student", completed = false) => ({
  course: { id: "course", aiLearningProgress: { [studentId]: { classroomId: "main", studentId,
    completionModelVersion: 2, completedScenes: completed ? ["page"] : [], completedOutlineIds: completed ? ["outline"] : [],
  } } } as unknown as Course, studentId, query: "边界值分析为什么要检查无效边界？", includeEvidence: true,
});
beforeEach(() => {
  vi.resetAllMocks(); fileIdentity += 1;
  content = contentFixture(); runtime = {}; mainPages = [page()];
  mocks.stat.mockImplementation(async () => ({ dev: BigInt(1), ino: BigInt(2), size: BigInt(100), mtimeNs: BigInt(fileIdentity), ctimeNs: BigInt(fileIdentity) }));
  mocks.instance.mockImplementation(async () => ({ runtimeConfig: runtime, templateVersion: { id: "published-version", status: "PUBLISHED" } }));
  mocks.design.mockImplementation(async () => ({ name: "已发布课程", stages: [], aiLearningClassroomId: "main", content }));
  mocks.read.mockImplementation(async (id: string) => ({ id, revision: 1, scenes: id === "main" ? mainPages : [page({ id: "branch-page", title: "边界值分析补充案例" })] }));
});
afterEach(() => { vi.useRealTimers(); });

describe("published classroom context", () => {
  it("reads the complete effective rubric without opening lecture files or adding textbook passages", async () => {
    const result = await resolveProjectCourseContext({ ...input(), query: "逐项列出评分标准与权重", completeRubric: true,
      evidenceKinds: { textbook: false, lecture: false, rubric: true } });
    expect(mocks.stat).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(result.sources).toEqual([expect.objectContaining({ type: "rubric", excerpt: expect.stringContaining("100%") })]);
  });

  it("returns the requested published lecture without unrelated rubric or textbook context", async () => {
    const result = await resolveProjectCourseContext({ ...input(), evidenceKinds: { textbook: false, lecture: true, rubric: false } });
    expect(result.sources).toEqual([expect.objectContaining({ type: "lecture", excerpt: expect.stringContaining("合法范围的两侧") })]);
  });

  it("uses actual PPT and narration alongside adopted originals, without claiming mastery", async () => {
    const result = await resolveProjectCourseContext(input());
    const lecture = result.sources.find(item => item.type === "lecture")!;
    expect(lecture.excerpt).toContain("有效边界");
    expect(lecture.excerpt).toContain("合法范围的两侧");
    expect(lecture.templateVersionId).toBe("published-version");
    expect(result.sources.find(item => item.type === "textbook")?.excerpt).toContain("应覆盖有效边界和无效边界");
    expect(result.lectureNotes).toContain("不能声称学生已经学过");
    expect(result.sources.some(item => item.excerpt.includes("模型整理内容"))).toBe(false);
    expect(mocks.instance.mock.calls[0][0].where).toEqual({ id: "course", participations: { some: { enrollment: { userId: "student" } } } });
  });

  it.each(["DRAFT", "missing"])("does not consult unpublished or inaccessible content: %s", async state => {
    mocks.instance.mockResolvedValue(state === "missing" ? null : { runtimeConfig: {}, templateVersion: { id: "draft", status: state } });
    expect(await resolveProjectCourseContext(input())).toEqual({ content: {}, sources: [], lectureNotes: "" });
    expect(mocks.design).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("excludes teacher-only pages and quiz answer content", async () => {
    mainPages.push(page({ id: "teacher", audience: "teacher", actions: [{ type: "speech", text: "教师私有提示" }] }),
      page({ id: "quiz", type: "quiz", content: { type: "quiz", questions: [{ answer: "小测标准答案" }] } }));
    const result = await resolveProjectCourseContext(input());
    expect(JSON.stringify(result.sources)).not.toContain("教师私有提示");
    expect(JSON.stringify(result.sources)).not.toContain("小测标准答案");
  });

  it("does not use a resource revision beyond the publication's confirmed revision", async () => {
    content.teachingRevisionState = { schemaVersion: 1, baseClassroomRevision: 1, classroomRevision: 2,
      changeType: "narration", affectedSceneIds: [], invalidated: [], updatedAt: "2026-10-31T00:00:00Z" };
    const result = await resolveProjectCourseContext(input());
    expect(result.sources.some(item => item.type === "lecture")).toBe(false);
    expect(result.sources.some(item => item.type === "textbook")).toBe(true);
  });

  it("keeps adopted originals available while a classroom resource read is stalled", async () => {
    vi.useFakeTimers();
    mocks.read.mockImplementation(() => new Promise(() => {}));
    const pending = resolveProjectCourseContext(input());
    await vi.advanceTimersByTimeAsync(250);
    const result = await pending;
    expect(result.sources.some(item => item.type === "textbook")).toBe(true);
    expect(result.sources.some(item => item.type === "lecture")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("includes only the student's confirmed ready adaptive path", async () => {
    content.adaptiveLearningPlan = { enabled: true, status: "teacher-confirmed", branches: [
      { id: "assigned", title: "边界值分析", enabled: true, status: "teacher-confirmed", preparedResource: { status: "ready", classroomId: "assigned-classroom" } },
      { id: "other", enabled: true, status: "teacher-confirmed", preparedResource: { status: "ready", classroomId: "other-classroom" } },
      { id: "draft", enabled: true, status: "draft", preparedResource: { status: "ready", classroomId: "draft-classroom" } },
    ] } as CourseContent["adaptiveLearningPlan"];
    const value = input();
    value.course.aiLearningProgress!.student.adaptiveLearning = { enabled: true, branchRuns: [
      { branchOutlineId: "assigned", classroomId: "assigned-classroom", status: "completed" },
      { branchOutlineId: "draft", classroomId: "draft-classroom", status: "ready" },
    ] } as StudentAiProgress["adaptiveLearning"];
    await resolveProjectCourseContext(value);
    expect(mocks.read.mock.calls.map(call => call[0])).toContain("assigned-classroom");
    expect(mocks.read.mock.calls.map(call => call[0])).not.toContain("other-classroom");
    expect(mocks.read.mock.calls.map(call => call[0])).not.toContain("draft-classroom");
  });

  it("reuses resource parsing while keeping each student's progress private", async () => {
    const first = await resolveProjectCourseContext(input("student", true));
    const second = await resolveProjectCourseContext(input("peer", false));
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(first.lectureNotes).toContain("有本人的页面完成记录");
    expect(second.lectureNotes).toContain("不能声称学生已经学过");
    expect(mocks.instance).toHaveBeenCalledTimes(2);
  });

  it("uses the live rubric override before the published template rubric", async () => {
    runtime = { evaluationContractVersion: 2, pblEvaluationConfig: { version: 7, peerMode: "off", reviewsPerStudent: 2, anonymous: true,
      rubric: [{ id: "runtime", name: "边界证据", weight: 100, description: "本场要求逐个说明边界值分析依据。" }] } };
    const result = await resolveProjectCourseContext({ ...input(), query: "这次的评价标准是什么？" });
    expect(result.sources.find(item => item.type === "rubric")).toMatchObject({
      id: "rubric:published-version:7:complete", title: "本场课程完整评价标准",
      excerpt: "边界证据 · 权重 100%\n本场要求逐个说明边界值分析依据。",
    });
    expect(result.sources.some(item => item.id.includes("default-course"))).toBe(false);
  });

  it("uses the published rubric fallback and does not replace it with authoring data from the caller", async () => {
    runtime = { evaluationContractVersion: 2 };
    const value = input(); value.course.content = { evaluationPlan: { dimensions: [{ id: "private", name: "未发布评价", weight: 100 }], overallRubric: "" } } as CourseContent;
    const result = await resolveProjectCourseContext({ ...value, query: "本课的评价标准" });
    expect(result.sources.find(item => item.type === "rubric")?.title).toBe("边界覆盖");
    expect(JSON.stringify(result.sources)).not.toContain("未发布评价");
  });

  it("keeps legacy text-only requirements without replacing them with the v2 rubric", async () => {
    delete content.evaluationPlan;
    content.stagePlan = { evaluationCriteria: "作品须比较两种边界值分析方法，并解释选择依据。" } as CourseContent["stagePlan"];
    runtime = { pblEvaluationConfig: { version: 7, peerMode: "off", reviewsPerStudent: 2, anonymous: true,
      rubric: [{ id: "unused-v2", name: "不适用的新合同", weight: 100, description: "旧课堂不能采用这份要求。" }] } };
    const result = await resolveProjectCourseContext({ ...input(), query: "这次的评价标准是什么？" });
    expect(result.sources.filter(item => item.type === "rubric")).toEqual([expect.objectContaining({
      id: "rubric:published-version:legacy-0:complete", excerpt: `课程评价要求\n${content.stagePlan!.evaluationCriteria}`,
    })]);
  });

  it("does not invent rubric dimensions for a legacy classroom without published requirements", async () => {
    delete content.evaluationPlan;
    const result = await resolveProjectCourseContext({ ...input(), query: "这次的评价标准是什么？" });
    expect(result.sources.some(item => item.type === "rubric")).toBe(false);
  });

  it("retains actual legacy evaluation-plan requirements", async () => {
    const result = await resolveProjectCourseContext({ ...input(), query: "这次的评价标准是什么？" });
    expect(result.sources.filter(item => item.type === "rubric")).toEqual([expect.objectContaining({
      id: "rubric:published-version:legacy-0:complete", title: "本场课程完整评价标准",
      excerpt: "边界覆盖 · 权重 100%\n说明边界值分析的测试依据。",
    })]);
  });

  it("retains every effective dimension, weight and late condition for a complete standards review", async () => {
    const dimensions = [
      { id: "knowledge", name: "知识解释", weight: 10, description: `${"知识应用说明。".repeat(100)}必须说明概念的适用条件。` },
      { id: "reasoning", name: "方案推理", weight: 20, description: `${"推理过程说明。".repeat(100)}须保留被排除解释的实际证据。` },
      { id: "testing", name: "验证设计", weight: 30, description: `${"验证过程说明。".repeat(100)}比较时必须保持测试时长和测量方法相同。` },
      { id: "evidence", name: "真实证据", weight: 40, description: `${"原始证据说明。".repeat(100)}不得把计划采集的记录当作已经完成的实测数据。` },
    ];
    runtime = { evaluationContractVersion: 2, pblEvaluationConfig: { version: 8, peerMode: "off", reviewsPerStudent: 2,
      anonymous: true, rubric: dimensions } };
    const value = input();
    value.course.content = { evaluationPlan: { dimensions: [{ id: "private", name: "尚未发布", weight: 100, description: "不能读取教师草稿" }], overallRubric: "" } } as CourseContent;
    const result = await resolveProjectCourseContext({ ...value, query: "请按全部评价标准逐项检查我的作品。" });
    const rubric = result.sources.find(source => source.type === "rubric")!;
    expect(result.sources.filter(source => source.type === "rubric")).toHaveLength(1);
    expect(rubric.id).toBe("rubric:published-version:8:complete");
    for (const dimension of dimensions) {
      expect(rubric.excerpt).toContain(`${dimension.name} · 权重 ${dimension.weight}%\n${dimension.description}`);
    }
    expect(rubric.excerpt.length).toBeGreaterThan(2_000);
    expect(JSON.stringify(result.sources)).not.toMatch(/尚未发布|不能读取教师草稿|说明边界值分析的测试依据/);
    expect(boundedProjectSources([...result.sources, { id: "extra", type: "textbook", title: "补充原文", excerpt: "长原文。".repeat(1000) }],
      { completeRubric: true }).find(source => source.id === rubric.id)).toEqual(rubric);
  });

  it("includes the highest-weight dimension even when it is last and unrelated to the query words", async () => {
    runtime = { evaluationContractVersion: 2, pblEvaluationConfig: { version: 9, peerMode: "off", reviewsPerStudent: 2,
      anonymous: true, rubric: [
        { id: "first", name: "知识应用", weight: 15, description: "准确解释概念。" },
        { id: "second", name: "过程记录", weight: 20, description: "保留过程证据。" },
        { id: "third", name: "表达交流", weight: 25, description: "清楚陈述依据。" },
        { id: "last", name: "设计验证", weight: 40, description: "用真实数据验证方案。" },
      ] } };
    const result = await resolveProjectCourseContext({ ...input(), query: "哪个评价维度的权重最高？" });
    const rubric = result.sources.find(source => source.type === "rubric")!;
    expect(rubric.excerpt).toContain("知识应用 · 权重 15%");
    expect(rubric.excerpt).toContain("设计验证 · 权重 40%");
    expect(rubric.excerpt).not.toMatch(/预计得分|预测成绩/);
  });

  it("keeps legacy conditions and overall requirements together without inventing an unconfigured weight", async () => {
    content.stagePlan = { evaluationCriteria: `${"已发布的任务条件。".repeat(300)}最后一项必须有真实原始记录。` } as CourseContent["stagePlan"];
    content.evaluationPlan = { dimensions: [{ id: "quality", name: "证据质量", weight: 100, description: "保留材料与解释的对应关系。" }],
      overallRubric: "所有结论必须标注对应材料来源。" };
    const result = await resolveProjectCourseContext({ ...input(), query: "对照完整量规和全部要求检查作品。" });
    const rubric = result.sources.find(source => source.type === "rubric")!;
    expect(rubric.excerpt).toContain(content.stagePlan!.evaluationCriteria);
    expect(rubric.excerpt).toContain("证据质量 · 权重 100%");
    expect(rubric.excerpt).toContain("所有结论必须标注对应材料来源。");
    expect(rubric.excerpt).not.toContain("课程评价要求 · 权重");
  });

  it("keeps ordinary local feedback within the shared evidence budget and exposes the actual selected weight", async () => {
    content.evaluationPlan = { dimensions: Array.from({ length: 10 }, (_, index) => ({
      id: `d-${index}`, name: index === 7 ? "边界值分析" : `其他标准${index}`,
      weight: 10, description: "明确对应原始材料中的实际条件。".repeat(150),
    })), overallRubric: "" };
    const result = await resolveProjectCourseContext({ ...input(), query: "边界值分析这个维度怎么理解？" });
    expect(result.sources.filter(source => source.type === "rubric").length).toBeLessThanOrEqual(2);
    expect(result.sources.some(source => source.id.endsWith(":complete"))).toBe(false);
    expect(result.sources.find(source => source.type === "rubric" && source.title === "边界值分析")?.locator).toContain("权重 10%");
    expect(JSON.stringify(result.sources).length).toBeLessThan(2_500);
  });
});

describe("resource cache and original evidence", () => {
  it.each([
    ["按全部标准检查", true], ["哪个维度权重最高？", true], ["评价标准分别占比多少？", true],
    ["完整量规是什么？", true], ["只解释证据这个维度", false], ["神经网络权重是什么意思？", false],
  ])("recognizes complete rubric needs without expanding ordinary concept questions: %s", (query, expected) => {
    expect(wantsCompleteProjectRubric(query)).toBe(expected);
  });
  it("invalidates the cached extracted pages when the resource fingerprint changes", async () => {
    const read = createProjectLectureCache();
    const first = await read("main");
    expect((await read("main"))?.fingerprint).toBe(first?.fingerprint);
    expect(mocks.read).toHaveBeenCalledOnce();
    fileIdentity += 1;
    mainPages = [page({ actions: [{ type: "speech", text: "新的授课原文" }] })];
    const second = await read("main");
    expect(second?.fingerprint).not.toBe(first?.fingerprint);
    expect(second?.pages[0].text).toContain("新的授课原文");
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("never caches a resource replaced while it is being read", async () => {
    const read = createProjectLectureCache();
    mocks.read.mockImplementation(async () => { fileIdentity += 1; return { revision: 1, scenes: [page()] }; });
    expect(await read("main")).toBeNull();
  });

  it("retains original source identity and excludes blocks outside selected chapters", () => {
    content.courseEvidence!.items = [evidence({ completeSourceBlocks: [
      { sourceBlockId: "original", content: "边界值分析的合法原文", source: source() },
      { sourceBlockId: "foreign", content: "未选章节内容", source: source({ sourceBlockId: "foreign", sectionId: "other" }) },
      { sourceBlockId: "unknown", content: "未知归属的展开内容" },
    ] })];
    const result = adoptedProjectSources(content, "边界值分析", ["kp"], []);
    expect(result).toEqual([expect.objectContaining({ id: "textbook:revision:original", excerpt: "边界值分析的合法原文" })]);
  });

  it("does not turn generated concept summaries into original textbook quotations", () => {
    content.courseEvidence!.items = [evidence({ completeSourceBlocks: undefined })];
    expect(adoptedProjectSources(content, "边界值分析", ["kp"], [])).toEqual([]);
  });

  it("keeps the shared evidence payload bounded even for long source passages", () => {
    const values = Array.from({ length: 20 }, (_, index) => ({ id: `s${index}`, type: "textbook" as const,
      title: "教材原文", excerpt: "这是很长的教材原文。".repeat(1000) }));
    const result = boundedProjectSources(values);
    expect(result.length).toBeGreaterThan(0);
    expect(JSON.stringify(result).length).toBeLessThan(2500);
    expect(result.every(item => values.find(value => value.id === item.id)!.excerpt.startsWith(item.excerpt))).toBe(true);
  });
});
