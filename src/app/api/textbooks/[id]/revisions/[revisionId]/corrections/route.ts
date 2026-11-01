import { submitRevision, type RevisionRouteContext } from "@/lib/textbook/revision-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 1800;
export async function POST(request: Request, context: RevisionRouteContext) { return submitRevision(request, context, "corrections"); }
