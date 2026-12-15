import type { Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { requireStudentUser } from "@/lib/platform/access";
import { activityForTeacher, isActivityOpen, PlatformError } from "@/lib/platform/repository";
import { assignmentConfig, assignmentWindow } from "./config";

export const memberStatuses = ["ACTIVE", "active", "COMPLETED", "completed"];
export type AssignmentActivity = Prisma.ActivityGetPayload<{include:{chapter:{include:{offering:true}}}}>;
function assertAssignment(activity: AssignmentActivity | null): asserts activity is AssignmentActivity {
  if (!activity || activity.archivedAt || activity.chapter.archivedAt || activity.type.toUpperCase() !== "ASSIGNMENT") {
    throw new PlatformError("NOT_FOUND", "作业不存在或已移除", 404);
  }
}
export async function teacherAccess(claims: AuthClaims, activityId: string, db: Prisma.TransactionClient = prisma) {
  const activity = await activityForTeacher(claims, activityId, db);
  assertAssignment(activity);
  return activity;
}
export async function studentAccess(claims: AuthClaims, activityId: string, db: Prisma.TransactionClient = prisma) {
  const student = await requireStudentUser(claims, db);
  const activity = await db.activity.findUnique({where: {id: activityId}, include:{chapter:{include:{offering:true}}}});
  assertAssignment(activity);
  const {offeringId, offering} = activity.chapter;
  const enrollment = await db.enrollment.findUnique({
    where:{userId_offeringId:{userId: student.id, offeringId}},
    include:{assignmentStates:{where:{activityId}}},
  });
  if (!enrollment || !memberStatuses.includes(enrollment.status) || !["OPEN", "FINISHED", "ARCHIVED"].includes(offering.status.toUpperCase())) {
    throw new PlatformError("FORBIDDEN", "当前无法访问此作业", 403);
  }
  const config = assignmentConfig(activity.config);
  const state = enrollment.assignmentStates[0];
  const window = assignmentWindow(config.dueAt, state?.extendedUntil);
  const open = isActivityOpen(activity.chapter, activity);
  const canSubmit = open && !window.expired && offering.status.toUpperCase() === "OPEN" && enrollment.status.toUpperCase() === "ACTIVE";
  return {activity, enrollment, config, state, open, canSubmit, ...window};
}
