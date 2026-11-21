import { escapeText } from 'entities';
import { normalizeQwenAudioTtsSelection, QWEN_AUDIO_TTS_VOICES } from './qwen-audio-tts-catalog';
import type { TTSModelConfig, TTSProviderId } from './types';
import { TTS_MAX_TEXT_LENGTH } from './tts-utils';

export type TeachingTtsDelivery = Pick<TTSModelConfig, 'instruction' | 'ssml'> & { synthesisText?: string };

/** Use one selected base speed throughout a course; expression never changes rate. */
export const TEACHING_TTS_INSTRUCTION = [
  '请使用正文的语言，像一位耐心、有感染力的教师自然讲解。',
  '全程严格保持设定语速，不随句子长短、内容类型或教学环节改变语速；短句与长句保持一致的字速，不抢读、不拖字。',
  '通过自然重音、语调和句末停顿表达重点与提问，保持清晰连贯。只朗读原文，不增删内容，不朗读这些要求。',
].join('');

// Spell established initialisms at the speech boundary. Word-like acronyms,
// product names and symbols keep the pronunciation chosen by the speaker.
const letterPause = '<break time="140ms"/>';

export function usesSeparatedLetterSpeech(delivery: TeachingTtsDelivery): boolean {
  return delivery.ssml?.includes(`</say-as>${letterPause}<say-as interpret-as="characters">`) === true;
}

const initialisms = ['NUI', 'HCI', 'NLP', 'ASR', 'TTS', 'LLM', 'API', 'CPU', 'GPU', 'HTML', 'HTTPS', 'HTTP', 'USB'];
const spokenInitialism = new RegExp(`(?<![A-Za-z0-9_])(?:${initialisms.flatMap(term => [
  term, [...term].join('[ \\t]+'),
]).join('|')})(?![A-Za-z0-9_])`, 'gu');

export function teachingTtsDelivery(providerId: string, manuscript = '', selection?: Pick<TTSModelConfig, 'modelId' | 'voice'>): TeachingTtsDelivery {
  if (providerId === 'qwen-tts' && selection) {
    const { voiceId } = normalizeQwenAudioTtsSelection(selection.modelId, selection.voice);
    if (QWEN_AUDIO_TTS_VOICES.find(voice => voice.id === voiceId)?.supportsSsml) {
      const parts: string[] = [];
      let offset = 0;
      for (const match of manuscript.matchAll(spokenInitialism)) {
        const letters = [...match[0].replace(/\s+/gu, '')];
        const spelled = letters.map(letter => `<say-as interpret-as="characters">${letter}</say-as>`).join(letterPause);
        parts.push(escapeText(manuscript.slice(offset, match.index)), spelled);
        offset = match.index + match[0].length;
      }
      if (parts.length) {
        parts.push(escapeText(manuscript.slice(offset)));
        return { instruction: TEACHING_TTS_INSTRUCTION, ssml: `<speak>${parts.join('')}</speak>` };
      }
    }
  }
  // Preserve the original chunk boundaries, including near-limit legacy clips.
  const limit = TTS_MAX_TEXT_LENGTH[providerId as TTSProviderId] ?? Infinity;
  let available = limit - manuscript.length;
  const spoken = manuscript.replace(spokenInitialism, term => {
    const separated = [...term.replace(/\s+/gu, '')].join(' ');
    const gaps = separated.length - term.length;
    if (available < gaps) return term;
    available -= gaps;
    return separated;
  });
  return {
    ...(providerId === 'qwen-tts' ? { instruction: TEACHING_TTS_INSTRUCTION } : {}),
    ...(spoken !== manuscript ? { synthesisText: spoken } : {}),
  };
}

/** Give the aligner one token per spoken letter and map its UTF-16 offsets back to the original script. */
export function initialismAlignmentScript(manuscript: string) {
  const gaps = new Set<number>();
  for (const match of manuscript.matchAll(spokenInitialism)) {
    for (let i = 1; i < match[0].length; i++) {
      if (/[A-Z]/u.test(match[0][i - 1]!) && /[A-Z]/u.test(match[0][i]!)) gaps.add(match.index + i);
    }
  }
  if (!gaps.size) return;
  const parts: string[] = [];
  const originalOffsets = [0];
  for (let i = 0; i < manuscript.length; i++) {
    if (gaps.has(i)) {
      parts.push(' ');
      originalOffsets.push(i);
    }
    parts.push(manuscript[i]!);
    originalOffsets.push(i + 1);
  }
  return { text: parts.join(''), originalOffsets };
}
