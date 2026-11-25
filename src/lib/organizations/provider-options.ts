import { getDeepSeekApiModelId } from "@openmaic/lib/ai/model-aliases";
import { PROVIDERS } from "@openmaic/lib/ai/providers";
import { ASR_PROVIDERS, TTS_PROVIDERS, DEFAULT_TTS_MODELS, DEFAULT_TTS_VOICES, getTTSVoices } from "@openmaic/lib/audio/constants";
import { IMAGE_PROVIDERS } from "@openmaic/lib/media/image-provider-config";
import { VIDEO_PROVIDERS } from "@openmaic/lib/media/video-provider-config";
import { MINERU_CLOUD_DEFAULT_BASE, PDF_PROVIDERS } from "@openmaic/lib/pdf/constants";
import { WEB_SEARCH_PROVIDERS } from "@openmaic/lib/web-search/constants";
import { qwenAudioTtsModelForVoice } from "@openmaic/lib/audio/qwen-audio-tts-catalog";
import { VOXCPM_AUTO_VOICE_ID } from "@openmaic/lib/audio/voxcpm";
import type { OrganizationAiSection } from "./ai-policy";

export function organizationConnectionModel(section: OrganizationAiSection, providerId: string, model: string, baseUrl?: string) {
  return section === "providers" && providerId === "deepseek" ? getDeepSeekApiModelId(model, baseUrl) : model;
}

type Option = {
  id: string;
  name: string;
  requiresApiKey: boolean;
  defaultBaseUrl?: string;
  defaultModel?: string;
};

const providerGroups = {
  providers: Object.values(PROVIDERS).filter((provider) => provider.type === "openai" && provider.requiresApiKey),
  tts: Object.values(TTS_PROVIDERS).filter(({ id }) => id !== "browser-native-tts"),
  asr: Object.values(ASR_PROVIDERS).filter(({ id }) => id !== "browser-native"),
  image: Object.values(IMAGE_PROVIDERS),
  video: Object.values(VIDEO_PROVIDERS),
  pdf: Object.values(PDF_PROVIDERS),
  "web-search": Object.values(WEB_SEARCH_PROVIDERS),
};

export const organizationProviderOptions = Object.fromEntries(
  Object.entries(providerGroups).map(([section, providers]) => [
    section,
    providers.map((provider): Option => ({
      id: provider.id,
      name: provider.name,
      requiresApiKey: provider.requiresApiKey,
      defaultBaseUrl: "defaultBaseUrl" in provider ? provider.defaultBaseUrl
        : provider.id === "mineru-cloud" ? MINERU_CLOUD_DEFAULT_BASE : undefined,
      defaultModel: section === "providers" && provider.id === "deepseek" ? "deepseek-flash"
        : "defaultModelId" in provider ? provider.defaultModelId
        : section === "tts" ? DEFAULT_TTS_MODELS[provider.id as keyof typeof DEFAULT_TTS_MODELS]
        : "models" in provider ? provider.models[0]?.id : undefined,
    })),
  ]),
) as Record<OrganizationAiSection, Option[]>;

export function organizationProviderNeedsModel(section: OrganizationAiSection, option: Option) {
  return section !== "web-search" && section !== "pdf" && option.defaultModel !== "";
}

export function organizationProviderNeedsEndpoint(section: OrganizationAiSection, option: Option) {
  return option.id === "mineru" || (option.requiresApiKey && !option.defaultBaseUrl && section !== "pdf");
}

export function organizationDefaultVoice(providerId: string) {
  return DEFAULT_TTS_VOICES[providerId as keyof typeof DEFAULT_TTS_VOICES] || "default";
}

export function organizationVoiceOptions(providerId: string, model: string) {
  return getTTSVoices(providerId as keyof typeof TTS_PROVIDERS).filter((voice) =>
    providerId === "qwen-tts"
      ? qwenAudioTtsModelForVoice(voice.id) === model
      : voice.id !== VOXCPM_AUTO_VOICE_ID && (!voice.compatibleModels?.length || voice.compatibleModels.includes(model)),
  );
}
