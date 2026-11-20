import type { Prisma } from "@prisma/client";
import { isTeacherRole } from "@/lib/auth/roles";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { canAccessLegacyCourse, type PlatformDb } from "./access";

export const LIBRARY_ACTIVE_STATUSES = ["ACTIVE", "active"];
export const LIBRARY_PUBLISHED_STATUSES = ["PUBLISHED", "published"];

export const openedCourseLibraryVersion = {
  status: { in: LIBRARY_PUBLISHED_STATUSES },
  librarySharedAt: { not: null },
  template: { status: { in: LIBRARY_ACTIVE_STATUSES } },
} satisfies Prisma.ClassroomTemplateVersionWhereInput;

export type CourseLibraryAssets = {
  classrooms: string[];
  media: string[];
  uploads: string[];
};

/** Grants cover a published version and the exact assets recorded when it was opened. */
export async function canReadCourseLibraryAsset(
  claims: AuthClaims,
  kind: keyof CourseLibraryAssets,
  value: string,
  db: PlatformDb = prisma,
): Promise<boolean> {
  if (!claims.sub) return false;
  const teacher = isTeacherRole(claims.role);
  const asset = { libraryAssets: { path: [kind], array_contains: [value] } };
  if (teacher && await db.classroomTemplateVersion.findFirst({
    where: { ...asset, OR: [openedCourseLibraryVersion, {
      status: { in: LIBRARY_PUBLISHED_STATUSES },
      libraryEntries: { some: { teacherId: claims.sub } },
    }] },
    select: { id: true },
  })) return true;

  const instanceScope = {
    libraryReuse: true,
    ...(teacher ? { activity: { chapter: { offering: { teachers: { some: { userId: claims.sub } } } } } }
      : { participations: { some: { enrollment: { userId: claims.sub } } } }),
  } satisfies Prisma.ClassroomInstanceWhereInput;
  const instances = await db.classroomInstance.findMany({
    where: { ...instanceScope, templateVersion: asset },
    select: { id: true },
  });
  for (const instance of instances) {
    if (await canAccessLegacyCourse(claims, instance.id, "read", db)) return true;
  }
  return false;
}
