/** Official OpenAI audio workflows, checked 2026-11-08.
 * https://developers.openai.com/api/docs/guides/text-to-speech
 * https://developers.openai.com/api/docs/guides/speech-to-text
 * https://developers.openai.com/api/docs/guides/realtime-conversations
 */
export const DEFAULT_OPENAI_TTS_MODEL_ID = 'gpt-realtime-2.1-mini';
export const DEFAULT_OPENAI_ASR_MODEL_ID = 'gpt-transcribe';

export const OPENAI_REALTIME_TTS_MODELS = [
  { id: 'gpt-realtime-2.1-mini', name: 'GPT-Realtime 2.1 Mini' },
  { id: 'gpt-realtime-2.1', name: 'GPT-Realtime 2.1' },
  { id: 'gpt-realtime-2', name: 'GPT-Realtime 2' },
  { id: 'gpt-realtime-1.5', name: 'GPT-Realtime 1.5' },
  { id: 'gpt-realtime', name: 'GPT-Realtime · 2027-01-20 停用' },
  { id: 'gpt-realtime-2025-08-28', name: 'GPT-Realtime (2025-08-28) · 2027-01-20 停用' },
  { id: 'gpt-realtime-mini', name: 'GPT-Realtime Mini · 2027-01-20 停用' },
  { id: 'gpt-realtime-mini-2025-12-15', name: 'GPT-Realtime Mini (2025-12-15) · 2027-01-20 停用' },
];
export const OPENAI_SPEECH_TTS_MODELS = [
  { id: 'gpt-4o-mini-tts', name: 'GPT-4o Mini TTS · 2027-01-06 停用' },
  { id: 'gpt-4o-mini-tts-2025-12-15', name: 'GPT-4o Mini TTS (2025-12-15) · 2027-01-06 停用' },
  { id: 'gpt-4o-mini-tts-2025-03-20', name: 'GPT-4o Mini TTS (2025-03-20) · 2027-01-06 停用' },
  { id: 'tts-1', name: 'TTS-1 · 2027-01-06 停用' },
  { id: 'tts-1-hd', name: 'TTS-1 HD · 2027-01-06 停用' },
];
export const OPENAI_TTS_MODELS = [...OPENAI_REALTIME_TTS_MODELS, ...OPENAI_SPEECH_TTS_MODELS];
export const OPENAI_ASR_MODELS = [
  { id: DEFAULT_OPENAI_ASR_MODEL_ID, name: 'GPT-Transcribe' },
  { id: 'gpt-4o-mini-transcribe', name: 'GPT-4o Mini Transcribe · 2027-02-26 停用' },
  { id: 'gpt-4o-mini-transcribe-2025-12-15', name: 'GPT-4o Mini Transcribe (2025-12-15) · 2027-02-26 停用' },
  { id: 'gpt-4o-mini-transcribe-2025-03-20', name: 'GPT-4o Mini Transcribe (2025-03-20) · 2027-01-20 停用' },
  { id: 'gpt-4o-transcribe', name: 'GPT-4o Transcribe · 2027-02-26 停用' },
  { id: 'gpt-4o-transcribe-diarize', name: 'GPT-4o Transcribe Diarize · 2027-02-26 停用' },
  { id: 'whisper-1', name: 'Whisper-1 · 2027-02-26 停用' },
];

export const OPENAI_REALTIME_VOICE_IDS = [
  'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar',
];
const SPEECH_VOICE_IDS = [...OPENAI_REALTIME_VOICE_IDS.filter(id => id !== 'verse'), 'fable', 'onyx', 'nova'];
const LEGACY_SPEECH_VOICE_IDS = ['alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer'];

export function isOpenAIRealtimeTtsModel(modelId: string): boolean {
  return OPENAI_REALTIME_TTS_MODELS.some(model => modelId === model.id || modelId.startsWith(`${model.id}-20`));
}

export function getOpenAITtsVoiceModelIds(voiceId: string): string[] {
  return OPENAI_TTS_MODELS.filter(model => {
    const voices = isOpenAIRealtimeTtsModel(model.id) ? OPENAI_REALTIME_VOICE_IDS
      : model.id.startsWith('tts-1') ? LEGACY_SPEECH_VOICE_IDS : SPEECH_VOICE_IDS;
    return voices.includes(voiceId);
  }).map(model => model.id);
}

export function normalizeOpenAITtsVoice(modelId: string, voiceId: string): string {
  if (!OPENAI_TTS_MODELS.some(model => model.id === modelId)) return voiceId;
  const voices = isOpenAIRealtimeTtsModel(modelId) ? OPENAI_REALTIME_VOICE_IDS
    : modelId.startsWith('tts-1') ? LEGACY_SPEECH_VOICE_IDS : SPEECH_VOICE_IDS;
  return voices.includes(voiceId) ? voiceId : isOpenAIRealtimeTtsModel(modelId) ? 'marin' : 'alloy';
}

export function getOpenAIRealtimeTtsUrl(baseUrl: string, modelId: string): string {
  try {
    const url = new URL(`${baseUrl.replace(/\/+$/, '')}/realtime`);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return '';
    url.protocol = url.protocol === 'http:' || url.protocol === 'ws:' ? 'ws:' : 'wss:';
    url.searchParams.set('model', modelId);
    return url.href;
  } catch { return ''; }
}

/** An OpenAI-compatible gateway may implement Speech API only. New native
 * defaults must never switch its transport without an explicit model choice. */
export function resolveOpenAITtsModel(modelId?: string, baseUrl?: string): string {
  if (modelId?.trim()) return modelId.trim();
  if (!baseUrl?.trim()) return DEFAULT_OPENAI_TTS_MODEL_ID;
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.openai.com'
      ? DEFAULT_OPENAI_TTS_MODEL_ID : 'gpt-4o-mini-tts';
  } catch { return 'gpt-4o-mini-tts'; }
}

export function resolveOpenAIAsrModel(modelId?: string, baseUrl?: string): string {
  if (modelId?.trim()) return modelId.trim();
  if (!baseUrl?.trim()) return DEFAULT_OPENAI_ASR_MODEL_ID;
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.openai.com'
      ? DEFAULT_OPENAI_ASR_MODEL_ID : 'gpt-4o-mini-transcribe';
  } catch { return 'gpt-4o-mini-transcribe'; }
}
