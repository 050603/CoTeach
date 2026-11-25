import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { hashPassword, verifyPassword } from "./password";
import { TeacherApplicationDetailsSchema, type TeacherRegistrationInput } from "./teacher-registration";
import type { AuthClaims } from "./session";
import { checkDistributedRateLimit } from "./distributed-rate-limit";
import { getClientIp, rateLimitedResponse } from "./rate-limit";
import { checkOrganizationRegistration, confirmOrganizationRegistration, OrganizationError } from "@/lib/organizations/service";

export class TeacherApplicationError extends Error {
  constructor(public code: string, message: string, public status: number) { super(message); }
}

export const ApplicationCredentialsSchema = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256) });
export const ApplicationResubmitSchema = ApplicationCredentialsSchema.extend({
  ...TeacherApplicationDetailsSchema.shape, version: z.number().int().positive(),
});
export const ApplicationReviewSchema = z.object({ version: z.number().int().positive(), decision: z.enum(["APPROVED", "REJECTED"]), reason: z.string().trim().max(2000).optional() })
  .refine(value => value.decision !== "REJECTED" || !!value.reason, { message: "请填写拒绝原因", path: ["reason"] });

const include = {
  user: { select: { username: true, organization: { select: { id: true, name: true } } } },
  history: { include: { reviewer: { select: { displayName: true } } }, orderBy: { reviewedAt: "desc" as const } },
};
type Application = Prisma.TeacherApplicationGetPayload<{ include: typeof include }>;
function project(application: Application) {
  return {
    id: application.id, username: application.user.username, displayName: application.displayName,
    school: application.school, contact: application.contact, status: application.status, version: application.version,
    organization: application.user.organization,
    reason: application.reason, createdAt: application.createdAt, updatedAt: application.updatedAt,
    history: application.history.map(review => ({ version: review.version, status: review.status, reason: review.reason,
      displayName: review.displayName, school: review.school, contact: review.contact,
      reviewedAt: review.reviewedAt, reviewerName: review.reviewer.displayName })),
  };
}

function applicationUsernameKey(value: string) { return value.normalize("NFKC").trim().toLocaleLowerCase("en-US"); }

const applicationLimits = {
  "teacher-register": 60,
  "teacher-register-check": 120,
  "teacher-register-key": 120,
  "teacher-application": 300,
};

export const teacherApplicationHeaders = { "Cache-Control": "private, no-store" };

export async function applicationRateLimit(request: Request, namespace: keyof typeof applicationLimits, username?: string) {
  const ip = getClientIp(request);
  const ipLimit = await checkDistributedRateLimit({ namespace: `${namespace}-ip`, key: ip, limit: applicationLimits[namespace], windowSeconds: 600 });
  if (!ipLimit.allowed) return rateLimitedResponse(ipLimit.retryAfterMs);
  if (username) {
    const accountLimit = await checkDistributedRateLimit({ namespace, key: `${ip}:${applicationUsernameKey(username)}`, limit: 10, windowSeconds: 600 });
    if (!accountLimit.allowed) return rateLimitedResponse(accountLimit.retryAfterMs);
  }
  return null;
}

const maxApplicationBodyBytes = 16 * 1024;
export async function readTeacherApplicationBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new TeacherApplicationError("INVALID_INPUT", "请提交有效的资料", 400);
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxApplicationBodyBytes) {
        void reader.cancel().catch(() => undefined);
        throw new TeacherApplicationError("REQUEST_TOO_LARGE", "提交的资料过长，请核对后重试", 413);
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    if (error instanceof TeacherApplicationError) throw error;
    throw new TeacherApplicationError("INVALID_INPUT", "请提交有效的资料", 400);
  } finally {
    reader.releaseLock();
  }
}

export async function isTeacherUsernameAvailable(username: string) {
  const user = await prisma.user.findUnique({ where: { usernameKey: applicationUsernameKey(username) }, select: { id: true } });
  return user === null;
}

export async function createTeacherApplication(input: TeacherRegistrationInput) {
  const verifiedHash = input.joinKey ? await checkOrganizationRegistration(input.organizationId, input.joinKey) : null;
  const passwordHash = await hashPassword(input.password);
  return prisma.$transaction(async tx => {
    const verified = await confirmOrganizationRegistration(tx, input.organizationId, verifiedHash);
    const [user] = await tx.user.createManyAndReturn({
      data: { username: input.username, usernameKey: applicationUsernameKey(input.username), displayName: input.displayName,
        passwordHash, role: "TEACHER", status: verified ? "ACTIVE" : "PENDING", organizationId: input.organizationId },
      skipDuplicates: true, select: { id: true },
    });
    if (!user) throw new TeacherApplicationError("USERNAME_TAKEN", "该账号已被使用，请换一个。", 409);
    return project(await tx.teacherApplication.create({
      data: { userId: user.id, displayName: input.displayName, school: input.school, contact: input.contact, status: verified ? "APPROVED" : "PENDING" },
      include,
    }));
  });
}

async function applicant(input: z.infer<typeof ApplicationCredentialsSchema>) {
  const user = await prisma.user.findUnique({ where: { usernameKey: applicationUsernameKey(input.username) }, include: { teacherApplication: true } });
  if (!user || user.role.toUpperCase() !== "TEACHER" || !user.teacherApplication || !(await verifyPassword(input.password, user.passwordHash))) {
    throw new TeacherApplicationError("INVALID_CREDENTIALS", "账号或密码错误，或没有注册申请", 401);
  }
  return user;
}

export async function readTeacherApplication(input: z.infer<typeof ApplicationCredentialsSchema>) {
  const user = await applicant(input);
  return project(await prisma.teacherApplication.findUniqueOrThrow({ where: { userId: user.id }, include }));
}

export async function resubmitTeacherApplication(input: z.infer<typeof ApplicationResubmitSchema>) {
  const user = await applicant(input);
  return prisma.$transaction(async tx => {
    const updated = await tx.teacherApplication.updateMany({ where: { userId: user.id, version: input.version, status: "REJECTED" },
      data: { displayName: input.displayName, school: input.school, contact: input.contact, status: "PENDING", reason: null, version: { increment: 1 } } });
    if (updated.count !== 1) throw new TeacherApplicationError("APPLICATION_CONFLICT", "申请状态已变化，请重新查询", 409);
    const account = await tx.user.updateMany({ where: { id: user.id, role: { in: ["TEACHER", "teacher"] }, status: { in: ["REJECTED", "rejected"] } }, data: { displayName: input.displayName, status: "PENDING", sessionVersion: { increment: 1 } } });
    if (account.count !== 1) throw new TeacherApplicationError("APPLICATION_CONFLICT", "账号状态已经变化，请联系管理员", 409);
    return project(await tx.teacherApplication.findUniqueOrThrow({ where: { userId: user.id }, include }));
  });
}

async function requireAdministrator(claims: AuthClaims) {
  const user = claims.sub ? await prisma.user.findUnique({ where: { id: claims.sub } }) : null;
  if (!user || claims.role !== "admin" || user.role.toUpperCase() !== "ADMIN" || user.status.toUpperCase() !== "ACTIVE" || user.sessionVersion !== claims.sv) throw new TeacherApplicationError("FORBIDDEN", "仅管理员可以审核教师注册", 403);
  return user;
}

export async function listTeacherApplications(claims: AuthClaims, status: string, organizationId?: string) {
  await requireAdministrator(claims);
  if (!["PENDING", "APPROVED", "REJECTED"].includes(status)) throw new TeacherApplicationError("INVALID_INPUT", "审核状态无效", 400);
  const organization = organizationId
    ? await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true, name: true } })
    : null;
  if (organizationId && !organization) throw new TeacherApplicationError("NOT_FOUND", "组织不存在", 404);
  const applications = await prisma.teacherApplication.findMany({
    where: { status, ...(organizationId ? { user: { organizationId } } : {}) }, include, orderBy: { updatedAt: "desc" },
  });
  return { applications: applications.map(project), organization };
}

export async function reviewTeacherApplication(claims: AuthClaims, id: string, input: z.infer<typeof ApplicationReviewSchema>) {
  const admin = await requireAdministrator(claims);
  return prisma.$transaction(async tx => {
    const application = await tx.teacherApplication.findUnique({ where: { id }, include: { user: { select: { role: true, status: true } } } });
    if (!application) throw new TeacherApplicationError("NOT_FOUND", "注册申请不存在", 404);
    if (application.version !== input.version || application.status !== "PENDING") throw new TeacherApplicationError("APPLICATION_CONFLICT", "申请已经处理或有新版本，请刷新后再审核", 409);
    if (application.user.role.toUpperCase() !== "TEACHER") throw new TeacherApplicationError("APPLICATION_CONFLICT", "该账号身份已经变化，不能审核此申请", 409);
    const result = await tx.teacherApplication.updateMany({ where: { id, version: input.version, status: "PENDING" }, data: { status: input.decision, reason: input.decision === "REJECTED" ? input.reason : null } });
    if (result.count !== 1) throw new TeacherApplicationError("APPLICATION_CONFLICT", "申请已经处理或有新版本，请刷新后再审核", 409);
    await tx.teacherApplicationReview.create({ data: { applicationId: id, version: input.version, status: input.decision, reason: input.decision === "REJECTED" ? input.reason : null,
      displayName: application.displayName, school: application.school, contact: application.contact, reviewedById: admin.id } });
    const account = await tx.user.updateMany({ where: { id: application.userId, role: { in: ["TEACHER", "teacher"] }, status: { in: ["PENDING", "pending"] } }, data: { status: input.decision === "APPROVED" ? "ACTIVE" : "REJECTED", sessionVersion: { increment: 1 } } });
    if (account.count !== 1) throw new TeacherApplicationError("APPLICATION_CONFLICT", "账号状态已经变化，请刷新后再审核", 409);
    return project(await tx.teacherApplication.findUniqueOrThrow({ where: { id }, include }));
  });
}

export function applicationErrorResponse(error: unknown) {
  if (error instanceof TeacherApplicationError || error instanceof OrganizationError) return Response.json({ code: error.code, message: error.message }, { status: error.status, headers: teacherApplicationHeaders });
  console.error("[teacher-applications]", error);
  return Response.json({ code: "APPLICATION_UNAVAILABLE", message: "账号服务暂时不可用，请稍后重试" }, { status: 503, headers: teacherApplicationHeaders });
}
