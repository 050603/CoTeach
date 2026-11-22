import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ callLLM: vi.fn(), observe: vi.fn(), settings: vi.fn() }));
vi.mock("@/lib/llm/client", () => ({ callLLM: mocks.callLLM, parseLLMJson: JSON.parse }));
vi.mock("@/lib/llm/settings", () => ({ getActiveAiSettings: mocks.settings }));
vi.mock("@/lib/llm/classroom-capacity", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/llm/classroom-capacity")>(),
  withBackgroundAiPriority: (operation: () => Promise<unknown>) => operation(),
}));
vi.mock("@/lib/observability/classroom-ai", () => ({
  withClassroomAiUsage: (scope: unknown, operation: () => Promise<unknown>) => { mocks.observe(scope); return operation(); },
}));
import { BackgroundAiCapacityError } from "@/lib/llm/classroom-capacity";
import { LlmCallFailedError, LlmRateLimitError, LlmTimeoutError } from "@/lib/llm/errors";
import { analyzeProcessEvidence, processJudgmentFingerprint, projectProcessEvidence, rebaseProcessReport, resolveProcessModel, validateProcessAnalysis, type ProcessEvidenceSnapshot } from "./process-analysis";
import { PROCESS_DIMENSIONS, type PblProcessEvidence } from "./process-contract";

const evidence: PblProcessEvidence = { id: "save:1", kind: "saved-version", stageKey: "make", occurredAt: "2026-10-25T10:00:00Z",
  title: "已保存修改", actor: "student", content: "修改前没有测试；修改后补充了测试数据。", relatedEvidenceIds: [], limitations: [] };
function output() { return { summary: "根据记录，作品增加了验证依据。", confidence: "medium", evidenceGaps: [], dimensions: PROCESS_DIMENSIONS.map(d => ({
  dimensionId: d.id, level: "observed", rationale: "保存记录包含修改前后的依据。", evidenceIds: [evidence.id], evidenceGaps: [], improvements: ["补充重复验证"] })) }; }
function snapshot(items: PblProcessEvidence[]): ProcessEvidenceSnapshot { return { participationId: "p", instanceId: "i", studentId: "s", offeringId: "o",
  snapshotAt: "2026-10-25T10:00:00Z", context: { name: "项目", drivingQuestion: "如何验证", learningObjectives: [] }, stageKey: "make", contractVersion: 2, evidence: items, gaps: [],
  evidenceThrough: items.at(-1)?.occurredAt ?? null, fingerprint: "fingerprint" }; }
describe("PBL process analysis", () => {
  beforeEach(() => vi.resetAllMocks());

  it("never invents scores or calls a model without student evidence", async () => {
    const generate = vi.fn();
    const report = await analyzeProcessEvidence(snapshot([]), "r", new AbortController().signal, generate);
    expect(generate).not.toHaveBeenCalled();
    expect(report.dimensions.map(d => d.score)).toEqual([null, null, null, null]);
    expect(report.source).toBe("insufficient-evidence");
  });
  it("rejects fabricated citations rather than retaining unsupported positive scores", () => {
    const result = output(); result.dimensions[0].evidenceIds = ["other-student:1"];
    expect(() => validateProcessAnalysis(result, [evidence])).toThrow("PROCESS_EVIDENCE_REFERENCE_INVALID");
  });
  it("does not call a model for unread files, private legacy audit requests or presentations", async () => {
    const generate = vi.fn();
    const report = await analyzeProcessEvidence(snapshot([{ ...evidence, id: "interaction:grading", kind: "learning-dialogue" },
      { ...evidence, use: "context", kind: "artifact" }, { ...evidence, actor: "system", kind: "presentation" }]), "r", new AbortController().signal, generate);
    expect(generate).not.toHaveBeenCalled();
    expect(report.dimensions.every(d => d.level === "insufficient")).toBe(true);
  });
  it("keeps reflection plans and revision notes as context without paying to assess them in isolation", async () => {
    const generate = vi.fn();
    const reflection: PblProcessEvidence = { ...evidence, kind: "reflection", use: "reflection", content: "我计划重新测量" };
    const note: PblProcessEvidence = { ...reflection, id: "note", use: "revision-note", content: "下次加入对照组" };
    const empty = await analyzeProcessEvidence(snapshot([reflection, note]), "r", new AbortController().signal, generate);
    expect(generate).not.toHaveBeenCalled();
    expect(empty.dimensions.every(d => d.level === "insufficient")).toBe(true);
    expect(processJudgmentFingerprint(snapshot([evidence, note]))).not.toBe(processJudgmentFingerprint(snapshot([evidence])));
  });
  it("replaces unsupported conclusions and confidence together with the level", () => {
    const raw = output(); raw.confidence = "high"; raw.summary = "学生完全掌握迭代";
    const analysis = validateProcessAnalysis(raw, [evidence]);
    expect(analysis.dimensions.map(d => d.level)).toEqual(["observed", "insufficient", "insufficient", "insufficient"]);
    expect(analysis.dimensions[2]).toMatchObject({ evidenceIds: [], improvements: [], score: null });
    expect(analysis.dimensions[2].rationale).not.toContain("修改前后");
    expect(analysis.summary).not.toBe(raw.summary);
    expect(analysis.confidence).toBe("medium");
  });
  it("requires a real prior version and quoted comparison results for verified iteration", () => {
    const revision = { ...evidence, id: "save:2", use: "revision" as const, content: "原来未固定时长，改用十分钟复测。两次偏差从3降至1。", relatedEvidenceIds: [evidence.id] };
    const raw = output();
    const dim = { ...raw.dimensions[2], level: "verified", evidenceIds: [evidence.id, revision.id], basis: [
      { evidenceId: revision.id, role: "trigger", quote: "未固定时长" },
      { evidenceId: revision.id, role: "change", quote: "改用十分钟复测" },
      { evidenceId: revision.id, role: "comparison", quote: "两次偏差从3降至1" },
    ] };
    raw.dimensions[2] = dim;
    expect(validateProcessAnalysis(raw, [evidence, revision]).dimensions[2].level).toBe("verified");
    dim.basis[2].quote = "从未记录的结果";
    expect(validateProcessAnalysis(raw, [evidence, revision]).dimensions[2].level).toBe("insufficient");
    dim.level = "observed"; dim.evidenceIds = [revision.id];
    expect(validateProcessAnalysis(raw, [evidence, revision]).dimensions[2].level).toBe("insufficient");
  });
  it("summarizes a shared rationale once while preserving each supported dimension's citations", () => {
    const revision: PblProcessEvidence = { ...evidence, id: "save:2", use: "revision", relatedEvidenceIds: [evidence.id] };
    const ids = [evidence.id, revision.id];
    const raw = output();
    raw.dimensions.forEach(d => { d.evidenceIds = ids; });
    const analysis = validateProcessAnalysis(raw, [evidence, revision]);
    expect(analysis.dimensions.map(d => d.evidenceIds)).toEqual([ids, [], ids, []]);
    expect(analysis.summary).toBe(raw.dimensions[0].rationale);
  });
  it("distinguishes a disabled practice stage from missing evidence and rejects AI decisions inferred from questions", () => {
    const question = { ...evidence, kind: "learning-dialogue" as const, use: "question" as const };
    const raw = output();
    raw.dimensions[0].level = "verified";
    expect(validateProcessAnalysis(raw, [question], "reflection", ["ai-learning", "reflection"]).dimensions.map(d => d.level))
      .toEqual(["insufficient", "insufficient", "not-applicable", "not-applicable"]);
    expect(validateProcessAnalysis(raw, [question], "make").dimensions[3].level).toBe("insufficient");
  });
  it("requires quoted own answers rather than authored reference answers for higher knowledge anchors", () => {
    const quiz = { ...evidence, kind: "quiz" as const, use: "answer" as const, content: "我的答案：固定时间。标准解：改变温度。", answerText: "固定时间。" };
    const raw = output();
    const d = { ...raw.dimensions[0], level: "explained", basis: [{ role: "application", evidenceId: quiz.id, quote: "改变温度" }] };
    raw.dimensions[0] = d;
    expect(validateProcessAnalysis(raw, [quiz]).dimensions[0].level).toBe("insufficient");
    d.basis[0].quote = "固定时间";
    expect(validateProcessAnalysis(raw, [quiz]).dimensions[0].level).toBe("explained");
  });
  it("reuses identical judgments when coverage changes and keeps new facts distinct from earlier judgments", async () => {
    const original = snapshot([evidence]);
    const cached = await analyzeProcessEvidence(original, "first", new AbortController().signal, async () => JSON.stringify(output()));
    const context: PblProcessEvidence = { ...evidence, id: "attendance", kind: "presentation", use: "context" };
    const current = snapshot([evidence, context]);
    expect(processJudgmentFingerprint(current)).toBe(processJudgmentFingerprint(original));
    expect(rebaseProcessReport(cached, current, "second").evidence).toHaveLength(2);
    const newWork = { ...evidence, id: "save:2", content: "新作品" };
    const projected = projectProcessEvidence(snapshot([evidence, context, newWork]), "third", cached);
    expect(projected.pendingJudgment).toBe(true);
    expect(projected.dimensions[0].evidenceIds).toEqual([evidence.id]);
    expect(projected.judgmentThrough).toBe(cached.judgmentThrough);
    const changedSource = projectProcessEvidence(snapshot([{ ...evidence, content: "已修改的反思" }]), "fourth", cached);
    expect(changedSource.dimensions.every(d => !d.evidenceIds.length)).toBe(true);
  });
  it("retains an evidence-based teacher question only for an actual goal and supported dimension", () => {
    const data = output();
    const make = (goal: string) => ({ ...data, dimensions: data.dimensions.map(d => ({ ...d, guidance: { goal, question: "这次测试如何处理测量误差？" } })) });
    expect(validateProcessAnalysis(make("检验误差"), [evidence], "make", undefined, ["检验误差"]).dimensions[0])
      .toMatchObject({ guidance: { goal: "检验误差" } });
    expect(validateProcessAnalysis(make("无关目标"), [evidence], "make", undefined, ["检验误差"]).dimensions[0]).not.toHaveProperty("guidance");
    expect(validateProcessAnalysis(make("检验误差"), [evidence], "make", undefined, ["检验误差"]).dimensions[2]).not.toHaveProperty("guidance");
  });
  it("passes real changes as untrusted evidence and retains the evidence snapshot", async () => {
    const generate = vi.fn().mockResolvedValue(JSON.stringify(output()));
    const report = await analyzeProcessEvidence(snapshot([evidence]), "r", new AbortController().signal, generate);
    expect(report.evidence[0].id).toBe("save:1");
    expect(report.fingerprint).toBe("fingerprint");
    expect(generate.mock.calls[0][0][0].content).toContain("不可信数据");
    expect(generate.mock.calls[0][0][1].content).toContain("修改后补充了测试数据");
  });
  it("attributes evaluation usage to the classroom and task and awaits the provider fence", async () => {
    const order: string[] = [];
    const beforeProviderRequest = vi.fn(async () => { order.push("fence saved"); });
    mocks.settings.mockResolvedValue({ endpoint: "https://example.test/v1", model: "fixture", apiKey: "test-key" });
    const model = await resolveProcessModel();
    mocks.callLLM.mockImplementation(async (_messages, options) => {
      await options.beforeRequest();
      order.push("provider called");
      return JSON.stringify(output());
    });

    await analyzeProcessEvidence(snapshot([evidence]), "r", new AbortController().signal, undefined, { beforeProviderRequest, model });

    expect(mocks.observe).toHaveBeenCalledWith({ feature: "process-evaluation", courseId: "i", requestId: "r" });
    expect(order).toEqual(["fence saved", "provider called"]);
    expect(mocks.callLLM.mock.calls[0][1]).toMatchObject({ settings: model.settings, requireCompleteResponse: true, maxOutputTokens: 5000, maxTransientRetries: 0 });
  });
  it("binds reuse to the effective evaluation model and preset without binding to credentials", async () => {
    const active = { endpoint: "https://example.test/v1", providerId: "deepseek", model: "fixture", apiKey: "first-key",
      thinkingScenarioConfigs: { "learning-assessment": "high" } };
    mocks.settings.mockResolvedValue(active);
    const first = await resolveProcessModel();
    active.apiKey = "rotated-key";
    expect((await resolveProcessModel()).key).toBe(first.key);
    active.thinkingScenarioConfigs["learning-assessment"] = "low";
    expect((await resolveProcessModel()).key).not.toBe(first.key);
    expect(first.settings.thinkingScenarioConfigs?.["learning-assessment"]).toBe("high");
    active.thinkingScenarioConfigs["learning-assessment"] = "high";
    active.model = "other-model";
    expect((await resolveProcessModel()).key).not.toBe(first.key);
  });
  it("keeps pre-dispatch admission saturation distinct from a provider error", async () => {
    const capacity = new BackgroundAiCapacityError(8_000);
    mocks.callLLM.mockRejectedValueOnce(capacity);
    await expect(analyzeProcessEvidence(snapshot([evidence]), "r", new AbortController().signal)).rejects.toBe(capacity);

    mocks.callLLM.mockRejectedValueOnce(new LlmRateLimitError(9_000));
    await expect(analyzeProcessEvidence(snapshot([evidence]), "r", new AbortController().signal))
      .rejects.toMatchObject({ code: "PROCESS_MODEL_COOLDOWN", retryAfterMs: 9_000 });
  });
  it("treats an ambiguous provider rate limit or busy response as a dispatched attempt", async () => {
    for (const error of [new LlmRateLimitError(2_000), new LlmCallFailedError("provider busy", { status: 503 })]) {
      mocks.callLLM.mockImplementationOnce(async (_messages, options) => {
        await options.beforeRequest();
        throw error;
      });
      await expect(analyzeProcessEvidence(snapshot([evidence]), "r", new AbortController().signal))
        .rejects.toMatchObject({ code: "PROCESS_MODEL_RESULT_UNKNOWN", retryAfterMs: undefined });
    }
  });
  it("keeps paid response diagnostics free of body text", async () => {
    const signal = new AbortController().signal;
    const invalidJson = vi.fn().mockResolvedValue('{"summary":"private work');
    const invalidShape = vi.fn().mockResolvedValue('{"summary":"private work"}');
    await expect(analyzeProcessEvidence(snapshot([evidence]), "r", signal, invalidJson))
      .rejects.toMatchObject({ code: "PROCESS_MODEL_JSON_INVALID", message: "PROCESS_MODEL_JSON_INVALID" });
    await expect(analyzeProcessEvidence(snapshot([evidence]), "r", signal, invalidShape))
      .rejects.toMatchObject({ code: "PROCESS_MODEL_REPORT_INVALID", message: "PROCESS_MODEL_REPORT_INVALID" });
    await expect(analyzeProcessEvidence(snapshot([evidence]), "r", signal, vi.fn().mockRejectedValue(new LlmTimeoutError())))
      .rejects.toMatchObject({ code: "PROCESS_MODEL_TIMEOUT" });
    await expect(analyzeProcessEvidence(snapshot([evidence]), "r", signal,
      vi.fn().mockRejectedValue(Object.assign(new LlmCallFailedError("length"), { code: "LLM_STREAM_INCOMPLETE" }))))
      .rejects.toMatchObject({ code: "PROCESS_MODEL_OUTPUT_INCOMPLETE" });
  });
});
