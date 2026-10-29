import { z } from "zod";
import { isAuthConfigured, signTeacherToken, TEACHER_COOKIE_NAME, getAuthCookieOptions } from "@/lib/auth/session";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { verifyPassword, hashPassword, passwordNeedsRehash } from "@/lib/auth/password";
import { requireSameOrigin } from "@/lib/auth/request-guards";
import { checkDistributedRateLimit, resetDistributedRateLimit } from "@/lib/auth/distributed-rate-limit";
import { getClientIp, rateLimitedResponse } from "@/lib/auth/rate-limit";
import { jsonError } from "@/lib/platform/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256) });

export async function POST(request: Request) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  if (!isAuthConfigured() || !isDatabaseConfigured()) return jsonError(request, "AUTH_UNAVAILABLE", "账号服务尚未配置", 503);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(request, "INVALID_INPUT", "请输入用户名和密码", 400);
  const limitKey = `${getClientIp(request)}:${parsed.data.username.normalize("NFKC").trim().toLocaleLowerCase("en-US")}`;
  const limit = await checkDistributedRateLimit({ namespace: "teacher-login", key: limitKey, limit: 10, windowSeconds: 60 });
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterMs);
  const user = await prisma.user.findUnique({ where: { usernameKey: parsed.data.username.normalize("NFKC").trim().toLocaleLowerCase("en-US") } });
  if (!user || !["teacher", "admin"].includes(user.role.toLowerCase()) || !(await verifyPassword(parsed.data.password, user.passwordHash))) return jsonError(request, "INVALID_CREDENTIALS", "用户名或密码错误", 401);
  await resetDistributedRateLimit("teacher-login", limitKey);
  if (user.status.toUpperCase() === "PENDING") return jsonError(request, "TEACHER_PENDING", "注册申请正在审核，请耐心等待", 403);
  if (user.status.toUpperCase() === "REJECTED") return jsonError(request, "TEACHER_REJECTED", "注册申请未通过，请查看原因并修改后重新提交", 403);
  if (user.status.toUpperCase() !== "ACTIVE") return jsonError(request, "ACCOUNT_DISABLED", "账号已停用，请联系管理员", 403);
  const upgradedHash = passwordNeedsRehash(user.passwordHash) ? await hashPassword(parsed.data.password) : undefined;
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), ...(upgradedHash ? { passwordHash: upgradedHash } : {}) } });
  const signed = await signTeacherToken({ role: user.role.toLowerCase() as "teacher" | "admin", teacherId: user.id, username: user.username, displayName: user.displayName, sessionVersion: user.sessionVersion });
  const cookie = getAuthCookieOptions(signed.maxAge);
  const cookieValue = `${TEACHER_COOKIE_NAME}=${encodeURIComponent(signed.token)}; Path=${cookie.path}; Max-Age=${cookie.maxAge}; HttpOnly; SameSite=${cookie.sameSite}${cookie.secure ? "; Secure" : ""}`;
  return Response.json({ user: { id: user.id, username: user.username, displayName: user.displayName, role: user.role.toLowerCase() } }, { headers: { "Set-Cookie": cookieValue, "Cache-Control": "no-store" } });
}
