import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { listStudentOfferings } from "@/lib/platform/repository";
import StudentCourseDetail from "./student-course-detail";

export default async function StudentCoursePage({ params }: { params: Promise<{ offeringId: string }> }) {
  const { offeringId } = await params;
  const request = new Request("http://localhost/student/courses", { headers: await headers() });
  const auth = await authenticateRequest(request, "student").catch(() => null);
  if (!auth || "response" in auth || auth.claims.role !== "student") return <StudentCourseDetail key={offeringId} />;
  const courses = await listStudentOfferings(auth.claims, offeringId).catch(() => null);
  return <StudentCourseDetail key={`${auth.claims.sub}:${offeringId}`} initial={courses ? {
    course: courses[0] ?? null, viewer: { id: auth.claims.sub!, displayName: auth.claims.studentName },
  } : undefined} />;
}
