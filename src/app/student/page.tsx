import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { listStudentCourseCards } from "@/lib/platform/repository";
import StudentCourseList from "./student-course-list";

export default async function StudentEntryPage({ searchParams }: { searchParams: Promise<{ all?: string | string[] }> }) {
  const request = new Request("http://localhost/student", { headers: await headers() });
  const auth = await authenticateRequest(request, "student").catch(() => null);
  if (!auth || "response" in auth) return <StudentCourseList />;
  const all = (await searchParams).all;
  const showAll = (Array.isArray(all) ? all[0] : all) === "1";
  const result = await listStudentCourseCards(auth.claims, !showAll).catch(() => null);
  if (result?.redirectOfferingId) redirect(`/student/courses/${encodeURIComponent(result.redirectOfferingId)}`);
  return <StudentCourseList key={`${auth.claims.sub}:${showAll}`} initialCards={result?.cards} />;
}
