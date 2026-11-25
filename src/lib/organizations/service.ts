import { createHash, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { hashCredential, verifyPassword } from "@/lib/auth/password";
import { organizationJoinKeySchema } from "@/lib/auth/teacher-registration";
import { decodeProviderSecret, encodeProviderSecret } from "@/lib/security/provider-secret";
import type { AiConfigTransfer } from "@/lib/teacher/ai-config-transfer";
import { validateUrlForSSRF } from "@openmaic/lib/server/ssrf-guard";
import { VOXCPM_AUTO_VOICE_ID } from "@openmaic/lib/audio/voxcpm";
import { ensureServerProviderConfigInitialized, isServerTTSProviderDisabled } from "@openmaic/lib/server/provider-config";
import {
  organizationConnectionModel, organizationProviderOptions, organizationDefaultVoice, organizationVoiceOptions, organizationProviderNeedsModel, organizationProviderNeedsEndpoint,
} from "./provider-options";
import {
  organizationAiLabels, organizationAiSchema, organizationAiSections, organizationProviderSchema, organizationSecretContext, speechPermissionsSchema,
  type OrganizationAiSection, type OrganizationAiSettings, type StoredOrganizationProvider,
} from "./ai-policy";
import type { OrganizationProviderImport } from "./provider-transfer";

const teacherRole = { in: ["TEACHER", "teacher"] };
const managedTeacherStatuses = ["ACTIVE", "active", "DISABLED", "disabled"];
const pageSize = 40;

export class OrganizationError extends Error {
  constructor(public code: string, message: string, public status: number) {
    super(message);
  }
}

export const organizationResponseHeaders = { "Cache-Control": "private, no-store" };

export function organizationErrorResponse(error: unknown) {
  if (error instanceof OrganizationError) {
    return Response.json({ code: error.code, message: error.message }, { status: error.status, headers: organizationResponseHeaders });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return Response.json({ code: "NAME_TAKEN", message: "组织名称已存在。" }, { status: 409, headers: organizationResponseHeaders });
  }
  console.error("[organizations]", error);
  return Response.json({ code: "ORGANIZATION_UNAVAILABLE", message: "组织服务暂时不可用，请稍后重试。" }, { status: 503, headers: organizationResponseHeaders });
}

export const organizationDetailsSchema = z.object({
  name: z.string().trim().min(1, "请输入组织名称。").max(100).transform((name) => name.normalize("NFC")),
  description: z.string().trim().max(500).default(""),
}).strict();

const version = z.number().int().positive();
const providerInputSchema = organizationProviderSchema.extend({ apiKey: z.string().trim().max(8192).optional() }).strict();
export const organizationUpdateSchema = z.discriminatedUnion("action", [
  organizationDetailsSchema.extend({ action: z.literal("details"), version }),
  z.object({ action: z.literal("join-key"), version, joinKey: organizationJoinKeySchema.nullable() }).strict(),
  z.object({ action: z.literal("whiteboard"), version, enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("demo-mode"), version, enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("speech"), version, permissions: speechPermissionsSchema }).strict(),
  z.object({
    action: z.literal("provider"), version, section: z.enum(organizationAiSections),
    provider: providerInputSchema,
  }).strict(),
  z.object({ action: z.literal("assign-teacher"), username: z.string().trim().min(1).max(64) }).strict(),
  z.object({
    action: z.literal("move-teacher"), teacherId: z.string().uuid(), targetId: z.string().uuid().nullable(),
  }).strict(),
  z.object({
    action: z.literal("teacher-status"), teacherId: z.string().uuid(), status: z.enum(["ACTIVE", "DISABLED"]),
  }).strict(),
]);

type WithoutVersion<T> = T extends { version: number } ? Omit<T, "version"> : T;
export type OrganizationChange = WithoutVersion<z.infer<typeof organizationUpdateSchema>>;
type ProviderChange = Pick<Extract<OrganizationChange, { action: "provider" }>, "section" | "provider">;

async function matchesJoinKey(key: string, stored: string) {
  // Previously issued random keys used a hex SHA-256 digest.
  if (!/^[0-9a-f]{64}$/.test(stored)) return verifyPassword(key, stored);
  return timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(stored, "hex"));
}

export async function listRegistrationOrganizations() {
  return prisma.organization.findMany({
    select: { id: true, name: true, joinKeyHash: true }, orderBy: { name: "asc" },
  }).then((rows) => rows.map(({ id, name, joinKeyHash }) => ({ id, name, acceptsJoinKey: Boolean(joinKeyHash) })));
}

async function requireOrganizationSelection(db: Prisma.TransactionClient, joinKey?: string) {
  if (joinKey || await db.organization.findFirst({ select: { id: true } })) {
    throw new OrganizationError("ORGANIZATION_REQUIRED", "请选择要加入的组织。", 400);
  }
}

function invalidJoinKey() {
  return new OrganizationError("INVALID_ORGANIZATION_KEY", "组织加入密钥无效，请核对后重试。", 400);
}

function registrationKey(organization: { joinKeyHash: string | null } | null, hasKey: boolean) {
  if (!organization) throw new OrganizationError("ORGANIZATION_NOT_FOUND", "该组织不存在，请重新选择。", 400);
  if (hasKey && !organization.joinKeyHash) throw new OrganizationError("ORGANIZATION_KEY_DISABLED", "该组织已关闭密钥验证，请提交申请由管理员审核。", 400);
  return organization.joinKeyHash;
}

/** Verify the expensive password hash after releasing the read connection. */
export async function checkOrganizationRegistration(organizationId?: string, joinKey?: string) {
  if (!organizationId) {
    await requireOrganizationSelection(prisma, joinKey);
    return null;
  }
  const hash = registrationKey(await prisma.organization.findUnique({
    where: { id: organizationId }, select: { joinKeyHash: true },
  }), Boolean(joinKey));
  if (!joinKey || !hash) return null;
  if (!await matchesJoinKey(joinKey, hash)) throw invalidJoinKey();
  return hash;
}

/** Keep rotation/deletion atomic with account creation, even after a successful precheck. */
export async function confirmOrganizationRegistration(tx: Prisma.TransactionClient, organizationId: string | undefined, verifiedHash: string | null) {
  if (!organizationId) {
    await requireOrganizationSelection(tx);
    return false;
  }
  const [organization] = await tx.$queryRaw<Array<{ joinKeyHash: string | null }>>`
    SELECT "joinKeyHash" FROM "Organization" WHERE "id" = ${organizationId} FOR SHARE
  `;
  const current = registrationKey(organization, Boolean(verifiedHash));
  if (verifiedHash && current !== verifiedHash) throw invalidJoinKey();
  return Boolean(verifiedHash);
}

const organizationSummary = {
  id: true, name: true, description: true, joinKeyHash: true, version: true,
  _count: { select: { teachers: { where: { role: teacherRole, status: { in: managedTeacherStatuses } } } } },
} satisfies Prisma.OrganizationSelect;

function publicSummary(row: Prisma.OrganizationGetPayload<{ select: typeof organizationSummary }>) {
  return {
    id: row.id, name: row.name, description: row.description, version: row.version,
    acceptsJoinKey: Boolean(row.joinKeyHash), teacherCount: row._count.teachers,
  };
}

export async function listOrganizations() {
  const rows = await prisma.organization.findMany({ select: organizationSummary, orderBy: { name: "asc" } });
  return rows.map(publicSummary);
}

export async function createOrganization(input: z.infer<typeof organizationDetailsSchema>) {
  return publicSummary(await prisma.organization.create({ data: input, select: organizationSummary }));
}

export async function readOrganization(id: string, page: number, query: string) {
  const organization = await prisma.organization.findUnique({ where: { id }, select: { ...organizationSummary, aiSettings: true } });
  if (!organization) throw new OrganizationError("NOT_FOUND", "组织不存在。", 404);
  const where: Prisma.UserWhereInput = {
    organizationId: id, role: teacherRole, status: { in: managedTeacherStatuses },
    ...(query ? { OR: [
      { username: { contains: query, mode: "insensitive" } },
      { displayName: { contains: query, mode: "insensitive" } },
    ] } : {}),
  };
  const [teachers, total, pending] = await Promise.all([
    prisma.user.findMany({
      where, orderBy: [{ displayName: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize,
      select: { id: true, displayName: true, username: true, status: true, lastLoginAt: true,
        teacherApplication: { select: { school: true, contact: true } } },
    }),
    prisma.user.count({ where }),
    prisma.teacherApplication.count({ where: { status: "PENDING", user: { organizationId: id, role: teacherRole } } }),
  ]);
  const ai = organizationAiSchema.parse(organization.aiSettings);
  const tts = ai.providers.tts;
  if (tts?.enabled) await ensureServerProviderConfigInitialized();
  return {
    ...publicSummary(organization), teachers, page, pageSize, total, pending,
    whiteboardAllowed: ai.whiteboardAllowed,
    demoMode: ai.demoMode,
    speechPermissions: ai.speechPermissions,
    providers: Object.fromEntries(Object.entries(ai.providers).map(([section, { encryptedKey, ...provider }]) => [
      section, { ...provider, model: organizationConnectionModel(section as OrganizationAiSection, provider.providerId, provider.model, provider.baseUrl), hasApiKey: Boolean(encryptedKey),
        ...(section === "tts" && provider.enabled && isServerTTSProviderDisabled(provider.providerId) ? { platformDisabled: true } : {}) },
    ])),
  };
}

async function providerUpdate(
  orgId: string, ai: OrganizationAiSettings,
  change: ProviderChange,
) {
  const { section, provider: { apiKey, ...fields } } = change;
  const option = organizationProviderOptions[section].find(({ id }) => id === fields.providerId);
  if (!option) throw new OrganizationError("INVALID_PROVIDER", "请选择受支持的服务商。", 400);
  const previous = ai.providers[section];
  const sameProvider = previous?.providerId === fields.providerId;
  if (fields.baseUrl && (!sameProvider || fields.baseUrl !== previous?.baseUrl) && await validateUrlForSSRF(fields.baseUrl)) {
    throw new OrganizationError("INVALID_PROVIDER_URL", "该服务地址不可用，请填写可访问的 HTTP 或 HTTPS 地址。", 400);
  }
  if (fields.enabled && organizationProviderNeedsModel(section, option) && !fields.model) {
    throw new OrganizationError("MODEL_REQUIRED", "请填写组织使用的模型 ID。", 400);
  }
  if (fields.enabled && !fields.baseUrl && organizationProviderNeedsEndpoint(section, option)) {
    throw new OrganizationError("ENDPOINT_REQUIRED", "请填写服务地址。", 400);
  }
  if (sameProvider && previous.encryptedKey && apiKey === undefined && previous.baseUrl !== fields.baseUrl) {
    throw new OrganizationError("KEY_REQUIRED", "更改服务地址时，请重新填写该地址对应的 API 密钥。", 400);
  }
  const encryptedKey = apiKey !== undefined
    ? encodeProviderSecret(apiKey, organizationSecretContext(orgId, section, fields.providerId))
    : sameProvider ? previous.encryptedKey : undefined;
  if (fields.enabled && option.requiresApiKey && !encryptedKey) {
    throw new OrganizationError("KEY_REQUIRED", "请填写此服务的 API 密钥。", 400);
  }
  const stored: StoredOrganizationProvider = { ...fields, model: option.defaultModel === "" ? "" : organizationConnectionModel(section, fields.providerId, fields.model, fields.baseUrl), ...(encryptedKey ? { encryptedKey } : {}) };
  if (section === "tts" && fields.enabled) {
    const voices = organizationVoiceOptions(fields.providerId, fields.model);
    stored.voice = fields.voice || voices[0]?.id || organizationDefaultVoice(fields.providerId);
    if (stored.voice === VOXCPM_AUTO_VOICE_ID || (fields.providerId === "qwen-tts" && !voices.some(({ id }) => id === stored.voice))) {
      throw new OrganizationError("INVALID_VOICE", "请为该语音模型选择兼容的音色。", 400);
    }
  }
  ai.providers[section] = stored;
  return ai;
}

async function readStoredOrganization(id: string) {
  const organization = await prisma.organization.findUnique({ where: { id }, select: { version: true, aiSettings: true } });
  if (!organization) throw new OrganizationError("NOT_FOUND", "组织不存在。", 404);
  return organization;
}

export async function exportOrganizationProviders(id: string): Promise<AiConfigTransfer["providers"]> {
  const { aiSettings } = await readStoredOrganization(id);
  const { providers } = organizationAiSchema.parse(aiSettings);
  return organizationAiSections.flatMap((section) => {
    const saved = providers[section];
    if (!saved) return [];
    const { providerId, encryptedKey, enabled, baseUrl, voice } = saved;
    const model = organizationConnectionModel(section, providerId, saved.model, baseUrl);
    const apiKey = encryptedKey ? decodeProviderSecret(encryptedKey, organizationSecretContext(id, section, providerId)) : "";
    return [{ section, providerId, entry: {
      apiKey, enabled, ...(baseUrl ? { baseUrl } : {}),
      ...(model ? { defaultModel: model, models: [model] } : {}),
      ...(section === "tts" && voice ? { defaultVoice: voice } : {}),
    } }];
  });
}

export async function importOrganizationProviders(id: string, expectedVersion: number, entries: OrganizationProviderImport[]) {
  const organization = await readStoredOrganization(id);
  if (organization.version !== expectedVersion) throw organizationConflict();
  const ai = organizationAiSchema.parse(organization.aiSettings);
  for (const { section, provider } of entries) {
    const parsed = providerInputSchema.safeParse(provider);
    if (!parsed.success) throw new OrganizationError("INVALID_PROVIDER", `${organizationAiLabels[section]}的配置字段无效。`, 400);
    try {
      await providerUpdate(id, ai, { section, provider: parsed.data });
    } catch (error) {
      if (error instanceof OrganizationError) {
        throw new OrganizationError(error.code, `${organizationAiLabels[section]} · ${error.message}`, error.status);
      }
      throw error;
    }
  }
  await saveOrganizationVersion(id, expectedVersion, { aiSettings: ai });
}

export async function updateOrganization(id: string, change: z.infer<typeof organizationUpdateSchema>) {
  const organization = await readStoredOrganization(id);

  if (change.action === "assign-teacher" || change.action === "move-teacher" || change.action === "teacher-status") {
    let modified: { count: number };
    const teacher = { role: teacherRole, status: { in: managedTeacherStatuses } };
    if (change.action === "assign-teacher") {
      modified = await prisma.user.updateMany({
        where: { ...teacher, organizationId: null, usernameKey: change.username.normalize("NFKC").toLowerCase() },
        data: { organizationId: id, organizationSpeech: Prisma.DbNull },
      });
    } else if (change.action === "move-teacher") {
      if (change.targetId === id) throw new OrganizationError("ALREADY_MEMBER", "该教师已经在此组织。", 400);
      if (change.targetId && !await prisma.organization.findUnique({ where: { id: change.targetId }, select: { id: true } })) {
        throw new OrganizationError("NOT_FOUND", "目标组织不存在。", 404);
      }
      modified = await prisma.user.updateMany({
        where: { ...teacher, id: change.teacherId, organizationId: id },
        data: { organizationId: change.targetId, organizationSpeech: Prisma.DbNull },
      });
    } else {
      const previousStatus = change.status === "ACTIVE" ? ["DISABLED", "disabled"] : ["ACTIVE", "active"];
      modified = await prisma.user.updateMany({
        where: { ...teacher, id: change.teacherId, organizationId: id, status: { in: previousStatus } },
        data: { status: change.status, sessionVersion: { increment: 1 } },
      });
    }
    if (modified.count !== 1) {
      throw new OrganizationError("TEACHER_NOT_FOUND", change.action === "assign-teacher"
        ? "未找到可加入组织的教师账号，请核对账号和当前组织归属。"
        : "该教师的组织归属或账号状态已变化，请刷新后重试。", 409);
    }
    return { ok: true };
  }

  if (organization.version !== change.version) throw organizationConflict();
  const data: Prisma.OrganizationUpdateManyMutationInput = {};
  switch (change.action) {
    case "details":
      Object.assign(data, { name: change.name, description: change.description });
      break;
    case "join-key":
      data.joinKeyHash = change.joinKey ? await hashCredential(change.joinKey) : null;
      break;
    case "whiteboard":
      data.aiSettings = { ...organizationAiSchema.parse(organization.aiSettings), whiteboardAllowed: change.enabled };
      break;
    case "demo-mode":
      data.aiSettings = { ...organizationAiSchema.parse(organization.aiSettings), demoMode: change.enabled };
      break;
    case "speech":
      data.aiSettings = { ...organizationAiSchema.parse(organization.aiSettings), speechPermissions: change.permissions };
      break;
    case "provider":
      data.aiSettings = await providerUpdate(id, organizationAiSchema.parse(organization.aiSettings), change);
      break;
  }
  await saveOrganizationVersion(id, change.version, data);
  return { ok: true };
}

async function saveOrganizationVersion(id: string, expectedVersion: number, data: Prisma.OrganizationUpdateManyMutationInput) {
  const affected = await prisma.organization.updateMany({
    where: { id, version: expectedVersion }, data: { ...data, version: { increment: 1 } },
  });
  if (affected.count !== 1) throw organizationConflict();
}

function organizationConflict() {
  return new OrganizationError("ORGANIZATION_CONFLICT", "组织配置已更新，请刷新后再保存。", 409);
}
