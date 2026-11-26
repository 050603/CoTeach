import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { listTextbookCards } from "@/lib/textbook/service";
import TextbookLibrary from "./textbook-library";

export default async function TeacherTextbooksPage() {
  const auth = await authenticateRequest(new Request("http://localhost/teacher/textbooks", { headers: await headers() }), "teacher").catch(() => null);
  // The authenticated client handles session expiry and offers the ordinary retry action.
  if (!auth || "response" in auth) return <TextbookLibrary />;
  const admin = auth.claims.role === "admin";
  const shelf = await listTextbookCards({ includeArchived: true }).catch(() => null);
  return <TextbookLibrary key={auth.claims.sub} initialItems={shelf?.textbooks} admin={admin} />;
}
