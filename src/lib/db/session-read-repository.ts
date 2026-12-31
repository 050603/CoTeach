// Read projection boundary shared by HTTP and the optional read-only worker.
import type { Prisma } from "@prisma/client";
import { mapWithConcurrencySettledOnError } from "@openmaic/lib/utils/concurrency";
import { prisma } from "./client";
import { loadInstanceCourse, type CourseReadScope } from "./v2-course-projection";
import { loadPblTemplateCourse } from "@/lib/platform/pbl-template-read";
import { initialSessionState, type SessionState } from "@/lib/session/actions";
import type { Course } from "@/lib/session/types";

export async function loadCourse(courseId: string, db: Prisma.TransactionClient = prisma, readScope?: CourseReadScope): Promise<Course | undefined> {
  const course = await loadInstanceCourse(courseId, db, readScope);
  // Student authorization covers a classroom only. It cannot be transferred
  // to a template with a matching id if the classroom disappears mid-read.
  if (course || readScope?.studentId) return course;
  return await loadPblTemplateCourse(courseId, db) ?? undefined;
}
export function stateFor(courses: Course[]): SessionState { return { ...initialSessionState(), courses, hydrated: true, updatedAt: new Date().toISOString() }; }
export async function loadSessionState(ownerId?: string): Promise<SessionState> {
  const [templates, instances] = await Promise.all([
    prisma.classroomTemplate.findMany({ where: { ...(ownerId ? { ownerId } : {}), status: { notIn: ["ARCHIVED", "archived", "DELETED", "deleted"] } }, select: { id: true } }),
    prisma.classroomInstance.findMany({ where: ownerId ? { activity: { chapter: { offering: { teachers: { some: { userId: ownerId } } } } } } : {}, select: { id: true } }),
  ]);
  const courses = await mapWithConcurrencySettledOnError([...templates, ...instances], 4, t => loadCourse(t.id));
  return stateFor(courses.filter((c): c is Course => Boolean(c)));
}
