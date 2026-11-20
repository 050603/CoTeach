import { isAdminRole } from "@/lib/auth/roles";
import { enqueueKnowledgeExplanationSnapshot } from "@/lib/courses/knowledge-explanation-enqueue";
import { completedProcessStage, recordProcessCheckpoint } from "@/lib/evaluation/process-checkpoints";
import { publicResourcePackageSnapshot } from "@/lib/resource-package/privacy";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { requireTeacherUser } from "./access";
import { PlatformError } from "./repository";
import { requireParticipation, requireParticipationWrite } from "./participation";
import { classroomCoverImageUrl } from "./classroom-cover";
import { hasFinalClassroomOutput, isFinalClassroomSubmission, teacherEvaluationSummary } from "./classroom-record-summary";
import { evaluationContractVersion } from "./experiment";
import { decodePblTemplate } from "./pbl-template";

export const workspaceSchema = z.object({
  version: z.number().int().min(0),
  idempotencyKey: z.string().min(1).max(200),
  document: z.string().max(200_000),
  code: z.string().max(200_000).default(""),
  stageKey: z.string().max(160).optional(),
});

export async function readClassroom(claims: AuthClaims, participationId: string) {
  const context = await requireParticipation(claims, participationId);
  const { participation, isTeacher } = context;
  const workspace = await prisma.studentProjectWorkspace.findUnique({ where: { participationId } });
  const { instance, enrollment } = participation;
  return {
    participation: { id: participation.id, firstEnteredAt: participation.firstEnteredAt, lastEnteredAt: participation.lastEnteredAt, completedAt: participation.completedAt, stageProgress: participation.stageProgress },
    student: { id: enrollment.userId, displayName: enrollment.user.displayName },
    instance: { id: instance.id, status: instance.status.toLowerCase(), activityId: instance.activityId, runNo: instance.runNo, title: instance.activity.title, offeringId: instance.activity.chapter.offeringId, offeringName: instance.activity.chapter.offering.name, templateVersion: instance.templateVersion.version, snapshot: isTeacher && !instance.libraryReuse ? instance.templateVersion.snapshot : publicResourcePackageSnapshot(instance.templateVersion.snapshot, instance.libraryReuse), coverImageUrl: classroomCoverImageUrl(instance.templateVersion.snapshot), runtimeConfig: instance.runtimeConfig },
    workspace: workspace ? { version: workspace.version, projectState: workspace.projectState, updatedAt: workspace.updatedAt } : { version: 0, projectState: null, updatedAt: null },
    isTeacher,
    canWrite: !isTeacher && enrollment.status.toUpperCase() === "ACTIVE" && instance.status.toUpperCase() === "TEACHING" && instance.activity.chapter.offering.status.toUpperCase() === "OPEN",
  };
}

export async function saveWorkspace(claims: AuthClaims, participationId: string, input: unknown) {
  const parsed = workspaceSchema.safeParse(input);
  if (!parsed.success) throw new PlatformError("INVALID_INPUT", "工作区内容或版本无效", 400);
  const data = parsed.data;
  return runMutationTransaction(async (tx) => {
    // Closing a classroom locks its instance before its participations. Match
    // that order before inserting the receipt (whose FK also locks the instance).
    const [lockedInstance] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT ci.id FROM "ClassroomInstance" ci
      JOIN "ClassroomParticipation" p ON p."instanceId" = ci.id
      WHERE p.id = ${participationId} FOR UPDATE OF ci`;
    await tx.$queryRaw`SELECT "id" FROM "ClassroomParticipation" WHERE "id" = ${participationId} FOR UPDATE`;
    const context = await requireParticipation(claims, participationId, tx);
    if (context.participation.instanceId !== lockedInstance?.id) {
      throw new PlatformError("SCOPE_MISMATCH", "课堂参与归属已变化，请重新加载", 409);
    }
    requireParticipationWrite(context);
    const { participation, user } = context;
    const key = `workspace:${participationId}:${user.id}:${data.idempotencyKey}`;
    const digest = createHash("sha256").update(JSON.stringify(data)).digest("hex");
    const receipt = await tx.domainEvent.findUnique({ where: { idempotencyKey: key } });
    if (receipt) {
      const payload = receipt.payload as { digest?: string; version?: number } | null;
      if (payload?.digest !== digest) throw new PlatformError("IDEMPOTENCY_CONFLICT", "请为新的修改生成新的请求标识", 409);
      return { version: payload.version, duplicate: true };
    }
    const existing = await tx.studentProjectWorkspace.findUnique({ where: { participationId } });
    if ((existing?.version ?? 0) !== data.version) throw new PlatformError("VERSION_CONFLICT", "工作区已在其他窗口更新，请先重新加载", 409);
    const state = { document: data.document, code: data.code, stageKey: data.stageKey ?? "" };
    const workspace = await tx.studentProjectWorkspace.upsert({
      where: { participationId }, create: { participationId, projectState: state },
      update: { projectState: state, version: { increment: 1 } },
    });
    await tx.domainEvent.create({ data: { actorId: user.id, offeringId: participation.enrollment.offeringId, classroomInstanceId: participation.instanceId, participationId, researchKey: participation.enrollment.researchKey, idempotencyKey: key, eventType: "workspace_saved", payload: { digest, version: workspace.version, templateVersionId: participation.instance.templateVersionId, state } } });
    return { version: workspace.version, duplicate: false };
  });
}

export async function listClassroomParticipants(claims: AuthClaims, instanceId: string) {
  const teacher = await requireTeacherUser(claims);
  const instance = await prisma.classroomInstance.findUnique({ where: { id: instanceId }, include: { activity: { include: { chapter: true } }, templateVersion: true } });
  if (!instance) throw new PlatformError("NOT_FOUND", "课堂不存在", 404);
  if (!isAdminRole(teacher.role) && !await prisma.courseTeacher.findFirst({ where: { userId: teacher.id, offeringId: instance.activity.chapter.offeringId } })) throw new PlatformError("FORBIDDEN", "无权查看该课堂", 403);
  const participants = await prisma.classroomParticipation.findMany({
    where: { instanceId }, orderBy: { firstEnteredAt: "asc" },
    select: {
      id: true, firstEnteredAt: true, lastEnteredAt: true, completedAt: true, stageProgress: true,
      enrollment: { select: { user: { select: { displayName: true, username: true } } } },
      workspace: { select: { updatedAt: true, version: true } },
      submissions: { select: { status: true, submittedAt: true } },
      artifacts: { select: { versions: { select: { status: true, submittedAt: true } } } },
      evaluations: { select: { evaluatorType: true, type: true, result: true } },
      _count: { select: { artifacts: true, reflections: true, evaluations: true } },
    },
  });
  return {
    instance: { id: instance.id, status: instance.status.toLowerCase(), title: instance.activity.title, offeringId: instance.activity.chapter.offeringId, snapshot: instance.libraryReuse ? publicResourcePackageSnapshot(instance.templateVersion.snapshot, true) : instance.templateVersion.snapshot, coverImageUrl: classroomCoverImageUrl(instance.templateVersion.snapshot) },
    participants: participants.map(({ enrollment, submissions, artifacts, evaluations, ...row }) => {
      const hasFinalOutput = hasFinalClassroomOutput({ submissions, artifacts });
      return {
        ...row, displayName: enrollment.user.displayName, username: enrollment.user.username,
        hasLearningEvidence: Boolean(row.firstEnteredAt || row.lastEnteredAt || row._count.reflections || hasFinalOutput),
        submittedArtifactVersionCount: artifacts.reduce((count, artifact) => count + artifact.versions.filter(isFinalClassroomSubmission).length, 0),
        hasFinalOutput,
        evaluationSummary: teacherEvaluationSummary(evaluations, hasFinalOutput),
      };
    }),
  };
}

export async function changeClassroomState(claims: AuthClaims, instanceId: string, action: "start" | "finish") {
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClassroomInstance" WHERE "id" = ${instanceId} FOR UPDATE`;
    const teacher = await requireTeacherUser(claims, tx);
    const instance = await tx.classroomInstance.findUnique({ where: { id: instanceId }, include: { activity: { include: { chapter: true } } } });
    if (!instance) throw new PlatformError("NOT_FOUND", "课堂不存在", 404);
    const offeringId = instance.activity.chapter.offeringId;
    if (!isAdminRole(teacher.role) && !await tx.courseTeacher.findFirst({ where: { userId: teacher.id, offeringId } })) throw new PlatformError("FORBIDDEN", "无权操作该课堂", 403);
    const status = instance.status.toUpperCase();
    const next = action === "start" ? "TEACHING" : "FINISHED";
    if (status === next) {
      if (action === "start") {
        const version = await tx.classroomTemplateVersion.findUniqueOrThrow({ where: { id: instance.templateVersionId }, select: { id: true, snapshot: true } });
        await enqueueKnowledgeExplanationSnapshot(tx, { snapshot: version.snapshot, courseId: instance.id, identity: `classroom-instance:${instance.id}:template-version:${version.id}` });
      }
      return instance;
    }
    if (status !== (action === "start" ? "SCHEDULED" : "TEACHING")) throw new PlatformError("STATE_CONFLICT", "课堂状态已变化，结束的课堂请创建新场次", 409);
    const now = new Date();
    const updated = await tx.classroomInstance.update({ where: { id: instanceId }, data: { status: next, ...(action === "start" ? { startedAt: now } : { endedAt: now }) } });
    if (action === "start") {
      const version = await tx.classroomTemplateVersion.findUniqueOrThrow({ where: { id: instance.templateVersionId }, select: { id: true, snapshot: true } });
      await enqueueKnowledgeExplanationSnapshot(tx, { snapshot: version.snapshot, courseId: instance.id, identity: `classroom-instance:${instance.id}:template-version:${version.id}` });
    }
    if (action === "finish") {
      await tx.classroomParticipation.updateMany({ where: { instanceId, completedAt: null }, data: { completedAt: now } });
      const runtime = instance.runtimeConfig;
      if (evaluationContractVersion(runtime) === 2) {
        const version = await tx.classroomTemplateVersion.findUnique({ where: { id: instance.templateVersionId }, select: { snapshot: true } });
        const stages = getStagesForCourseStagePlan(decodePblTemplate(version?.snapshot)?.content.stagePlan);
        const currentStageIndex = Number(runtime && typeof runtime === "object" && "currentStageIndex" in runtime ? runtime.currentStageIndex : 0);
        const cursor = { stages, currentStageIndex };
        const checkpoint = completedProcessStage({ ...cursor, status: "teaching" }, { ...cursor, status: "finished" });
        if (checkpoint) await recordProcessCheckpoint(tx, {
          instanceId, offeringId, actorId: teacher.id, kind: checkpoint, occurredAt: now, triggerKey: "finish",
        });
      }
    }
    await tx.domainEvent.create({ data: { id: randomUUID(), idempotencyKey: `classroom:${instanceId}:${action}`, actorId: teacher.id, offeringId, classroomInstanceId: instanceId, eventType: `classroom_${action === "start" ? "started" : "finished"}`, payload: { previousStatus: status, status: next } as Prisma.InputJsonValue } });
    return updated;
  });
}
