import { getProjectPracticeSummary } from "@/lib/project-practice/practice-read-service";
import { withHttpMetrics } from "@/lib/observability/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = withHttpMetrics("GET", "/api/courses/:courseId/project-practice/summary",
  async (request: Request, context: { params: Promise<{ courseId: string }> }) => {
    const { courseId } = await context.params;
    return getProjectPracticeSummary(request, courseId);
  });
