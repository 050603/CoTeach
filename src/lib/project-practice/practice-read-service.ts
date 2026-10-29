import type { Prisma } from "@prisma/client";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
import { prisma } from "@/lib/db/client";
import { readClassroomDesign } from "@/lib/db/classroom-design-cache";
import { projectStoredClassroomSubmissions } from "@/lib/db/course-practice-projection";
import { deriveProjectPracticeRows } from "@/lib/classroom/project-practice-analytics";
import { loadCourseAiInteractionEvents } from "@/lib/ai-collaboration/audit-read";
import { PRACTICE_THREAD_KEYS } from "@/lib/ai-collaboration/interaction-transcript";
import { projectCompanionThread } from "@/lib/companion/server-store";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import { PlatformError } from "@/lib/platform/platform-error";
import { projectGroupViewId } from "@/lib/platform/group-identity";
import { listProjectDocumentVersions } from "./versions";
import { loadProjectFileVersions } from "@/lib/showcase/state";
import { readContentMonitorCounts } from "./content-monitor-counts";
import { projectPracticeSummaryRow, type ProjectPracticeSummary, type ProjectPracticeStudentDetail } from "./practice-read-contract";
import { projectPracticeSummaryCacheKey, readProjectPracticeSummaryCache } from "./practice-summary-cache";
import type { Course } from "@/lib/session/types";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const version = (value: unknown, fallback: number) => {
  const parsed = Number(value ?? fallback);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
};
const headers = { "Cache-Control": "private, no-store, max-age=0" };
const instanceSelect = {
  id: true, activityId: true, templateVersionId: true, runtimeConfig: true, createdAt: true, updatedAt: true,
  templateVersion: { select: { id: true, status: true } },
  activity: { select: { title: true, chapter: { select: { offeringId: true } } } },
} satisfies Prisma.ClassroomInstanceSelect;
type PracticeInstance = Prisma.ClassroomInstanceGetPayload<{ select: typeof instanceSelect }>;
type ReadScope = { instance: PracticeInstance; stageIndex: number; stageVersion: number };

async function authorizeRead(request: Request, courseId: string): Promise<ReadScope | Response> {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  if (!isTeacherRole(auth.claims.role) || !auth.claims.sub) throw new PlatformError("FORBIDDEN", "仅授课教师可以查看项目实践", 403);
  // This membership query is deliberately outside the summary cache. Revoked
  // teachers cannot reuse a result computed for another authorized request.
  const instance = await prisma.classroomInstance.findFirst({ where: {
    id: courseId,
    ...(isAdminRole(auth.claims.role) ? {} : { activity: { chapter: { offering: { teachers: { some: { userId: auth.claims.sub } } } } } }),
  }, select: instanceSelect });
  if (!instance) throw new PlatformError("FORBIDDEN", "无法访问该课堂", 403);
  const runtime = object(instance.runtimeConfig);
  const stageIndex = version(runtime.currentStageIndex, 0);
  const stageVersion = version(runtime.stageVersion, 1);
  const params = new URL(request.url).searchParams;
  for (const [name, actual] of [["stageIndex", stageIndex], ["stageVersion", stageVersion]] as const) {
    const expected = params.get(name);
    if (expected === null) continue;
    if (!/^\d+$/.test(expected) || !Number.isSafeInteger(Number(expected))) throw new PlatformError("INVALID_STAGE", "课堂阶段参数无效", 400);
    if (Number(expected) !== actual) throw new PlatformError("CLASSROOM_STAGE_CHANGED", "课堂阶段已切换，请读取最新状态", 409);
  }
  return { instance, stageIndex, stageVersion };
}

/** Build only the practice inputs consumed by the existing metrics reducer.
 * No evaluations, resources, lectures, learning-event history or other students'
 * detail are fetched by the focused student path. Group-owned work is retained.
 */
export async function loadProjectPracticeRows(scope: ReadScope, studentId?: string, db: Prisma.TransactionClient = prisma) {
  const { instance } = scope;
  const courseId = instance.id;
  const offeringId = instance.activity.chapter.offeringId;
  const runtime = object(instance.runtimeConfig);
  const [design, participations, storedGroups] = await Promise.all([
    readClassroomDesign(db, instance.templateVersion),
    db.classroomParticipation.findMany({ where: { instanceId: courseId, ...(studentId ? { enrollment: { userId: studentId } } : {}) },
      select: { id: true, firstEnteredAt: true, lastEnteredAt: true, stageProgress: true,
        enrollment: { select: { userId: true, joinedAt: true, user: { select: { displayName: true } } } } } }),
    db.projectGroup.findMany({ where: { offeringId, ...(studentId ? { members: { some: { userId: studentId, leftAt: null } } } : {}) },
      select: { id: true, name: true, createdAt: true, updatedAt: true, members: { where: { leftAt: null }, select: { userId: true } } } }),
  ]);
  if (studentId && !participations.length) throw new PlatformError("STUDENT_NOT_FOUND", "该学生未进入本场课堂", 404);
  const ownIds = participations.map(row => row.id);
  const groupIds = storedGroups.map(group => projectGroupViewId(offeringId, group.id));
  const practiceOwnership: Prisma.ClassroomSubmissionWhereInput = studentId ? { OR: [
    { participationId: { in: ownIds } },
    { payload: { path: ["view", "studentId"], equals: studentId } },
    ...groupIds.map(groupId => ({ payload: { path: ["view", "groupId"], equals: groupId } })),
  ] } : {};
  const [submissions, signals, supports, conversations, aiEvents, documents, external] = await Promise.all([
    db.classroomSubmission.findMany({ where: { participation: { instanceId: courseId }, stageKey: { startsWith: "make:" }, ...practiceOwnership } }),
    db.learningSignal.findMany({ where: { participationId: { in: ownIds } }, select: { payload: true } }),
    db.aiSupportRecord.findMany({ where: { offeringId,
      OR: [{ participationId: { in: ownIds } }, { structuredPayload: { path: ["instanceId"], equals: courseId } }],
      AND: [
        { OR: ["aiContributions", "studentAiDecisions"].map(collection => ({ structuredPayload: { path: ["collection"], equals: collection } })) },
        ...(studentId ? [{ structuredPayload: { path: ["view", "studentId"], equals: studentId } }] : []),
      ],
    }, select: { structuredPayload: true } }),
    db.aiConversation.findMany({ where: { participation: { instanceId: courseId }, ...(studentId ? { userId: studentId } : {}),
      OR: [...PRACTICE_THREAD_KEYS].map(stageKey => ({ metadata: { path: ["legacyStageKey"], equals: stageKey } })) },
      include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } }),
    loadCourseAiInteractionEvents(courseId, db, studentId),
    listProjectDocumentVersions({ courseId, ...(studentId ? { studentId } : {}), stageKey: "make", includeSourceHtml: Boolean(studentId) }, db),
    loadProjectFileVersions(courseId, db, studentId),
  ]);
  const base = createPblTemplateCourse(courseId, design ?? {}, { createdAt: instance.createdAt.toISOString(), updatedAt: instance.updatedAt.toISOString() });
  const course: Course = {
    ...base,
    currentStageIndex: scope.stageIndex,
    pblConfig: { ...base.pblConfig, ...(runtime.makeArtifactMode ? { makeArtifactMode: runtime.makeArtifactMode } : {}) } as Course["pblConfig"],
    students: participations.map(row => ({ id: row.enrollment.userId, name: row.enrollment.user.displayName,
      joinedAt: (row.firstEnteredAt ?? row.enrollment.joinedAt).toISOString(),
      stageProgress: object(row.stageProgress).progress as Record<string, number> ?? {}, lastSeenAt: row.lastEnteredAt?.toISOString() })),
    groups: storedGroups.map(group => ({ id: projectGroupViewId(offeringId, group.id), name: group.name, topic: "", keywords: [], selectedForms: [],
      members: group.members.map(member => ({ studentId: member.userId, name: "", role: "" })),
      createdAt: group.createdAt.toISOString(), updatedAt: group.updatedAt.toISOString() })),
    submissions: projectStoredClassroomSubmissions(submissions, courseId, id => participations.find(row => row.id === id)?.enrollment.userId),
    learningSignals: signals.flatMap(row => object(row.payload).view ? [object(row.payload).view as NonNullable<Course["learningSignals"]>[number]] : []),
    aiContributions: supports.filter(row => object(row.structuredPayload).collection === "aiContributions")
      .map(row => object(row.structuredPayload).view as NonNullable<Course["aiContributions"]>[number]),
    studentAiDecisions: supports.filter(row => object(row.structuredPayload).collection === "studentAiDecisions")
      .map(row => object(row.structuredPayload).view as NonNullable<Course["studentAiDecisions"]>[number]),
    companionThreads: conversations.map(row => projectCompanionThread(row, courseId, row.userId, String(object(row.metadata).legacyStageKey))),
    aiInteractionEvents: aiEvents,
    projectDocumentVersions: documents,
    projectPdfVersions: external,
  };
  return deriveProjectPracticeRows(course);
}

async function readSummary(scope: ReadScope): Promise<ProjectPracticeSummary> {
  const { instance, stageIndex, stageVersion } = scope;
  const runtime = object(instance.runtimeConfig);
  const key = `${projectPracticeSummaryCacheKey(instance.id, stageIndex, stageVersion)}\u0000${String(runtime.makeArtifactMode ?? "")}`;
  return readProjectPracticeSummaryCache(key, async () => {
    const [rows, counts] = await Promise.all([loadProjectPracticeRows(scope), readContentMonitorCounts(instance.id)]);
    const byStudent = new Map(counts.filter(row => row.studentId !== null).map(row => [row.studentId!, row]));
    return { courseId: instance.id, stageIndex, stageVersion, generatedAt: new Date().toISOString(),
      rows: rows.map(row => projectPracticeSummaryRow(row, byStudent.get(row.student.id))) };
  });
}

export async function getProjectPracticeSummary(request: Request, courseId: string): Promise<Response> {
  return readResponse(async () => {
    const scope = await authorizeRead(request, courseId);
    if (scope instanceof Response) return scope;
    return Response.json(await readSummary(scope), { headers });
  });
}

export async function getProjectPracticeStudentDetail(request: Request, courseId: string, studentId: string): Promise<Response> {
  return readResponse(async () => {
    const scope = await authorizeRead(request, courseId);
    if (scope instanceof Response) return scope;
    const [row] = await loadProjectPracticeRows(scope, studentId);
    if (!row) throw new PlatformError("STUDENT_NOT_FOUND", "该学生未进入本场课堂", 404);
    const result: ProjectPracticeStudentDetail = { courseId, stageIndex: scope.stageIndex, stageVersion: scope.stageVersion,
      generatedAt: new Date().toISOString(), row };
    return Response.json(result, { headers });
  });
}

async function readResponse(read: () => Promise<Response>): Promise<Response> {
  try { return await read(); }
  catch (error) {
    if (error instanceof PlatformError) return Response.json({ code: error.code, message: error.message }, { status: error.status, headers });
    console.error("[project-practice] Read failed", error);
    return Response.json({ code: "PRACTICE_READ_FAILED", message: "项目实践记录读取失败，请稍后重试" }, { status: 500, headers });
  }
}
