import { isAuthConfigured } from "@/lib/auth/session";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { prisma } from "@/lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!isAuthConfigured()) return Response.json({ user: null, configured: false }, { headers });
  const auth = await authenticateRequest(req);
  if ("response" in auth) return auth.response;
  const account = auth.claims.role === "teacher" && auth.claims.sub
    ? await prisma.user.findUnique({ where: { id: auth.claims.sub }, select: { organization: { select: { id: true, name: true } } } })
    : null;
  return Response.json({ user: auth.claims, configured: true, organization: account?.organization ?? null }, { headers });
}
