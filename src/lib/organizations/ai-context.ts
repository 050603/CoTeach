import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { isDatabaseConfigured, prisma } from "@/lib/db/client";
import { getRequestedAuthRole, isAuthConfigured, readAuthFromRequest, type AuthRole } from "@/lib/auth/session";
import { decodeProviderSecret } from "@/lib/security/provider-secret";
import {
  organizationAiSchema, organizationSecretContext, organizationAiLabels, storedSpeechSchema, supportsSpeechPitch,
  type OrganizationAiSection, type OrganizationAiSettings, type SpeechPreferences, type StoredOrganizationProvider,
} from "./ai-policy";

export class OrganizationAiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const teacherSelect = {
  id: true, role: true, status: true, sessionVersion: true, organizationSpeech: true,
  organization: { select: { id: true, name: true, version: true, aiSettings: true } },
} satisfies Prisma.UserSelect;
type Teacher = Prisma.UserGetPayload<{ select: typeof teacherSelect }>;

type OrganizationAi = {
  teacherId: string;
  organization: NonNullable<Teacher["organization"]>;
  settings: OrganizationAiSettings;
  speech: SpeechPreferences;
};
const contextKey = Symbol.for("openpbl.organization-ai");
const shared = globalThis as typeof globalThis & { [contextKey]?: AsyncLocalStorage<OrganizationAi | null> };
const scope = shared[contextKey] ??= new AsyncLocalStorage<OrganizationAi | null>();

export function getOrganizationAi() {
  return scope.getStore() ?? null;
}

/** Snapshot this server-owned setting when a teacher starts a new course. */
export function organizationDemoInteractionPolicy() {
  return getOrganizationAi()?.settings.demoMode ? 'single-best-page-v1' as const : undefined;
}

/** The durable routes have already authorized this template. Administrators
 * can generate for a teacher whose organization differs from their own. */
export async function templateGenerationPermissions(courseId: string) {
  const current = getOrganizationAi();
  if (current || !isDatabaseConfigured() || !isAuthConfigured()) return generationPermissions(current?.settings);
  const template = await prisma.classroomTemplate.findUnique({ where: { id: courseId },
    select: { owner: { select: { organization: { select: { aiSettings: true } } } } } });
  return generationPermissions(template?.owner.organization ? organizationAiSchema.parse(template.owner.organization.aiSettings) : undefined);
}

function generationPermissions(settings?: OrganizationAiSettings) {
  return { demoInteractionPolicy: settings?.demoMode ? 'single-best-page-v1' as const : undefined,
    whiteboardAllowed: settings?.whiteboardAllowed !== false && !settings?.demoMode };
}

export function organizationWhiteboardAllowed() {
  return generationPermissions(getOrganizationAi()?.settings).whiteboardAllowed;
}

function readTeacher(id: string, db: Pick<Prisma.TransactionClient, "user"> = prisma) {
  return db.user.findUnique({ where: { id }, select: teacherSelect });
}

function teacherOrganizationAi(teacher: Teacher | null): OrganizationAi | null {
  if (!teacher?.organization || teacher.role.toLowerCase() !== "teacher") return null;
  if (teacher.status.toLowerCase() !== "active") throw new OrganizationAiError(403, "该组织教师账号已停用。");
  const settings = organizationAiSchema.parse(teacher.organization.aiSettings);
  const speech = visibleSpeech(settings, teacher.organizationSpeech);
  return { teacherId: teacher.id, organization: teacher.organization, settings, speech };
}

function modelSpeech(tts: StoredOrganizationProvider | undefined, value: unknown): SpeechPreferences {
  if (!tts?.enabled) return {};
  const { data } = storedSpeechSchema.safeParse(value);
  if (!data || data.providerId !== tts.providerId || data.model !== tts.model) return {};
  const { voice, speed, pitch } = data;
  return { voice, speed, pitch };
}

function visibleSpeech(settings: OrganizationAiSettings, value: unknown): SpeechPreferences {
  const { tts } = settings.providers;
  const allowed = settings.speechPermissions;
  const { voice, speed, pitch } = modelSpeech(tts, value);
  return {
    ...(allowed.voice && voice != null ? { voice } : {}),
    ...(allowed.speed && speed != null ? { speed } : {}),
    ...(allowed.pitch && pitch != null && tts && supportsSpeechPitch(tts.providerId) ? { pitch } : {}),
  };
}

/** Workers resolve policy from their persisted actor at execution time. */
export async function withTeacherOrganizationAi<T>(teacherId: string | null | undefined, work: () => T, db: Pick<Prisma.TransactionClient, "user"> = prisma): Promise<Awaited<T>> {
  const current = getOrganizationAi();
  if (current && current.teacherId === teacherId) return await work();
  const teacher = teacherId && isDatabaseConfigured() ? await readTeacher(teacherId, db) : null;
  return await scope.run(teacherOrganizationAi(teacher), work);
}

/** Scope the entire handler so streams and deferred callbacks use the same authority. */
export function withOrganizationAiRequest<Args extends [Request, ...unknown[]]>(
  handler: (...args: Args) => Promise<Response>, role?: AuthRole,
) {
  return async (...args: Args): Promise<Response> => {
    const [request] = args;
    let value: OrganizationAi | null = null;
    if (isDatabaseConfigured() && isAuthConfigured()) {
      try {
        const requested = role ?? getRequestedAuthRole(request);
        const claims = await readAuthFromRequest(request, requested === "admin" ? "teacher" : requested);
        if (!claims?.sub) return unauthorized();
        if (claims.role === "teacher" || claims.role === "admin") {
          const account = await readTeacher(claims.sub);
          if (account?.role.toLowerCase() !== claims.role || account.status.toLowerCase() !== "active" || account.sessionVersion !== claims.sv) {
            return unauthorized();
          }
          value = teacherOrganizationAi(account);
        }
      } catch (error) {
        console.error("[organization-ai]", error instanceof z.ZodError ? error.name : error);
        return Response.json({ code: "ORGANIZATION_AI_UNAVAILABLE", message: "暂时无法读取组织 AI 设置。" }, { status: 503 });
      }
    }
    return scope.run(value, () => handler(...args));
  };
}

function unauthorized() {
  return Response.json({ code: "UNAUTHORIZED", message: "登录状态已失效，请重新登录。" },
    { status: 401, headers: { "Cache-Control": "private, no-store" } });
}

export function organizationAiSettingsLocked() {
  return Response.json({ code: "ORGANIZATION_AI_MANAGED", message: "组织 AI 服务由系统管理员统一配置。" },
    { status: 403, headers: { "Cache-Control": "private, no-store" } });
}

export function organizationCapabilityResponse(section: OrganizationAiSection) {
  const message = `组织未开放${organizationAiLabels[section]}。`;
  return Response.json({ success: false, code: "ORGANIZATION_CAPABILITY_DISABLED", error: message, message }, { status: 403 });
}

export function getOrganizationProvider(section: OrganizationAiSection) {
  const entry = getOrganizationAi()?.settings.providers[section];
  return entry?.enabled ? entry : undefined;
}

export function readOrganizationProviderKey(section: OrganizationAiSection, providerId: string) {
  const current = getOrganizationAi();
  const entry = getOrganizationProvider(section);
  if (!current || !entry?.encryptedKey || providerId !== entry.providerId) return "";
  return decodeProviderSecret(entry.encryptedKey, organizationSecretContext(current.organization.id, section, providerId));
}

export function organizationSpeechFor(providerId: string) {
  return getOrganizationProvider("tts")?.providerId === providerId ? getOrganizationAi()?.speech : undefined;
}

export async function saveOrganizationSpeech(preferences: SpeechPreferences) {
  const current = getOrganizationAi();
  const tts = getOrganizationProvider("tts");
  if (!current || !tts) throw new OrganizationAiError(403, "组织未开放语音合成。");
  const { id, version } = current.organization;
  return prisma.$transaction(async (tx) => {
    const [organization] = await tx.$queryRaw<Array<{ version: number }>>`
      SELECT "version" FROM "Organization" WHERE "id" = ${id} FOR SHARE
    `;
    if (organization?.version !== version) throw new OrganizationAiError(409, "组织设置已变更，请重新载入。");
    // Merge under the account lock so overlapping PATCH requests can update
    // different preferences without losing each other's changes.
    const [teacher] = await tx.$queryRaw<Array<{ organizationSpeech: Prisma.JsonValue | null }>>`
      SELECT "organizationSpeech" FROM "User"
      WHERE "id" = ${current.teacherId} AND "organizationId" = ${id}
        AND "role" IN ('TEACHER', 'teacher') AND "status" IN ('ACTIVE', 'active') FOR UPDATE
    `;
    if (!teacher) throw new OrganizationAiError(409, "组织归属已变更，请重新载入。");
    const next = { ...modelSpeech(tts, teacher.organizationSpeech), ...preferences, providerId: tts.providerId, model: tts.model };
    await tx.user.update({
      where: { id: current.teacherId },
      data: { organizationSpeech: next },
    });
    return visibleSpeech(current.settings, next);
  });
}
