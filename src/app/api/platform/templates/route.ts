import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { createPrivateTemplate, listPrivateTemplates, PlatformError } from "@/lib/platform/repository";
import { jsonError } from "@/lib/platform/http";
import { listAddedCourses, listAddedTeachingTemplates, listOpenedCourses, readCourseLibraryCards, listTeachingTemplatePicker } from "@/lib/platform/course-library";
import { isAdminRole } from "@/lib/auth/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  const search = new URL(request.url).searchParams;
  const scope = search.get("scope");
  const cards = search.get("view") === "cards";
  const headers = { "Cache-Control": "private, no-store" };
  if (scope === "manage" && !isAdminRole(auth.claims.role)) return jsonError(request, "FORBIDDEN", "只有管理员可以管理全站课程。", 403);
  try {
    if (search.get("view") === "picker") return Response.json({ templates: await listTeachingTemplatePicker(auth.claims) }, { headers });
    if (cards && (scope === "mine" || scope === "site" || scope === "manage")) {
      return Response.json(await readCourseLibraryCards(auth.claims, scope), { headers });
    }
    if (scope === "site") return Response.json({ sharedCourses: await listOpenedCourses(auth.claims.sub!) }, { headers });
    if (scope === "mine") {
      const [templates, sharedCourses] = await Promise.all([listPrivateTemplates(auth.claims, "mine"), listAddedCourses(auth.claims.sub!)]);
      return Response.json({ templates, sharedCourses }, { headers });
    }
    if (scope === "manage") return Response.json({ templates: await listPrivateTemplates(auth.claims) }, { headers });
    const [templates, added] = await Promise.all([listPrivateTemplates(auth.claims), listAddedTeachingTemplates(auth.claims.sub!)]);
    const addedIds = new Set(added.map((template) => template.id));
    return Response.json({ templates: [...templates.filter((template) => !addedIds.has(template.id)), ...added] }, { headers });
  } catch (error) {
    if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status);
    console.error("[course-library] Cannot list courses", error instanceof Error ? error.name : "unknown");
    return jsonError(request, "COURSE_LIBRARY_UNAVAILABLE", "暂时无法读取课程库，请重试。", 503);
  }
}

const schema = z.object({ title: z.string().trim().min(1).max(160), description: z.string().max(20_000).optional(), snapshot: z.unknown(), mediaRefs: z.unknown().optional() });

export async function POST(request: Request) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher"); if ("response" in auth) return auth.response;
  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  try {
    if (parsed.success) return Response.json(await createPrivateTemplate(auth.claims, parsed.data), { status: 201 });
    return jsonError(request, "INVALID_INPUT", "模板信息无效", 400);
  } catch (error) { if (error instanceof PlatformError) return jsonError(request, error.code, error.message, error.status); return jsonError(request, "TEMPLATE_CREATE_FAILED", "无法创建模板", 503); }
}
