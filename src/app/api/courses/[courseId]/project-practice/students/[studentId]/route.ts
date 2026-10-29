import { getProjectPracticeStudentDetail } from "@/lib/project-practice/practice-read-service";
import { withHttpMetrics } from "@/lib/observability/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = withHttpMetrics("GET", "/api/courses/:courseId/project-practice/students/:studentId",
  async (request: Request, context: { params: Promise<{ courseId: string; studentId: string }> }) => {
    const { courseId, studentId } = await context.params;
    return getProjectPracticeStudentDetail(request, courseId, studentId);
  });
