import { authenticateRequest } from "@/lib/auth/request-guards";
import { listTeacherApplications, applicationErrorResponse } from "@/lib/auth/teacher-applications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await authenticateRequest(request, "admin"); if ("response" in auth) return auth.response;
  const params = new URL(request.url).searchParams;
  try { return Response.json(await listTeacherApplications(auth.claims, params.get("status") ?? "PENDING", params.get("organizationId") || undefined), { headers: { "Cache-Control": "private, no-store" } }); }
  catch (error) { return applicationErrorResponse(error); }
}
