import { authenticateRequest } from "@/lib/auth/request-guards";
import { listStudentCourseCards, listStudentOfferings, PlatformError } from "@/lib/platform/repository";
import { jsonError } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authenticateRequest(request, "student");
  if ("response" in auth) return auth.response;
  try {
    const params = new URL(request.url).searchParams;
    const offeringId = params.get("offeringId");
    const view = params.get("view");
    let courses;
    if (offeringId === null && (view === "entry" || view === "cards")) {
      const result = await listStudentCourseCards(auth.claims, view === "entry");
      courses = result.redirectOfferingId ? [{ id: result.redirectOfferingId }] : result.cards;
    } else {
      courses = await listStudentOfferings(auth.claims, offeringId ?? undefined);
    }
    return Response.json(
      {
        courses,
        viewer: { id: auth.claims.sub, displayName: auth.claims.studentName },
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    return jsonError(request, "COURSES_UNAVAILABLE", "无法加载课程", 503);
  }
}
