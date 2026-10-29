import { authenticateRequest } from "@/lib/auth/request-guards";
import { listTeacherApplications, applicationErrorResponse } from "@/lib/auth/teacher-applications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await authenticateRequest(request, "admin"); if ("response" in auth) return auth.response;
  try { return Response.json({ applications: await listTeacherApplications(auth.claims, new URL(request.url).searchParams.get("status") ?? "PENDING") }, { headers: { "Cache-Control": "private, no-store" } }); }
  catch (error) { return applicationErrorResponse(error); }
}
