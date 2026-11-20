import { isAuthConfigured } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/client";
import { requireSameOrigin } from "@/lib/auth/request-guards";
import { ApplicationCredentialsSchema, ApplicationResubmitSchema, applicationRateLimit, readTeacherApplication, resubmitTeacherApplication, applicationErrorResponse, readTeacherApplicationBody, teacherApplicationHeaders } from "@/lib/auth/teacher-applications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handle(request: Request, resubmit: boolean) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  if (!isAuthConfigured() || !isDatabaseConfigured()) return Response.json({ message: "账号服务尚未配置" }, { status: 503, headers: teacherApplicationHeaders });
  try {
    const body = await readTeacherApplicationBody(request);
    const credentials = ApplicationCredentialsSchema.safeParse(body);
    if (!credentials.success) return Response.json({ code: "INVALID_INPUT", message: "请输入账号和密码" }, { status: 400, headers: teacherApplicationHeaders });
    const limited = await applicationRateLimit(request, "teacher-application", credentials.data.username); if (limited) return limited;
    if (resubmit) {
      const parsed = ApplicationResubmitSchema.safeParse(body);
      if (!parsed.success) return Response.json({
        code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "请检查姓名、学校和联系方式",
      }, { status: 400, headers: teacherApplicationHeaders });
      return Response.json({ application: await resubmitTeacherApplication(parsed.data) }, { headers: teacherApplicationHeaders });
    }
    return Response.json({ application: await readTeacherApplication(credentials.data) }, { headers: teacherApplicationHeaders });
  } catch (error) { return applicationErrorResponse(error); }
}
export async function POST(request: Request) { return handle(request, false); }
export async function PATCH(request: Request) { return handle(request, true); }
