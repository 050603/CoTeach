import { exportAssignmentFiles } from "@/lib/assignments/export";
import { assignmentRoute } from "@/lib/assignments/http";

export const runtime = "nodejs";
export const GET = assignmentRoute("teacher", exportAssignmentFiles);
