import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { authorizeTemplateRequest } from "@/lib/platform/template-access";
import { loadPblTemplateCourse } from "@/lib/platform/pbl-template-repository";
import { PlatformError } from "@/lib/platform/repository";
import { contentGenerationJobs, designGenerationJobs } from "@/lib/course-generation/job-storage";
import { updateCourse } from "@/lib/session/server-store";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";
import { emptyResourcePackageDraft, RESOURCE_PACKAGE_STAGE_KEYS, type CourseStagePlan } from "@/lib/resource-package/types";
import type { Course, CourseResource } from "@/lib/session/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const common = { stageKey: z.enum(RESOURCE_PACKAGE_STAGE_KEYS), expectedVersion: z.number().int().positive() };
const inputSchema = z.union([
  z.object({ ...common, enabled: z.boolean() }).strict(),
  z.object({ ...common, action: z.literal("attach-resource"), uploadId: z.string().uuid() }).strict(),
]);
class StageSettingsError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

/** Five retained slots, independent from the frozen material that generated the lecture. */
function configurablePlan(course: Course): CourseStagePlan {
  const current = course.content.stagePlan;
  const defaults = emptyResourcePackageDraft().stages;
  return {
    schemaVersion: 2, source: current?.source ?? "teacher-input",
    totalMinutes: current?.totalMinutes ?? Math.round(course.hours * 60),
    lessonCount: current?.lessonCount ?? null, minutesPerLesson: current?.minutesPerLesson ?? null,
    evaluationCriteria: current?.evaluationCriteria ?? "", reflectionQuestions: current?.reflectionQuestions ?? [],
    ...current, stageMode: "configurable",
    stages: defaults.map((fallback) => {
      const saved = current?.stages.find((stage) => stage.key === fallback.key);
      return { ...fallback, ...saved, enabled: fallback.key === "ai-learning" || (current?.stageMode === "configurable"
        ? saved?.enabled === true : Boolean(saved) || course.stages.some((stage) => stage.key === fallback.key)) };
    }),
  };
}

export async function PATCH(request: Request, context: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await context.params;
  const teacherId = await authorizeTemplateRequest(request, courseId);
  if (teacherId instanceof Response) return teacherId;
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INVALID_INPUT", message: "阶段设置无效。" }, { status: 400 });
  const input = parsed.data;
  if ("enabled" in input && input.stageKey === "ai-learning" && !input.enabled) return Response.json({ code: "KNOWLEDGE_STAGE_REQUIRED", message: "知识讲授需保持开启。" }, { status: 422 });
  try {
    if (!await loadPblTemplateCourse(courseId)) throw new StageSettingsError("课程不存在。", "NOT_FOUND", 404);
    const active = ["queued", "running", "review_available", "paused", "cancelling"];
    const [design, content] = await Promise.all([
      designGenerationJobs.findUnique({ where: { courseId, status: { in: active } } }),
      contentGenerationJobs.findUnique({ where: { courseId, status: { in: active } } }),
    ]);
    if (design || content) throw new StageSettingsError("请等待当前课程生成结束后调整阶段。", "GENERATION_ACTIVE", 409);
    let resource: CourseResource | undefined;
    if ("action" in input) {
      const file = await prisma.fileAsset.findFirst({ where: { id: input.uploadId, uploadedById: teacherId, offeringId: null, deletedAt: null },
        select: { id: true, originalName: true, mimeType: true, size: true } });
      if (!file || /(?:zip|octet-stream|html|javascript)/i.test(file.mimeType)) throw new StageSettingsError("资料不存在、类型不支持或无权使用。", "INVALID_UPLOAD", 422);
      const url = `/api/uploads/${file.id}`;
      const presentation = file.mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation";
      if (presentation && !await prisma.fileAsset.findFirst({ where: { sourceAssetId: file.id, uploadedById: teacherId, offeringId: null, deletedAt: null,
        mimeType: "application/pdf", storageKey: `${file.id}.classroom.pdf`, assetRole: "CLASSROOM_PREVIEW" }, select: { id: true } })) {
        throw new StageSettingsError("课件的 PDF 预览尚未就绪，请重新上传。", "PREVIEW_MISSING", 422);
      }
      resource = { id: file.id, title: file.originalName, type: file.originalName.split(".").pop()?.toUpperCase() ?? "FILE",
        size: `${(Number(file.size) / 1024 / 1024).toFixed(1)} MB`, url, stageKey: input.stageKey, downloadedBy: [],
        ...(presentation ? { previewUrl: `${url}?variant=classroom`, previewType: "PDF", displayMode: "slides" as const }
          : file.mimeType === "application/pdf" ? { previewUrl: url, previewType: "PDF", displayMode: input.stageKey === "launch" ? "slides" as const : "document" as const } : {}) };
    }
    const attachedResource = resource;
    const state = await updateCourse(courseId, (course) => {
      if (course.version !== input.expectedVersion) throw new StageSettingsError("课程已更新，请刷新后重试。", "VERSION_CONFLICT", 409);
      const stagePlan = configurablePlan(course);
      if ("enabled" in input) stagePlan.stages = stagePlan.stages.map((stage) => stage.key === input.stageKey ? { ...stage, enabled: input.enabled } : stage);
      const existing = attachedResource ? (course.resources ?? []).find((candidate) => candidate.id === attachedResource.id) : undefined;
      if (existing && existing.stageKey !== input.stageKey) throw new StageSettingsError("该资料已用于其他阶段，请重新上传副本。", "RESOURCE_ALREADY_BOUND", 409);
      const stages = getStagesForCourseStagePlan(stagePlan, course.evaluationContractVersion ?? 1);
      const previousKey = course.stages[course.currentStageIndex]?.key;
      const previousIndex = stages.findIndex((stage) => stage.key === previousKey);
      return { ...course, status: "preparing", stages,
        ...(attachedResource ? { resources: [...(course.resources ?? []).filter((candidate) => candidate.id !== attachedResource.id), attachedResource] } : {}),
        currentStageIndex: previousIndex >= 0 ? previousIndex : Math.max(0, stages.findIndex((stage) => stage.key === "ai-learning")),
        content: { ...course.content, stagePlan } };
    }, { actor: { id: teacherId, role: "teacher" } });
    return Response.json({ course: state.courses.find((course) => course.id === courseId) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof StageSettingsError || error instanceof PlatformError) return Response.json({ code: error.code, message: error.message }, { status: error.status });
    console.error("[stage-settings] save failed", error instanceof Error ? error.message : "unknown");
    return Response.json({ code: "SAVE_FAILED", message: "阶段设置保存失败，请重试。" }, { status: 503 });
  }
}
