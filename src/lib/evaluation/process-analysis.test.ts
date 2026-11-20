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
import { analyzeProcessEvidence, resolveProcessModel, validateProcessAnalysis, type ProcessEvidenceSnapshot } from "./process-analysis";
import { PROCESS_DIMENSIONS, type PblProcessEvidence } from "./process-contract";

const evidence: PblProcessEvidence = { id: "save:1", kind: "saved-version", stageKey: "make", occurredAt: "2026-10-25T10:00:00Z",
  title: "已保存修改", actor: "student", content: "修改前没有测试；修改后补充了测试数据。", relatedEvidenceIds: [], limitations: [] };
function output() { return { summary: "根据记录，作品增加了验证依据。", confidence: "medium", evidenceGaps: [], dimensions: PROCESS_DIMENSIONS.map(d => ({
  dimensionId: d.id, score: 80, rationale: "保存记录包含修改前后的依据。", evidenceIds: [evidence.id], evidenceGaps: [], improvements: ["补充重复验证"] })) }; }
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
  it("AI output and presentation attendance alone do not establish learner competence", () => {
    const analysis = validateProcessAnalysis(output(), [{ ...evidence, actor: "ai" }]);
    expect(analysis.dimensions.every(d => d.score === null)).toBe(true);
  });
  it("does not infer iteration or AI competence from a final product or one saved draft", () => {
    const analysis = validateProcessAnalysis(output(), [evidence]);
    expect(analysis.dimensions[2].score).toBeNull();
    expect(analysis.dimensions[3].score).toBeNull();
  });
  it("preserves a supported zero and an explicitly unknown AI collaboration dimension", () => {
    const result = output(); result.dimensions[0].score = 0;
    const raw = { ...result, dimensions: result.dimensions.map((d, index) => index === 3 ? { ...d, score: null, evidenceIds: [], evidenceGaps: ["未使用AI"] } : d) };
    const analysis = validateProcessAnalysis(raw, [evidence]);
    expect(analysis.dimensions[0].score).toBe(0);
    expect(analysis.dimensions[3].score).toBeNull();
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
