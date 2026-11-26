// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  authorize: vi.fn(), artifacts: vi.fn(), asset: vi.fn(), template: vi.fn(), runtime: vi.fn(), model: vi.fn(),
  create: vi.fn(), find: vi.fn(), update: vi.fn(), generate: vi.fn(), read: vi.fn(), stat: vi.fn(), extract: vi.fn(),
  withOrganization: vi.fn(), organization: vi.fn(), provider: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: { fileAsset: { findFirst: mock.asset }, aiTask: {
  createMany: mock.create, findUniqueOrThrow: mock.find, updateMany: mock.update,
}, $queryRaw: mock.runtime } }));
vi.mock("./project-grade-service", () => ({ requireProjectGradeParticipant: mock.authorize, getProjectGradeArtifacts: mock.artifacts }));
vi.mock("./evaluation-template", () => ({ readEvaluationTemplate: mock.template }));
vi.mock("./process-analysis", () => ({ resolveProcessModel: mock.model }));
vi.mock("@/lib/course-design/generation-references", () => ({ extractGenerationReferenceText: mock.extract, GENERATION_REFERENCE_OFFICE_LIMITS: { compressedBytes: 50 * 1024 * 1024 } }));
vi.mock("node:fs/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:fs/promises")>(), readFile: mock.read, stat: mock.stat }));
vi.mock("@/lib/llm/client", () => ({ callLLM: mock.generate, parseLLMJson: JSON.parse }));
vi.mock("@/lib/organizations/ai-context", () => ({
  withTeacherOrganizationAi: mock.withOrganization, getOrganizationAi: mock.organization, getOrganizationProvider: mock.provider,
}));
import { suggestProjectGrade, validateGradeSuggestion } from "./project-grade-suggestion";

const scope = { teacherId: "teacher", studentId: "student", participationId: "member", instance: { id: "lesson", offeringId: "class", templateVersionId: "plan", title: "气象实验" } };
const work = { versionId: "work", title: "实验", sourceHtml: "<p>两组实验都记录了初始温度。实验组比对照组温度升高了三度，重复三次观察到一致结果。</p>", stageKey: "make" };
const advice = { score: 82, rationale: "温度对照实验给出了可核查的结果。", evidence: [{ location: "段落 1", quote: "温度升高了三度" }] };
const request = () => suggestProjectGrade({ role: "teacher", sub: "teacher", username: "teacher", displayName: "教师", sv: 1 }, "lesson", "member", "work");
beforeEach(() => {
  vi.resetAllMocks();
  mock.authorize.mockResolvedValue(scope);
  mock.artifacts.mockResolvedValue([work, { ...work, versionId: "other", sourceHtml: "其他作品的私密原文" }]);
  mock.template.mockResolvedValue(null);
  mock.runtime.mockResolvedValue([]);
  mock.model.mockResolvedValue({ settings: {}, key: "provider-model" });
  mock.create.mockResolvedValue({ count: 1 });
  mock.update.mockResolvedValue({ count: 1 });
  mock.generate.mockResolvedValue(JSON.stringify(advice));
  mock.withOrganization.mockImplementation((_teacherId, run) => run());
});

describe("project grade suggestion", () => {
  it("sends only the selected work's content and persists verified advice separately from grades", async () => {
    await expect(request()).resolves.toEqual({ ...advice, coverage: "full", artifactVersionId: "work" });
    expect(mock.withOrganization).toHaveBeenCalledWith(scope.teacherId, expect.any(Function));
    const messages = JSON.stringify(mock.generate.mock.calls[0][0]);
    expect(messages).toContain("实验组比对照组");
    expect(messages).not.toContain("私密原文");
    expect(messages).not.toContain("studentId");
    expect(mock.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: "COMPLETED", output: expect.objectContaining({ artifactVersionId: "work", score: 82 }),
    }) }));
  });

  it("honors the teacher organization's AI permissions before reading work or checking the suggestion cache", async () => {
    mock.organization.mockReturnValue({ organization: { id: "school" } });
    await expect(request()).rejects.toMatchObject({ code: "ORGANIZATION_CAPABILITY_DISABLED", status: 403 });
    expect(mock.provider).toHaveBeenCalledWith("providers");
    expect(mock.artifacts).not.toHaveBeenCalled();
    expect(mock.create).not.toHaveBeenCalled();
    expect(mock.generate).not.toHaveBeenCalled();
  });

  it("rejects an unauthorized teacher or an artifact outside the selected participation", async () => {
    mock.authorize.mockRejectedValueOnce(new Error("forbidden"));
    await expect(request()).rejects.toThrow("forbidden");
    expect(mock.artifacts).not.toHaveBeenCalled();
    mock.artifacts.mockResolvedValue([]);
    await expect(request()).rejects.toMatchObject({ status: 404 });
    expect(mock.generate).not.toHaveBeenCalled();
  });

  it("withholds a score for image-only documents and attachments outside the student's offering", async () => {
    mock.artifacts.mockResolvedValueOnce([{ ...work, sourceHtml: '<h1>项目</h1><img src="test">' }]);
    await expect(request()).resolves.toMatchObject({ score: null, coverage: "none" });
    mock.artifacts.mockResolvedValueOnce([{ ...work, sourceHtml: null, uploadId: "asset" }]);
    mock.asset.mockResolvedValue(null);
    await expect(request()).resolves.toMatchObject({ score: null });
    expect(mock.asset).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "asset", uploadedById: "student", offeringId: "class", deletedAt: null } }));
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.generate).not.toHaveBeenCalled();
  });

  it("extracts an owned report before validating its paragraph citation", async () => {
    mock.artifacts.mockResolvedValue([{ ...work, sourceHtml: null, uploadId: "mine", stageKey: "showcase" }]);
    mock.asset.mockResolvedValue({ originalName: "report.pdf", storageKey: "valid-file.pdf", mimeType: "application/pdf", size: 3 });
    mock.stat.mockResolvedValue({ size: 3, isFile: () => true });
    mock.read.mockResolvedValue(Buffer.from("pdf"));
    mock.extract.mockResolvedValue("对照材料样本包括三组独立观察。每一组都确认实验组温度升高了三度。");
    mock.generate.mockResolvedValue(JSON.stringify({ ...advice, evidence: [{ ...advice.evidence[0], location: "文本段落 1" }] }));
    await expect(request()).resolves.toMatchObject({ score: 82, coverage: "full" });
    expect(mock.extract).toHaveBeenCalledWith("report.pdf", "application/pdf", Buffer.from("pdf"));
  });

  it("keeps escaped operators and indentation for the visible formal code archive", async () => {
    mock.artifacts.mockResolvedValue([{ ...work, type: "CODE_ARCHIVE", sourceHtml: "<pre><code>if total &lt; limit:\n    print(total)\n</code></pre>" }]);
    const quote = "if total < limit:\n    print(total)";
    mock.generate.mockResolvedValue(JSON.stringify({ ...advice, evidence: [{ location: "代码段 1", quote }] }));
    await expect(request()).resolves.toMatchObject({ evidence: [{ location: "代码段 1", quote }] });
  });

  it("skips oversized attachments before loading their bytes or calling a provider", async () => {
    mock.artifacts.mockResolvedValue([{ ...work, sourceHtml: null, uploadId: "big" }]);
    mock.asset.mockResolvedValue({ originalName: "report.pdf", mimeType: "application/pdf", storageKey: "large", size: 51 * 1024 * 1024 });
    await expect(request()).resolves.toMatchObject({ score: null, rationale: expect.stringContaining("50 MiB") });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.generate).not.toHaveBeenCalled();
  });

  it("rejects a fabricated quote, numeric scores without evidence or provider failure", async () => {
    expect(() => validateGradeSuggestion(advice, [{ location: "段落 1", text: "只有一张白纸" }])).toThrow();
    expect(() => validateGradeSuggestion({ ...advice, evidence: [] }, [])).toThrow();
    expect(validateGradeSuggestion({ score: null, rationale: "尚缺实验数据。", evidence: [] }, [])).toMatchObject({ score: null });
    mock.generate.mockRejectedValue(new Error("provider unavailable"));
    await expect(request()).rejects.toMatchObject({ status: 503 });
    expect(mock.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
  });

  it("reuses a completed suggestion across requests and does not dispatch a duplicate while it is running", async () => {
    mock.create.mockResolvedValue({ count: 0 });
    const cached = { ...advice, coverage: "full", artifactVersionId: "work" };
    mock.find.mockResolvedValueOnce({ status: "COMPLETED", output: cached }).mockResolvedValueOnce({ status: "RUNNING" });
    mock.update.mockResolvedValue({ count: 0 });
    await expect(request()).resolves.toEqual(cached);
    await expect(request()).rejects.toMatchObject({ status: 409 });
    expect(mock.generate).not.toHaveBeenCalled();
  });
});
