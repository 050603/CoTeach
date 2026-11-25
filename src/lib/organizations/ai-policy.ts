import { z } from "zod";
import { ProviderIdSchema } from "@/lib/teacher/ai-config-transfer";

export const organizationAiSections = ["providers", "tts", "asr", "image", "video", "web-search", "pdf"] as const;
export type OrganizationAiSection = (typeof organizationAiSections)[number];

export const organizationAiLabels: Record<OrganizationAiSection, string> = {
  providers: "AI 大模型",
  tts: "语音合成",
  asr: "语音识别",
  image: "图片生成",
  video: "视频生成",
  "web-search": "网络搜索",
  pdf: "文档解析",
};

const voiceSchema = z.string().trim().min(1).max(200).regex(/^[\p{L}\p{N}_.:/+ -]+$/u);
const modelSchema = z.string().trim().max(200);
const speedSchema = z.number().min(0.5).max(2);
const pitchSchema = z.number().int().min(-12).max(12);

export const speechPreferencesSchema = z.object({
  voice: voiceSchema.nullable().optional(),
  speed: speedSchema.nullable().optional(),
  pitch: pitchSchema.nullable().optional(),
}).strict();

export type SpeechPreferences = z.infer<typeof speechPreferencesSchema>;
export const speechPermissionsSchema = z.object({
  voice: z.boolean(),
  speed: z.boolean(),
  pitch: z.boolean(),
}).strict();

export const organizationProviderSchema = z.object({
  providerId: ProviderIdSchema,
  enabled: z.boolean(),
  baseUrl: z.url().max(2048).or(z.literal("")),
  model: modelSchema,
  voice: voiceSchema.or(z.literal("")).optional(),
});

const storedProviderSchema = organizationProviderSchema.extend({ encryptedKey: z.string().optional() });
export type StoredOrganizationProvider = z.infer<typeof storedProviderSchema>;
export function organizationSecretContext(id: string, section: string, providerId: string) {
  return `organization:${id}:${section}:${providerId}`;
}

export const organizationAiSchema = z.object({
  whiteboardAllowed: z.boolean().default(true),
  demoMode: z.boolean().default(false),
  providers: z.partialRecord(z.enum(organizationAiSections), storedProviderSchema).default({}),
  speechPermissions: speechPermissionsSchema.default({ voice: false, speed: false, pitch: false }),
});
export type OrganizationAiSettings = z.infer<typeof organizationAiSchema>;

export const storedSpeechSchema = speechPreferencesSchema.extend({
  providerId: ProviderIdSchema,
  model: modelSchema,
});

export function supportsSpeechPitch(providerId: string) {
  return providerId === "azure-tts" || providerId === "minimax-tts";
}

export type PublicOrganizationProvider = z.infer<typeof organizationProviderSchema> & { hasApiKey: boolean; platformDisabled?: boolean };
export type ManagedAiSettings = {
  organization: { id: string; name: string; version: number };
  providers: Partial<Record<OrganizationAiSection, Pick<PublicOrganizationProvider, "providerId" | "model" | "voice">>>;
  speechPermissions: z.infer<typeof speechPermissionsSchema>;
  speech: SpeechPreferences;
};
