import { isAuthConfigured } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/client";
import { requireSameOrigin } from "@/lib/auth/request-guards";
import { TeacherRegistrationSchema } from "@/lib/auth/teacher-registration";
import { applicationRateLimit, createTeacherApplication, applicationErrorResponse, readTeacherApplicationBody, teacherApplicationHeaders } from "@/lib/auth/teacher-applications";
import { listRegistrationOrganizations } from "@/lib/organizations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  if (!isDatabaseConfigured() || !isAuthConfigured()) {
    return Response.json({ available: false, message: "账号服务尚未配置" }, { status: 503, headers: teacherApplicationHeaders });
  }
  try {
    return Response.json({ available: true, mode: "application", organizations: await listRegistrationOrganizations() }, { headers: teacherApplicationHeaders });
  } catch (error) {
    return applicationErrorResponse(error);
  }
}
export async function POST(request: Request) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  if (!isDatabaseConfigured() || !isAuthConfigured()) return Response.json({ message: "账号服务尚未配置" }, { status: 503, headers: teacherApplicationHeaders });
  const limited = await applicationRateLimit(request, "teacher-register"); if (limited) return limited;
  try {
    const parsed = TeacherRegistrationSchema.safeParse(await readTeacherApplicationBody(request));
    if (!parsed.success) return Response.json({
      code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "请检查申请资料",
    }, { status: 400, headers: teacherApplicationHeaders });
    if (parsed.data.joinKey) {
      const keyLimited = await applicationRateLimit(request, "teacher-register-key");
      if (keyLimited) return keyLimited;
    }
    const application = await createTeacherApplication(parsed.data);
    const message = application.status === "APPROVED" ? "加入成功，可以登录教师端" : "申请已提交，请等待管理员审核";
    return Response.json({ application, message }, { status: 201, headers: teacherApplicationHeaders });
  } catch (error) {
    return applicationErrorResponse(error);
  }
}
