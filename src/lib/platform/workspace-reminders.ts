import { isAdminRole, isTeacherRole } from "@/lib/auth/roles";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { PlatformError } from "./platform-error";
import { listPendingStudentPasswordResets } from "./student-password-recovery";

export async function getWorkspaceReminders(claims: AuthClaims) {
  if (!isTeacherRole(claims.role) || !claims.sub) throw new PlatformError("FORBIDDEN", "仅教师可以查看工作区待办", 403);
  const [passwordResets, teacherApplicationCount] = await Promise.all([
    listPendingStudentPasswordResets(claims.sub),
    isAdminRole(claims.role) ? prisma.teacherApplication.count({
      where: { status: "PENDING", user: { role: { in: ["TEACHER", "teacher"] }, status: { in: ["PENDING", "pending"] } } },
    }) : 0,
  ]);
  return { teacherApplicationCount, passwordResets };
}

export type WorkspaceReminders = Awaited<ReturnType<typeof getWorkspaceReminders>>;
