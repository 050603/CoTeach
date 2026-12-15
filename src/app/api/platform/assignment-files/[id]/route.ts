import { handleAssignmentFile } from "@/lib/assignments/files-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function serve(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAssignmentFile(request, (await context.params).id);
}

export { serve as GET, serve as HEAD, serve as POST };
