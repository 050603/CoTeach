import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import {
  createOrganization, listOrganizations, organizationDetailsSchema, organizationErrorResponse, organizationResponseHeaders,
} from "@/lib/organizations/service";

export async function GET(request: Request) {
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;
  try {
    return Response.json({ organizations: await listOrganizations() }, { headers: organizationResponseHeaders });
  } catch (error) {
    return organizationErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;
  const parsed = organizationDetailsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ message: parsed.error.issues[0]?.message ?? "请检查组织信息。" }, { status: 400 });
  try {
    return Response.json({ organization: await createOrganization(parsed.data) }, { status: 201, headers: organizationResponseHeaders });
  } catch (error) {
    return organizationErrorResponse(error);
  }
}
