import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { getTextbookOverview } from "@/lib/textbook/service";
import TextbookReader from "./textbook-reader";

export default async function TeacherTextbookPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, requestHeaders] = await Promise.all([params, headers()]);
  const auth = await authenticateRequest(new Request("http://localhost/teacher/textbooks", { headers: requestHeaders }), "teacher").catch(() => null);
  if (!auth || "response" in auth) return <TextbookReader key={id} />;
  const overview = await getTextbookOverview(id, auth.claims.sub).catch(() => undefined);
  return <TextbookReader key={`${auth.claims.sub}:${id}`} initial={overview} viewerId={auth.claims.sub} />;
}
