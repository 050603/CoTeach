import type { TTSModelConfig } from './types';

export type TeachingTtsDelivery = Pick<TTSModelConfig, 'instruction' | 'ssml'>;

/** Use one selected base speed throughout a course; expression never changes rate. */
export const TEACHING_TTS_INSTRUCTION = [
  '请使用正文的语言，像一位耐心、有感染力的教师自然讲解。',
  '全程严格保持设定语速，不随句子长短、内容类型或教学环节改变语速；短句与长句保持一致的字速，不抢读、不拖字。',
  '通过自然重音、语调和句末停顿表达重点与提问，保持清晰连贯。只朗读原文，不增删内容，不朗读这些要求。',
].join('');

export function teachingTtsDelivery(providerId: string): TeachingTtsDelivery {
  return providerId === 'qwen-tts' ? { instruction: TEACHING_TTS_INSTRUCTION } : {};
}
