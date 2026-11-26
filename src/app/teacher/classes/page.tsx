import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { listTeacherOfferingCards } from "@/lib/platform/repository";
import ClassLibrary from "./class-library";

export default async function TeacherClassesPage() {
  const request = new Request("http://localhost/teacher/classes", { headers: await headers() });
  const auth = await authenticateRequest(request, "teacher").catch(() => null);
  if (!auth || "response" in auth) return <ClassLibrary />;
  const initialOfferings = await listTeacherOfferingCards(auth.claims).catch(() => undefined);
  return <ClassLibrary initialOfferings={initialOfferings} admin={auth.claims.role === "admin"} />;
}
