import { describe, expect, it } from 'vitest';
import { TEACHING_TTS_INSTRUCTION, teachingTtsDelivery } from './teaching-tts';

describe('classroom speech delivery', () => {
  it('uses a fixed speaking-rate instruction without per-sentence SSML', () => {
    expect(teachingTtsDelivery('qwen-tts')).toEqual({ instruction: TEACHING_TTS_INSTRUCTION });
    expect(TEACHING_TTS_INSTRUCTION).toContain('全程严格保持设定语速');
    expect(TEACHING_TTS_INSTRUCTION).toContain('不随句子长短、内容类型或教学环节改变语速');
  });

  it('does not send unsupported delivery parameters to other providers', () => {
    expect(teachingTtsDelivery('openai-tts')).toEqual({});
    expect(teachingTtsDelivery('azure-tts')).toEqual({});
  });
});
