import {
  DEFAULT_QWEN_AUDIO_TTS_SCENARIO_CONFIGS,
  QWEN_AUDIO_TTS_MODELS,
  normalizeQwenAudioTtsSelection,
} from './audio/qwen-audio-tts-catalog';
import {
  TTS_SCENARIO_IDS,
  type TtsScenarioConfigs,
} from './audio/tts-scenarios';
import {
  QWEN_IMAGE_MODELS,
  normalizeQwenImageModel,
} from './media/qwen-image-catalog';
import { PROVIDERS } from './ai/providers';
import { getCanonicalModelId } from './ai/model-aliases';
import {
  DEFAULT_OPENAI_ASR_MODEL_ID,
  DEFAULT_OPENAI_TTS_MODEL_ID,
  OPENAI_ASR_MODELS,
  OPENAI_TTS_MODELS,
  normalizeOpenAITtsVoice,
} from './audio/openai-audio-catalog';
import {
  OPENAI_IMAGE_MODELS,
  resolveOpenAIImageModel,
} from './media/openai-image-catalog';

type CatalogEntry = {
  apiKey?: string;
  baseUrl?: string;
  models?: string[];
  defaultModel?: string;
  defaultVoice?: string;
  scenarioConfigs?: TtsScenarioConfigs;
  timingCalibrations?: Array<{ modelId: string; voiceId: string }>;
};

/**
 * Keep vendor-owned model and voice catalogs current even when the shared
 * ProviderCredential row was saved by an older deployment.
 */
export function normalizeManagedProviderCatalog<T extends CatalogEntry>(
  section: string,
  providerId: string,
  entry: T,
): T & CatalogEntry {
  // Gateway-owned aliases and allowlists are independent of OpenAI's catalog.
  const officialOpenAI = !entry.baseUrl || (() => {
    try { return new URL(entry.baseUrl).hostname === 'api.openai.com'; }
    catch { return false; }
  })();
  if (officialOpenAI && section === 'embedding' && providerId === 'openai-embedding') {
    return { ...entry,
      baseUrl: entry.baseUrl || 'https://api.openai.com/v1',
      models: entry.models?.length ? entry.models : ['text-embedding-3-small', 'text-embedding-3-large'],
      defaultModel: entry.defaultModel || entry.models?.[0] || 'text-embedding-3-small' };
  }
  const catalog = section === 'providers' && providerId === 'openai' ? PROVIDERS.openai.models
    : section === 'image' && providerId === 'openai-image' ? OPENAI_IMAGE_MODELS
      : section === 'tts' && providerId === 'openai-tts' ? OPENAI_TTS_MODELS
        : section === 'asr' && providerId === 'openai-whisper' ? OPENAI_ASR_MODELS : undefined;
  if (officialOpenAI && catalog) {
    const ids = catalog.map(model => model.id);
    const canonical = (model: string) => section === 'providers' ? getCanonicalModelId('openai', model) : model;
    const knownModel = (model: string) => ids.includes(canonical(model))
      || (section === 'image' && resolveOpenAIImageModel(model) !== model);
    // Explicit custom deployments retain their model list, even without a URL.
    if (entry.models?.length && !entry.models.some(knownModel)) return entry;
    const selectedDefault = entry.defaultModel || entry.models?.[0];
    const originalDefault = selectedDefault ? canonical(selectedDefault) : undefined;
    const defaultModel = section === 'image'
      ? resolveOpenAIImageModel(originalDefault)
      : originalDefault || (section === 'tts' ? DEFAULT_OPENAI_TTS_MODEL_ID
        : section === 'asr' ? DEFAULT_OPENAI_ASR_MODEL_ID : ids[0]);
    const models = [...new Set([...ids, ...(entry.models ?? []).map(canonical).filter(model =>
      section !== 'image' || resolveOpenAIImageModel(model) === model)])];
    if (section !== 'tts') return { ...entry, models, defaultModel };
    const defaultVoice = normalizeOpenAITtsVoice(defaultModel, entry.defaultVoice || '');
    const scenarioConfigs = Object.fromEntries(TTS_SCENARIO_IDS.map(scenario => {
      const configured = entry.scenarioConfigs?.[scenario];
      const modelId = configured?.modelId || defaultModel;
      return [scenario, { modelId,
        voiceId: normalizeOpenAITtsVoice(modelId, configured?.voiceId || defaultVoice) }];
    })) as TtsScenarioConfigs;
    return { ...entry, models, defaultModel, defaultVoice, scenarioConfigs };
  }

  if (section === 'tts' && providerId === 'qwen-tts') {
    const selection = normalizeQwenAudioTtsSelection(entry.defaultModel, entry.defaultVoice);
    const scenarioConfigs = Object.fromEntries(
      TTS_SCENARIO_IDS.map((scenario) => {
        const configured = entry.scenarioConfigs?.[scenario]
          ?? DEFAULT_QWEN_AUDIO_TTS_SCENARIO_CONFIGS[scenario]
          ?? selection;
        return [
          scenario,
          normalizeQwenAudioTtsSelection(configured.modelId, configured.voiceId),
        ];
      }),
    ) as TtsScenarioConfigs;
    const timingCalibrations = entry.timingCalibrations?.filter((calibration) => {
      const normalized = normalizeQwenAudioTtsSelection(
        calibration.modelId,
        calibration.voiceId,
      );
      return normalized.modelId === calibration.modelId && normalized.voiceId === calibration.voiceId;
    });
    return {
      ...entry,
      models: QWEN_AUDIO_TTS_MODELS.map((model) => model.id),
      defaultModel: selection.modelId,
      defaultVoice: selection.voiceId,
      scenarioConfigs,
      ...(timingCalibrations ? { timingCalibrations } : {}),
    };
  }

  if (section === 'image' && providerId === 'qwen-image') {
    return {
      ...entry,
      models: QWEN_IMAGE_MODELS.map((model) => model.id),
      defaultModel: normalizeQwenImageModel(entry.defaultModel),
    };
  }

  return entry;
}

export function normalizeManagedProviderCatalogSection<T extends CatalogEntry>(
  section: string,
  entries: Record<string, T>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(entries).map(([providerId, entry]) => [
      providerId,
      normalizeManagedProviderCatalog(section, providerId, entry),
    ]),
  );
}
