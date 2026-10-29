import { isAuthConfigured } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/client";
import { requireSameOrigin } from "@/lib/auth/request-guards";
import { TeacherRegistrationSchema } from "@/lib/auth/teacher-registration";
import { applicationRateLimit, createTeacherApplication, applicationErrorResponse } from "@/lib/auth/teacher-applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const available = isDatabaseConfigured() && isAuthConfigured();
  return Response.json({ available, mode: "application", ...(available ? {} : { message: "账号服务尚未配置" }) }, { status: available ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: Request) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  if (!isDatabaseConfigured() || !isAuthConfigured()) return Response.json({ message: "账号服务尚未配置" }, { status: 503 });
  const limited = await applicationRateLimit(request, "teacher-register"); if (limited) return limited;
  const parsed = TeacherRegistrationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "请检查申请资料" }, { status: 400 });
  try { return Response.json({ application: await createTeacherApplication(parsed.data), message: "申请已提交，请等待管理员审核" }, { status: 201, headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return applicationErrorResponse(error); }
}
