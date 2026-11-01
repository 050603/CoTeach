// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course, StudentAiProgress } from "@/lib/session/types";

const mocks = vi.hoisted(() => ({ memoryFindMany: vi.fn(), retrievalFindMany: vi.fn(),
  search: vi.fn(), librarySearch: vi.fn(), courseContext: vi.fn(), createSearch: vi.fn(), dispose: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: {
  aiSupportRecord: { findMany: mocks.memoryFindMany }, textbookRetrievalItem: { findMany: mocks.retrievalFindMany },
} }));
vi.mock("@/lib/textbook/service", () => ({ searchTextbookEvidence: mocks.search,
  searchLibraryTextbookEvidence: mocks.librarySearch, createTextbookSearchContext: mocks.createSearch }));
vi.mock("./project-course-context", async importOriginal => ({
  ...await importOriginal<typeof import("./project-course-context")>(), resolveProjectCourseContext: mocks.courseContext,
}));
import { listProjectMemories, PROJECT_RETRIEVAL_TIMEOUT_MS, resolveProjectSupportContext } from "./project-support-server";

function course(bound = true): Course {
  return { id: "course-1", content: {
    textbookSelections: bound ? [{ revisionId: "revision-1", primary: true, sectionIds: ["section-1"] }] : [],
    knowledgePoints: [{ id: "kp-1", name: "边界值分析", description: "有效与无效边界" }],
  }, aiLearningProgress: {} } as unknown as Course;
}
const hit = (id: string) => ({ retrievalItemId: id, score: 0.03, lexicalRank: 1, semanticRank: 1 });
const record = (id: string) => ({ id, revisionId: "revision-1", sectionId: "section-1",
  content: "这是检索摘要，不得冒充教材原文", revision: { textbook: { title: "软件测试基础" } },
  sourceBlock: { id: `${id}-block`, revisionId: "revision-1", sectionId: "section-1", metadata: {},
    content: "边界值分析需要覆盖有效边界与无效边界。", section: { path: "第三章/边界值分析" } },
});
const input = (bound = true) => ({ course: course(bound), studentId: "student-1", participationId: "participation-1",
  message: "边界值分析方法是什么？", history: [] as Array<{ role: "user" | "assistant"; content: string }>, allowRetrieval: true });
const adopted = { id: "textbook:revision-1:adopted", type: "textbook", title: "本课教材", excerpt: "边界值分析优先核对边界。" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.memoryFindMany.mockResolvedValue([]);
  mocks.search.mockResolvedValue({ hits: [hit("item-1")] });
  mocks.courseContext.mockImplementation(async ({ course: value }) => ({ content: value.content, sources: [], lectureNotes: "" }));
  mocks.retrievalFindMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(record));
  mocks.createSearch.mockImplementation(({ query, signal }) => ({ query, signal, dispose: mocks.dispose, metrics: { embeddingCalls: 0 } }));
});
afterEach(() => { vi.useRealTimers(); });

describe("course-scoped project support", () => {
  it("hydrates immutable source blocks and never presents the retrieval summary as a quote", async () => {
    const result = await resolveProjectSupportContext(input());
    expect(result.retrievalStatus).toBe("textbook-supported");
    expect(result.sources).toEqual([expect.objectContaining({ id: "textbook:revision-1:item-1-block",
      excerpt: "边界值分析需要覆盖有效边界与无效边界。", sourceBlockId: "item-1-block" })]);
    expect(result.promptContext).not.toContain("这是检索摘要");
    expect(mocks.librarySearch).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("uses the published course's adopted originals without another embedding request", async () => {
    mocks.courseContext.mockResolvedValue({ content: course().content, sources: [adopted], lectureNotes: "" });
    const result = await resolveProjectSupportContext(input());
    expect(result.sources).toEqual([adopted]);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.createSearch).not.toHaveBeenCalled();
  });

  it("keeps the complete published rubric through supplementary retrieval when requested", async () => {
    const fullRubric = { id: "rubric:published:full", type: "rubric", title: "已公布完整评价要求",
      excerpt: `${"评价维度及真实要求。".repeat(500)}末项：真实记录；权重45%。` };
    mocks.courseContext.mockResolvedValue({ content: course().content, sources: [fullRubric], lectureNotes: "" });
    const result = await resolveProjectSupportContext({ ...input(), message: "按所有评价标准逐项自查，并说明哪个维度权重最高。" });
    expect(mocks.courseContext).toHaveBeenCalledWith(expect.objectContaining({ completeRubric: true }));
    expect(result.sources.find(source => source.id === fullRubric.id)?.excerpt).toBe(fullRubric.excerpt);
    expect(result.promptContext).toContain("末项：真实记录；权重45%");
    expect(mocks.search).toHaveBeenCalled();
  });

  it("does not let an earlier rubric question expand a new ordinary request", async () => {
    await resolveProjectSupportContext({ ...input(), message: "解释边界值分析。",
      history: [{ role: "user", content: "按全部评价标准检查作品。" }] });
    expect(mocks.courseContext).toHaveBeenCalledWith(expect.objectContaining({ completeRubric: false }));
  });

  it("loads published requirements for a standalone question about the highest weight", async () => {
    await resolveProjectSupportContext({ ...input(), message: "哪个维度权重最高？" });
    expect(mocks.courseContext).toHaveBeenCalledWith(expect.objectContaining({ completeRubric: true, includeEvidence: true }));
  });

  it.each(["empty", "failed", "unbound"])("never widens access to the library when selected evidence is %s", async state => {
    if (state === "empty") mocks.search.mockResolvedValue({ hits: [] });
    if (state === "failed") mocks.search.mockRejectedValue(new Error("unavailable"));
    const result = await resolveProjectSupportContext(input(state !== "unbound"));
    expect(result.sources).toEqual([]);
    expect(mocks.librarySearch).not.toHaveBeenCalled();
    expect(result.promptContext).toContain("正常运用模型知识");
  });

  it("does not read the browser's textbook selection when the published context is unavailable", async () => {
    mocks.courseContext.mockResolvedValue({ content: {}, sources: [], lectureNotes: "" });
    await resolveProjectSupportContext(input());
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("shares one query context across authorized textbook ranges", async () => {
    const value = course();
    value.content.textbookSelections!.push({ revisionId: "revision-2", primary: false, sectionIds: ["section-2"] });
    await resolveProjectSupportContext({ ...input(), course: value });
    expect(mocks.createSearch).toHaveBeenCalledOnce();
    expect(mocks.search).toHaveBeenCalledTimes(2);
    expect(mocks.search.mock.calls[0][0].searchContext).toBe(mocks.search.mock.calls[1][0].searchContext);
    expect(mocks.createSearch.mock.calls[0][0].timeoutMs).toBeLessThanOrEqual(PROJECT_RETRIEVAL_TIMEOUT_MS);
  });

  it.each(["wrong-revision", "wrong-section", "unreviewed", "summary-only"])("rejects %s retrieval records", async state => {
    const value = record("unsafe");
    if (state === "wrong-revision") value.sourceBlock.revisionId = "foreign";
    if (state === "wrong-section") value.sourceBlock.sectionId = "foreign";
    if (state === "unreviewed") value.sourceBlock.metadata = { reviewStatus: "needs_review" };
    mocks.retrievalFindMany.mockResolvedValue([state === "summary-only" ? { ...value, sourceBlock: null } : value]);
    mocks.search.mockResolvedValue({ hits: [hit("unsafe")] });
    expect((await resolveProjectSupportContext(input())).sources).toEqual([]);
  });

  it("uses selected and current artifact text to resolve an elliptical question", async () => {
    await resolveProjectSupportContext({ ...input(), message: "这里为什么不对？", selectedText: "边界值分析", artifactText: "合法输入：0 到 100" });
    expect(mocks.search.mock.calls[0][0].query).toContain("边界值分析");
    expect(mocks.search.mock.calls[0][0].query).toContain("合法输入：0 到 100");
    expect(mocks.courseContext.mock.calls[0][0].query).toContain("这里为什么不对");
  });

  it.each(["统一标题编号，不改正文。", "修正这段里的错别字。", "把已有记录排成表格，数值不变。", "这些怎么排成表格？"])("keeps local formatting free of retrieval: %s", async message => {
    const result = await resolveProjectSupportContext({ ...input(), message, selectedText: "边界值分析", history: [{ role: "user", content: "请查找边界值分析的最新资料。" }] });
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.courseContext.mock.calls[0][0].includeEvidence).toBe(false);
    expect(result.retrievalStatus).toBe("not-needed");
  });

  it("keeps known course originals when optional additional retrieval stalls", async () => {
    vi.useFakeTimers();
    const original = { ...adopted, excerpt: "另一个课程原文片段。" };
    mocks.courseContext.mockResolvedValue({ content: course().content, sources: [original], lectureNotes: "" });
    mocks.search.mockImplementation(() => new Promise(() => {}));
    const pending = resolveProjectSupportContext(input());
    await vi.advanceTimersByTimeAsync(PROJECT_RETRIEVAL_TIMEOUT_MS);
    expect(await pending).toMatchObject({ sources: [original], retrievalStatus: "textbook-supported" });
    expect(mocks.search.mock.calls[0][0].searchContext.signal.aborted).toBe(true);
  });

  it("starts private memory reads beside course reads, with one 1.2-second support deadline", async () => {
    vi.useFakeTimers();
    mocks.memoryFindMany.mockImplementation(() => new Promise(() => {}));
    mocks.courseContext.mockImplementation(() => new Promise(() => {}));
    const pending = resolveProjectSupportContext(input());
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.memoryFindMany).toHaveBeenCalledOnce();
    expect(mocks.courseContext).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(PROJECT_RETRIEVAL_TIMEOUT_MS);
    expect(await pending).toMatchObject({ memories: [], sources: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not hydrate a late retrieval response after the caller deadline", async () => {
    vi.useFakeTimers();
    let finish!: (value: { hits: ReturnType<typeof hit>[] }) => void;
    mocks.search.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = resolveProjectSupportContext(input());
    await vi.advanceTimersByTimeAsync(PROJECT_RETRIEVAL_TIMEOUT_MS);
    await pending;
    expect(mocks.dispose).toHaveBeenCalledOnce();
    finish({ hits: [hit("late")] });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.retrievalFindMany).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledOnce();
    expect(mocks.search).toHaveBeenCalledOnce();
    expect(mocks.courseContext).toHaveBeenCalledOnce();
  });

  it("returns the same private memory read for the caller to reuse", async () => {
    const row = { id: "memory", summary: "我们决定先验证边界", structuredPayload: { kind: "student-decision" }, createdAt: new Date(), updatedAt: new Date() };
    mocks.memoryFindMany.mockResolvedValue([row]);
    const result = await resolveProjectSupportContext(input());
    expect(result.memories).toEqual([expect.objectContaining({ id: "memory", content: row.summary })]);
    expect(mocks.memoryFindMany).toHaveBeenCalledOnce();
    expect(mocks.memoryFindMany.mock.calls[0][0].where.participationId).toBe("participation-1");
  });

  it("uses only relevant, fully server-graded quiz evidence", async () => {
    const question = { correct: false, knowledgePointIds: ["kp-1"], prompt: "边界值分析", feedback: "有效反馈" };
    const attempts = [
      { gradingSource: "legacy-unverified", gradingStatus: "graded", questions: [{ ...question, feedback: "旧浏览器结论" }] },
      { gradingSource: "server", gradingStatus: "pending", questions: [{ ...question, feedback: "未完成评分" }] },
      { gradingSource: "server", gradingStatus: "graded", questions: [question] },
    ];
    mocks.courseContext.mockResolvedValue({ content: course().content, sources: [], lectureNotes: "",
      progress: { knowledgeLectureAttempts: attempts } as unknown as StudentAiProgress });
    const result = await resolveProjectSupportContext(input());
    expect(result.promptContext).toContain("有效反馈");
    expect(result.promptContext).not.toContain("旧浏览器结论");
    expect(result.promptContext).not.toContain("未完成评分");
  });

  it("propagates cancellation without using a delayed context", async () => {
    vi.useFakeTimers();
    mocks.search.mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = resolveProjectSupportContext({ ...input(), signal: controller.signal });
    const rejected = expect(pending).rejects.toThrow("task cancelled");
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error("task cancelled"));
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not begin reads for an already cancelled task", async () => {
    const controller = new AbortController(); controller.abort(new Error("already cancelled"));
    await expect(listProjectMemories("participation-1", { signal: controller.signal })).rejects.toThrow("already cancelled");
    expect(mocks.memoryFindMany).not.toHaveBeenCalled();
  });
});
