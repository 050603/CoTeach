import type { TTSModelConfig } from './types';

export type TeachingTtsDelivery = Pick<TTSModelConfig, 'instruction' | 'ssml'>;

/** First-pass delivery guidance; the manuscript and the selected base speed stay intact. */
export const TEACHING_TTS_INSTRUCTION = [
  '请使用正文的语言，像一位耐心、有感染力的教师自然讲解。',
  '以设定语速为基准，中文通常每秒约四到五个字；随内容只作约百分之十以内的小幅变化，前后句平滑衔接。',
  '概念定义、关键条件和推理略放缓，案例叙述和回顾可略轻快；通过重音和语调突出重点。',
  '短句和过渡句必须与相邻长句保持接近的字速，不能因为句子短、内容简单就突然加速、一口带过、抢读或吞字；句末和语义转折处自然停顿。',
  '保留重音、语调起伏和提问感，避免机械匀速、夸张表演或拖长每个字。只朗读原文，不增删内容，不朗读这些要求。',
].join('');

export function teachingTtsDelivery(providerId: string, voice: string, text: string, speed = 1): TeachingTtsDelivery {
  if (providerId !== 'qwen-tts') return {};
  const delivery: TeachingTtsDelivery = { instruction: TEACHING_TTS_INSTRUCTION };
  // Restrict markup to the configured Plus voices with verified SSML support.
  // Other Qwen voices retain natural-language guidance without risking refusal.
  if (!['longanlingxin', 'longanlufeng'].includes(voice)) return delivery;
  const sentences = text.match(/[^。！？!?]+[。！？!?]?|[。！？!?]/gu) ?? [];
  let adjusted = false;
  const ssml = sentences.map(sentence => {
    const han = sentence.match(/\p{Script=Han}/gu)?.length ?? 0;
    const letters = sentence.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    // These voices compress short Chinese transitions even at rate=1.
    // Gradually remove compensation as sentences approach 40 spoken chars;
    // longer explanations keep their natural prosody and selected base rate.
    const factor = han && han / letters >= 0.6 ? 0.7 + 0.3 * Math.min(1, Math.max(0, (han - 16) / 24)) : 1;
    adjusted ||= factor < 1;
    const rate = Math.min(2, Math.max(0.5, (speed || 1) * factor));
    const escaped = sentence.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
      .replace(/"/gu, '&quot;').replace(/'/gu, '&apos;');
    return `<speak rate="${rate.toFixed(3)}">${escaped}</speak>`;
  }).join('');
  return adjusted ? { ...delivery, ssml } : delivery;
}
