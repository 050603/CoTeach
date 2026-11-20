import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import {
  organizationErrorResponse, organizationResponseHeaders, organizationUpdateSchema, readOrganization, updateOrganization,
} from "@/lib/organizations/service";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;
  const search = new URL(request.url).searchParams;
  const page = Number(search.get("page") || "1");
  const query = search.get("q")?.trim() || "";
  if (!Number.isSafeInteger(page) || page < 1 || page > 100_000 || query.length > 100) {
    return Response.json({ message: "页码或搜索条件无效。" }, { status: 400 });
  }
  try {
    return Response.json({ organization: await readOrganization((await params).id, page, query) }, { headers: organizationResponseHeaders });
  } catch (error) {
    return organizationErrorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;
  const parsed = organizationUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const keyIssue = parsed.error.issues.find(({ path }) => path[0] === "joinKey");
    return Response.json({ message: keyIssue?.message || "请检查组织设置。" }, { status: 400, headers: organizationResponseHeaders });
  }
  try {
    return Response.json(await updateOrganization((await params).id, parsed.data), { headers: organizationResponseHeaders });
  } catch (error) {
    return organizationErrorResponse(error);
  }
}
