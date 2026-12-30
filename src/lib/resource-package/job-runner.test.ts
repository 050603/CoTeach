import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyResourcePackageDraft, stagePlanFromResourcePackage } from "./types";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { plainMarkdownSkillPackageFixture, skillPackageFixture, splitLectureSkillPackageFixture } from "./__fixtures__/skill-package";
const mocks = vi.hoisted(() => ({ candidate: vi.fn(), find: vi.fn(), update: vi.fn(), updateMany: vi.fn(), file: vi.fn(), upsert: vi.fn(), save: vi.fn(), privateFile: vi.fn(), convert: vi.fn(), stat: vi.fn(), read: vi.fn(), presentation: vi.fn(), llm: vi.fn() }));
vi.mock("@/lib/llm/client", () => ({ callLLM: mocks.llm, parseLLMJson: JSON.parse }));
vi.mock("@/lib/db/client", () => ({ prisma: { classroomTemplate: { findUnique: async () => ({ status: "ACTIVE" }) }, fileAsset: { findFirst: mocks.file, upsert: mocks.upsert } } }));
vi.mock("@/lib/course-generation/job-storage", () => ({ resourcePackageJobs: { findWorkerCandidate: mocks.candidate, findUnique: mocks.find, update: mocks.update, updateMany: mocks.updateMany } }));
vi.mock("@/lib/session/server-store", () => ({ updateCourse: mocks.save }));
vi.mock("./server", () => ({ packageResult: (job: { result: unknown }) => job.result, resourcePackageDataDir: () => "/private/uploads", readPrivatePackageFile: mocks.privateFile }));
vi.mock("./launch-presentation", () => ({ buildAdaptedLaunchPages: () => [], writeClassroomPresentation: mocks.presentation }));
vi.mock("@/lib/uploads/presentation-converter", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/uploads/presentation-converter")>(), convertPresentationToPdf: mocks.convert }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const overrides = { mkdir: async () => undefined, readFile: mocks.read, stat: mocks.stat, writeFile: async () => undefined, rename: async () => undefined, rm: async () => undefined };
  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});
import { PresentationConversionError } from "@/lib/uploads/presentation-converter";
import { mergeTeachingRequirementExtraction, runResourcePackageJob, startResourcePackageWorker, stopResourcePackageWorker } from "./job-runner";
import type { Course } from "@/lib/session/types";

let course: Course;
let job: Record<string, unknown>;
beforeEach(() => {
  vi.resetAllMocks();
  const resourcePackage = { schemaVersion: 1, id: "source", revision: 1, source: { id: "source", fileName: "资源包.zip", url: "/api/uploads/source" },
    documents: { launchPresentation: { id: "launch", fileName: "项目启动.pptx", url: "/api/uploads/launch" } }, draft: emptyResourcePackageDraft() };
  job = { id: "job", courseId: "course", status: "queued", request: { courseId: "course", requestedBy: "teacher", uploadId: "source", revision: 1, selections: {} }, result: { package: resourcePackage } };
  course = { id: "course", resources: [], content: { resourcePackage } } as unknown as Course;
  mocks.find.mockImplementation(async () => job);
  mocks.updateMany.mockImplementation(async ({ where, data }) => {
    if (where.status && job.status !== where.status) return { count: 0 };
    if (where.executionId && job.executionId !== where.executionId) return { count: 0 };
    job = { ...job, ...data };
    return { count: 1 };
  });
  mocks.update.mockImplementation(async ({ data }) => { job = { ...job, ...data }; return job; });
  mocks.file.mockResolvedValue(null);
  mocks.privateFile.mockResolvedValue({ file: { id: "launch", size: BigInt(1000), originalName: "项目启动.pptx" }, filePath: "/private/uploads/launch.pptx" });
  mocks.convert.mockResolvedValue({ size: 100, mimeType: "application/pdf" });
  mocks.read.mockResolvedValue(Buffer.from("%PDF")); mocks.stat.mockResolvedValue({ size: 100 });
  mocks.presentation.mockResolvedValue(Buffer.from("adapted-pptx"));
  mocks.upsert.mockResolvedValue({ id: "preview" });
  mocks.save.mockImplementation(async (_id: string, updater: (course: Course) => Course) => { course = updater(course); });
});
describe("resource package presentation jobs", () => {
  it.each(["yaml", "plain", "split"])("extracts a %s ZIP through the worker and binds its original PDF without conversion or model calls", async (format) => {
    const fixture = format === "split" ? splitLectureSkillPackageFixture() : format === "plain" ? plainMarkdownSkillPackageFixture() : skillPackageFixture(true);
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Course outline and schedule");
    const pdfBytes = Buffer.from(await pdf.save());
    const archive = await new JSZip().file("lesson-plan-skill/SKILL.md", fixture.lesson)
      .file("lesson-plan-skill/references/知识点.md", fixture.knowledge)
      .file("lesson-plan-skill/assets/教师PPT.pdf", pdfBytes).generateAsync({ type: "nodebuffer" });
    job.result = {};
    mocks.privateFile.mockImplementation(async (id: string) => id === "source"
      ? { bytes: archive, file: { id, size: BigInt(archive.length) } }
      : { bytes: pdfBytes, file: { id, size: BigInt(pdfBytes.length), originalName: "教师PPT.pdf", mimeType: "application/pdf" }, filePath: `/private/uploads/${id}.pdf` });
    await runResourcePackageJob("job");
    expect(job.status).toBe("ready");
    expect(course.content.resourcePackage?.handoff?.handoffFormatVersion).toBe(2);
    expect(course.content.resourcePackage?.draft.teachingSchedule).toHaveLength(format === "split" ? 3 : format === "plain" ? 5 : 4);
    if (format === "plain") {
      expect(course.content.resourcePackage?.draft.teachingHighlights).toEqual(["两种表示的区别；三元组的完整结构。"]);
      expect(course.content.resourcePackage?.draft.teachingDifficulties).toEqual(["知识推理的条件；区分表示与推理。"]);
    }
    if (format === "split") {
      expect(stagePlanFromResourcePackage(course.content.resourcePackage!.draft)).toMatchObject({ totalMinutes: 100,
        lectureSections: [{ title: "符号表示", durationMin: 60 }, { title: "向量表示", durationMin: 30 }] });
    }
    expect(course.content.resourcePackage?.draft.knowledgePoints).toHaveLength(2);
    expect(course.resources).toEqual([expect.objectContaining({ type: "PDF", previewType: "PDF", displayMode: "slides" })]);
    expect(course.resources?.[0].previewUrl).toBe(course.resources?.[0].url);
    expect(mocks.convert).not.toHaveBeenCalled();
    expect(mocks.llm).not.toHaveBeenCalled();
    expect(mocks.presentation).not.toHaveBeenCalled();
    job.status = "queued";
    await runResourcePackageJob("job");
    expect(job.status).toBe("ready");
    expect(course.resources).toHaveLength(1);
    expect(mocks.convert).not.toHaveBeenCalled();
  });
  it("rejects a damaged teacher PDF without binding a classroom resource", async () => {
    const fixture = skillPackageFixture();
    const archive = await new JSZip().file("SKILL.md", fixture.lesson).file("references/知识点.md", fixture.knowledge)
      .file("assets/教师PPT.pdf", "not-a-pdf").generateAsync({ type: "nodebuffer" });
    job.result = {};
    mocks.privateFile.mockResolvedValue({ bytes: archive });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await runResourcePackageJob("job");
      expect(job.status).toBe("failed");
      expect(String(job.error)).toContain("PDF");
      expect(course.resources).toHaveLength(0);
      expect(mocks.llm).not.toHaveBeenCalled();
    } finally { errorLog.mockRestore(); }
  });

  it("preserves parsed teaching emphasis and only fills missing arrays from cited source text", () => {
    const current = emptyResourcePackageDraft();
    current.teachingHighlights = ["教师原文重点"];
    current.sourceEvidence = { teachingHighlights: [{ documentRole: "lessonPlan", locator: "第8行", quote: "教师原文重点" }] };
    const inferred = emptyResourcePackageDraft();
    inferred.teachingHighlights = ["模型提取重点"];
    inferred.teachingDifficulties = ["辨析相近概念"];
    inferred.sourceEvidence = {
      teachingHighlights: [{ documentRole: "lessonPlan", locator: "教学重点", quote: "模型提取重点" }],
      teachingDifficulties: [{ documentRole: "lessonPlan", locator: "教学难点", quote: "辨析相近概念" }],
    };
    const merged = mergeTeachingRequirementExtraction(current, inferred, "教学重点：模型提取重点\n教学难点：辨析相近概念");
    expect(merged.teachingHighlights).toEqual(["教师原文重点"]);
    expect(merged.sourceEvidence?.teachingHighlights).toEqual(current.sourceEvidence.teachingHighlights);
    expect(merged.teachingDifficulties).toEqual(["辨析相近概念"]);
    expect(merged.sourceEvidence?.teachingDifficulties).toEqual(inferred.sourceEvidence.teachingDifficulties);

    const withoutCitedDifficulty = mergeTeachingRequirementExtraction(emptyResourcePackageDraft(), inferred, "资料没有教学重难点");
    expect(withoutCitedDifficulty.teachingHighlights).toBeUndefined();
    expect(withoutCitedDifficulty.teachingDifficulties).toBeUndefined();
  });
  it("retains parsed inputs after conversion failure and binds one launch resource after retry", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.convert.mockRejectedValueOnce(new PresentationConversionError("CONVERSION_FAILED", "failed"));
    await runResourcePackageJob("job");
    expect(job.status).toBe("failed");
    expect((job.result as { package: { documents: unknown } }).package.documents).toBeTruthy();
    expect(course.resources).toHaveLength(0);
    expect(course.content.resourcePackage?.launchResourceId).toBeUndefined();
    job.status = "queued";
    await runResourcePackageJob("job");
    expect(job.status).toBe("ready");
    expect(course.resources).toEqual([expect.objectContaining({ id: "launch", stageKey: "launch", previewType: "PDF", displayMode: "slides" })]);
    expect(course.content.resourcePackage?.launchResourceId).toBe("launch");
    expect(mocks.privateFile).toHaveBeenCalledWith("launch", "teacher", undefined);
    errorLog.mockRestore();
  });
  it("reuses an existing PDF and does not duplicate its classroom resource on recovery", async () => {
    await runResourcePackageJob("job");
    mocks.file.mockResolvedValue({ id: "preview", sourceAssetId: "launch", size: BigInt(100) });
    job.status = "queued";
    await runResourcePackageJob("job");
    expect(mocks.convert).toHaveBeenCalledTimes(1);
    expect(course.resources).toHaveLength(1);
    expect(job.status).toBe("ready");
  });
  it("does not process a job claimed by another worker", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await runResourcePackageJob("job");
    expect(mocks.convert).not.toHaveBeenCalled();
    expect(mocks.privateFile).not.toHaveBeenCalled();
  });
  it("does not publish a terminal status after its execution lease is replaced", async () => {
    mocks.updateMany
      .mockImplementationOnce(async ({ data }) => {
        job = { ...job, ...data };
        return { count: 1 };
      })
      .mockResolvedValue({ count: 0 });

    await runResourcePackageJob("job");

    expect(job.status).toBe("running");
    expect(mocks.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ executionId: expect.any(String) }),
    }));
  });
  it("pauses for source conflicts before conversion or binding the original launch PPT", async () => {
    const result = job.result as { package: Record<string, unknown> };
    result.package.conflicts = [{ id: "classroom-organization" }];
    await runResourcePackageJob("job");
    expect(job.status).toBe("blocked");
    expect(mocks.convert).not.toHaveBeenCalled();
    expect(course.resources).toHaveLength(0);
  });
  it("never falls back to the conflicting original and binds exactly one adapted resource after conversion retry", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = job.result as { package: Record<string, unknown> };
    result.package.conflicts = [{ id: "classroom-organization" }];
    result.package.adaptation = { draftSignature: "approved-content", sourceRevision: 1, conflictVersion: "v1" };
    mocks.privateFile.mockImplementation(async (id: string) => ({ file: { id, size: BigInt(1000), originalName: id === "launch" ? "原始PPT.pptx" : "适配授课版.pptx" }, filePath: `/private/uploads/${id}.pptx`, bytes: Buffer.from("pptx") }));
    mocks.convert.mockRejectedValueOnce(new PresentationConversionError("CONVERSION_FAILED", "failed"));
    await runResourcePackageJob("job");
    expect(job.status).toBe("failed");
    expect(course.resources).toHaveLength(0);
    expect(course.content.resourcePackage?.launchResourceId).toBeUndefined();
    job.status = "queued";
    await runResourcePackageJob("job");
    expect(job.status).toBe("ready");
    expect(course.resources).toHaveLength(1);
    expect(course.resources?.[0].id).not.toBe("launch");
    const adaptedId = course.resources?.[0].id;
    job.status = "queued";
    await runResourcePackageJob("job");
    expect(course.resources).toHaveLength(1);
    expect(course.resources?.[0].id).toBe(adaptedId);
    expect(course.content.resourcePackage?.documents.launchPresentation?.id).toBe("launch");
    errorLog.mockRestore();
  });
});

it('drains an in-flight request-bound claim and returns its lease without converting', async () => {
  let finish!: () => void;
  mocks.updateMany.mockImplementationOnce(({ data }) => new Promise(resolve => {
    finish = () => { job = { ...job, ...data }; resolve({ count: 1 }); };
  }));
  const run = runResourcePackageJob("job");
  const drained = vi.fn();
  const stop = stopResourcePackageWorker().then(drained);
  await Promise.resolve();
  expect(drained).not.toHaveBeenCalled();
  finish();
  await Promise.all([run, stop]);
  expect(job).toMatchObject({ status: 'queued', executionId: null, leaseExpiresAt: null });
  expect(mocks.convert).not.toHaveBeenCalled();
  expect(mocks.llm).not.toHaveBeenCalled();
});

it('drains the pending lookup without claiming its candidate, then restarts only once', async () => {
  let finish!: (job: { id: string }) => void;
  mocks.candidate.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce({ id: 'job' });
  await startResourcePackageWorker();
  await vi.waitFor(() => expect(mocks.candidate).toHaveBeenCalledOnce());
  const drained = vi.fn();
  const stopping = stopResourcePackageWorker().then(drained);
  await Promise.resolve();
  expect(drained).not.toHaveBeenCalled();
  finish({ id: 'job' });
  await stopping;
  expect(mocks.find).not.toHaveBeenCalled();
  await startResourcePackageWorker();
  try {
    await vi.waitFor(() => expect(job.status).toBe('ready'));
    expect(mocks.convert).toHaveBeenCalledOnce();
  } finally { await stopResourcePackageWorker(); }
});
