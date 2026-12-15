import { handleAssignmentFile } from "@/lib/assignments/files-service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleAssignmentFile(request);
}
