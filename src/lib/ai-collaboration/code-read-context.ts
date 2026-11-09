import { getStudentStageIndex, normalizeEarlyProjectAccess, normalizeEarlyProjectEntry } from "@/lib/classroom/early-project-access";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";
import type { Prisma } from "@prisma/client";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { readClassroomDesign } from "@/lib/db/classroom-design-cache";
import { loadPblTemplateCourse } from "@/lib/platform/pbl-template-repository";
import { getCourse } from "@/lib/session/server-store";
import type { Course } from "@/lib/session/types";

export type CodeReadContext = { student?: { id: string }; currentStageKey?: string };

function fromCourse(course: Course | null | undefined, studentId: string): CodeReadContext | undefined {
  if (!course) return undefined;
  const student = course.students.find(item => item.id === studentId);
  return { student: student ? { id: student.id } : undefined,
    currentStageKey: course.stages[getStudentStageIndex(course, studentId)]?.key };
}

/** Only the GET history/receipt guard needs these fields. Authentication and
 * fresh session/enrolment authorization remain mandatory in the route. This
 * is never a prompt, mutation snapshot, authorization cache or history cache.
 */
export async function loadCodeReadContext(courseId: string, studentId: string,
  db: Prisma.TransactionClient = prisma): Promise<CodeReadContext | undefined> {
  const [instance] = await db.$queryRaw<Array<{
    templateVersionId: string; templateStatus: string;
    instanceStatus: string; earlyProjectAccess: Prisma.JsonValue; earlyProjectEntry: Prisma.JsonValue;
    currentStageIndex: Prisma.JsonValue; hasStudent: boolean;
  }>>`
    SELECT ci."templateVersionId", tv.status AS "templateStatus", ci.status AS "instanceStatus",
      ci."runtimeConfig"->'earlyProjectAccess' AS "earlyProjectAccess",
      (SELECT p."stageProgress"->'earlyProjectEntry' FROM "ClassroomParticipation" p
        JOIN "Enrollment" e ON e.id = p."enrollmentId"
        WHERE p."instanceId" = ci.id AND e."userId" = ${studentId} LIMIT 1) AS "earlyProjectEntry",
      ci."runtimeConfig"->'currentStageIndex' AS "currentStageIndex",
      EXISTS (SELECT 1 FROM "ClassroomParticipation" p
        JOIN "Enrollment" e ON e.id = p."enrollmentId"
        JOIN "User" u ON u.id = e."userId"
        WHERE p."instanceId" = ci.id AND e."userId" = ${studentId}) AS "hasStudent"
    FROM "ClassroomInstance" ci
    JOIN "ClassroomTemplateVersion" tv ON tv.id = ci."templateVersionId"
    WHERE ci.id = ${courseId}`;
  if (!instance) return undefined;
  // Use the same canonical design decoder/cache and default stages as the full
  // projection. An instance wins over a template with the same public ID.
  const design = await readClassroomDesign(db, { id: instance.templateVersionId, status: instance.templateStatus });
  const course = createPblTemplateCourse(courseId, design ?? {});
  if (course.content.stagePlan) course.stages = getStagesForCourseStagePlan(course.content.stagePlan);
  course.currentStageIndex = Number(instance.currentStageIndex ?? 0);
  course.status = instance.instanceStatus?.toUpperCase() === "TEACHING" ? "teaching"
    : instance.instanceStatus?.toUpperCase() === "FINISHED" ? "finished" : "ready";
  course.earlyProjectAccess = normalizeEarlyProjectAccess(instance.earlyProjectAccess);
  course.students = instance.hasStudent ? [{ id: studentId, name: "", joinedAt: "", stageProgress: {},
    earlyProjectEntry: normalizeEarlyProjectEntry(instance.earlyProjectEntry) }] : [];
  return { student: instance.hasStudent ? { id: studentId } : undefined,
    currentStageKey: course.stages[getStudentStageIndex(course, studentId)]?.key };
}

export async function getCodeReadContext(courseId: string, studentId: string): Promise<CodeReadContext | undefined> {
  if (!isDatabaseConfigured()) return fromCourse(await getCourse(courseId, { studentId }), studentId);
  // Preserve getCourse's instance-first/template fallback, including collisions.
  return await loadCodeReadContext(courseId, studentId)
    ?? fromCourse(await loadPblTemplateCourse(courseId), studentId);
}
