import { isAuthConfigured } from "@/lib/auth/session";
import { authenticateRequest } from "@/lib/auth/request-guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!isAuthConfigured()) return Response.json({ user: null, configured: false }, { headers });
  const auth = await authenticateRequest(req);
  if ("response" in auth) return auth.response;
  return Response.json({ user: auth.claims, configured: true }, { headers });
}
