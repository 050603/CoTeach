import { z } from "zod";

export const SectionSchema = z.enum([
  "providers",
  "tts",
  "asr",
  "pdf",
  "image",
  "video",
  "web-search",
  "embedding",
]);
export const ProviderIdSchema = z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/i);
const TtsScenarioConfigSchema = z.object({
  modelId: z.string().trim().min(1).max(200),
  voiceId: z.string().trim().min(1).max(200),
}).strict();
const ThinkingScenarioPresetSchema = z.enum([
  "baseline",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
const ThinkingScenarioConfigsSchema = z.object({
  "course-planning": ThinkingScenarioPresetSchema.optional(),
  "content-generation": ThinkingScenarioPresetSchema.optional(),
  "learning-assessment": ThinkingScenarioPresetSchema.optional(),
  "classroom-interaction": ThinkingScenarioPresetSchema.optional(),
  "ai-copilot": ThinkingScenarioPresetSchema.optional(),
  "search-understanding": ThinkingScenarioPresetSchema.optional(),
}).strict();
export const SaveSchema = z.object({
  section: SectionSchema,
  providerId: ProviderIdSchema,
  apiKey: z.string().max(8_192).optional(),
  baseUrl: z.string().url().max(2_048).optional(),
  models: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  enabled: z.boolean().optional(),
  defaultModel: z.string().trim().max(200).optional(),
  dimensions: z.literal(1024).optional(),
  thinkingScenarioConfigs: ThinkingScenarioConfigsSchema.optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  defaultVoice: z.string().trim().max(200).optional(),
  scenarioConfigs: z.object({
    "course-generation": TtsScenarioConfigSchema.optional(),
    "realtime-interaction": TtsScenarioConfigSchema.optional(),
  }).strict().optional(),
  timingCalibrations: z.array(z.record(z.string(), z.unknown())).max(500).optional(),
}).strict();

export const AI_CONFIG_MAX_BYTES = 5 * 1024 * 1024;
export const AI_CONFIG_SECTIONS = SectionSchema.options;
export const AI_CONFIG_SECTION_LABELS: Record<z.infer<typeof SectionSchema>, string> = {
  providers: "AI 大模型", tts: "语音合成", asr: "语音识别", pdf: "文档解析",
  image: "图片生成", video: "视频生成", "web-search": "网络搜索", embedding: "向量模型",
};

const CalibrationSchema = z.object({
  algorithmVersion: z.number().int().nonnegative().optional(),
  fixedOverheadSec: z.number().nonnegative().optional(),
  punctuationPauseSec: z.number().nonnegative().optional(),
  measurements: z.array(z.object({
    cjkChars: z.number().nonnegative(), latinWords: z.number().nonnegative(),
    punctuation: z.number().nonnegative(), durationSec: z.number().positive(),
  }).strict()).max(500).optional(),
  rateModel: z.enum(["linear-v1", "relative-linear-v1"]).optional(),
  providerId: z.string().min(1).max(80), modelId: z.string().min(1).max(200),
  voiceId: z.string().min(1).max(200), language: z.string().min(1).max(80),
  cjkCharsPerMinute: z.number().nonnegative(), latinWordsPerMinute: z.number().nonnegative(),
  sampleUnits: z.number().positive(), measuredDurationSec: z.number().positive(),
  speed: z.number().positive().optional(), sampleCount: z.number().int().positive().optional(),
  totalSampleUnits: z.number().positive().optional(), totalMeasuredDurationSec: z.number().positive().optional(),
  calibratedAt: z.iso.datetime(),
}).strict();

const TransferEntrySchema = z.object({
  section: SectionSchema,
  providerId: ProviderIdSchema.refine((id) => !["__proto__", "constructor", "prototype"].includes(id)),
  entry: SaveSchema.omit({ section: true, providerId: true, timingCalibrations: true }).extend({
    apiKey: z.string().max(8_192),
    proxy: z.string().url().max(2_048).refine((value) => /^https?:\/\//i.test(value)).optional(),
    timingCalibrations: z.array(CalibrationSchema).max(500).optional(),
  }),
}).strict();

export const AiConfigTransferSchema = z.object({
  format: z.literal("coteach-ai-provider-config"),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  providers: z.array(TransferEntrySchema).min(1).max(800),
}).strict().superRefine((value, ctx) => {
  const seen = new Set<string>();
  for (const item of value.providers) {
    const key = `${item.section}:${item.providerId}`;
    if (seen.has(key)) ctx.addIssue({ code: "custom", message: "重复的服务商配置" });
    seen.add(key);
  }
});

export type AiConfigTransfer = z.infer<typeof AiConfigTransferSchema>;
