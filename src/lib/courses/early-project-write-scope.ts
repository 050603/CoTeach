import type { Prisma } from "@prisma/client";
import type { Course } from "@/lib/session/types";
import { readClassroomDesign } from "@/lib/db/classroom-design-cache";
import { canStudentAccessStage } from "@/lib/classroom/early-project-access";
import { getStagesForCourseStagePlan } from "@/lib/system-mode";
import { PlatformError } from "@/lib/platform/repository";

/** Add the personal entry guard to existing write authorization. Receipt replay
 * and historical reads keep their existing semantics. Call after the receipt
 * lookup and under the course lock when committing a classroom mutation. */
export async function assertEarlyProjectWriteAccess(
  db: Prisma.TransactionClient,
  courseId: string,
  studentId: string,
  stageKey: string,
  receiptKey?: string,
): Promise<boolean> {
  if (stageKey !== "make") return false;
  const [row] = await db.$queryRaw<Array<{
    status: string; runtimeConfig: Prisma.JsonValue; templateVersionId: string;
    templateStatus: string; entry: Prisma.JsonValue; hasReceipt: boolean;
  }>>`
    SELECT ci.status, ci."runtimeConfig", ci."templateVersionId", tv.status AS "templateStatus",
      p."stageProgress"->'earlyProjectEntry' AS entry,
      EXISTS (SELECT 1 FROM "DomainEvent" d WHERE d."idempotencyKey" = ${receiptKey ?? ""}) AS "hasReceipt"
    FROM "ClassroomInstance" ci
    JOIN "ClassroomTemplateVersion" tv ON tv.id = ci."templateVersionId"
    LEFT JOIN "ClassroomParticipation" p ON p."instanceId" = ci.id
      AND p."enrollmentId" IN (SELECT e.id FROM "Enrollment" e WHERE e."userId" = ${studentId})
    WHERE ci.id = ${courseId}`;
  if (!row || row.hasReceipt || row.status.toUpperCase() !== "TEACHING") return false;
  const runtime = row.runtimeConfig as Record<string, unknown> | null;
  const design = await readClassroomDesign(db, { id: row.templateVersionId, status: row.templateStatus });
  const stages = getStagesForCourseStagePlan(design?.content.stagePlan, runtime?.evaluationContractVersion === 2 ? 2 : 1);
  const currentStageIndex = Number(runtime?.currentStageIndex ?? 0);
  if (stages[currentStageIndex]?.key !== "ai-learning") return false;
  const course = {
    ...design, id: courseId, stages, currentStageIndex,
    status: row.status.toUpperCase() === "TEACHING" ? "teaching" : "finished",
    earlyProjectAccess: runtime?.earlyProjectAccess,
    content: design?.content ?? {},
    students: [{ id: studentId, earlyProjectEntry: row.entry }],
  } as Course;
  if (!canStudentAccessStage(course, studentId, stageKey)) {
    throw new PlatformError("EARLY_PROJECT_ENTRY_REQUIRED", "请先完成知识讲授，并从课程完成报告中申请提前开始项目。", 409);
  }
  return true;
}
