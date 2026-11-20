import { requireSameOrigin } from "@/lib/auth/request-guards";
import { isAuthConfigured } from "@/lib/auth/session";
import {
  applicationErrorResponse, applicationRateLimit, isTeacherUsernameAvailable, readTeacherApplicationBody, teacherApplicationHeaders,
} from "@/lib/auth/teacher-applications";
import { TeacherRegistrationCheckSchema } from "@/lib/auth/teacher-registration";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { resolveOrganizationRegistration } from "@/lib/organizations/service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  if (!isDatabaseConfigured() || !isAuthConfigured()) {
    return Response.json({ message: "账号服务尚未配置" }, { status: 503, headers: teacherApplicationHeaders });
  }
  const limited = await applicationRateLimit(request, "teacher-register-check");
  if (limited) return limited;
  try {
    const parsed = TeacherRegistrationCheckSchema.safeParse(await readTeacherApplicationBody(request));
    if (!parsed.success) return Response.json({
      code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "请核对输入",
    }, { status: 400, headers: teacherApplicationHeaders });
    const input = parsed.data;
    if (input.action === "username") {
      return Response.json({ available: await isTeacherUsernameAvailable(input.username) }, { headers: teacherApplicationHeaders });
    }
    if (input.joinKey) {
      const keyLimited = await applicationRateLimit(request, "teacher-register-key");
      if (keyLimited) return keyLimited;
    }
    await prisma.$transaction((tx) => resolveOrganizationRegistration(tx, input.organizationId, input.joinKey));
    return Response.json({ ok: true }, { headers: teacherApplicationHeaders });
  } catch (error) {
    return applicationErrorResponse(error);
  }
}
