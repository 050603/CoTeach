import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { readCourseLibraryCards } from "@/lib/platform/course-library";
import CourseLibrary from "./course-library";

export default async function TeacherTemplatesPage({ searchParams }: { searchParams: Promise<{ scope?: string | string[] }> }) {
  const [query, requestHeaders] = await Promise.all([searchParams, headers()]);
  const value = Array.isArray(query.scope) ? query.scope[0] : query.scope;
  const scope = value === "site" || value === "manage" ? value : "mine";
  const auth = await authenticateRequest(new Request("http://localhost/teacher/templates", { headers: requestHeaders }), "teacher").catch(() => null);
  if (!auth || "response" in auth) return <CourseLibrary key={scope} serverScope={scope} />;
  const key = `${auth.claims.sub}:${scope}`;
  const admin = auth.claims.role === "admin";
  const initialLibrary = await readCourseLibraryCards(auth.claims, scope).catch(() => undefined);
  return <CourseLibrary key={key} serverScope={scope} initialLibrary={initialLibrary} admin={admin} />;
}
