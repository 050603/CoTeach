import { describe, expect, it } from 'vitest';
import { TEACHING_TTS_INSTRUCTION, teachingTtsDelivery } from './teaching-tts';

describe('classroom speech delivery', () => {
  it('uses a fixed speaking-rate instruction without per-sentence SSML', () => {
    expect(teachingTtsDelivery('qwen-tts')).toEqual({ instruction: TEACHING_TTS_INSTRUCTION });
    expect(TEACHING_TTS_INSTRUCTION).toContain('全程严格保持设定语速');
    expect(TEACHING_TTS_INSTRUCTION).toContain('不随句子长短、内容类型或教学环节改变语速');
  });

  it('spells known initialisms without changing neighboring identifiers or word-like acronyms', () => {
    const text = 'NUI 与 NLP、GUI、NASA、OpenAPI、NUI2、N_U_I。';
    expect(teachingTtsDelivery('qwen-tts', text).synthesisText)
      .toBe('N U I 与 N L P、GUI、NASA、OpenAPI、NUI2、N_U_I。');
    expect(teachingTtsDelivery('azure-tts', '自然用户界面（NUI）')).toEqual({ synthesisText: '自然用户界面（N U I）' });
  });

  it('marks letter names on SSML-capable voices and escapes surrounding manuscript text', () => {
    const selection = { modelId: 'qwen-audio-3.1-tts-plus', voice: 'longanlingxin_v3.1' };
    const spell = (word: string) => [...word].map(letter => `<say-as interpret-as="characters">${letter}</say-as>`).join('<break time="140ms"/>');
    expect(teachingTtsDelivery('qwen-tts', 'A<B & C；NUI、N U I、NLP、GUI、NUI2。', selection)).toEqual({
      instruction: TEACHING_TTS_INSTRUCTION,
      ssml: `<speak>A&lt;B &amp; C；${spell('NUI')}、${spell('NUI')}、${spell('NLP')}、GUI、NUI2。</speak>`,
    });
    expect(teachingTtsDelivery('qwen-tts', '普通讲解', selection)).toEqual({ instruction: TEACHING_TTS_INSTRUCTION });
    expect(teachingTtsDelivery('qwen-tts', 'NUI', { modelId: 'qwen-audio-3.0-tts-flash', voice: 'loongmary' }))
      .toEqual({ instruction: TEACHING_TTS_INSTRUCTION, synthesisText: 'N U I' });
  });

  it('respects the hard character budget of an already split provider clip', () => {
    const text = '字'.repeat(1015) + 'NUI、NLP';
    expect(teachingTtsDelivery('glm-tts', text).synthesisText).toBe('字'.repeat(1015) + 'N U I、NLP');
  });

  it('does not send unsupported delivery parameters to other providers', () => {
    expect(teachingTtsDelivery('openai-tts')).toEqual({});
    expect(teachingTtsDelivery('azure-tts')).toEqual({});
  });
});
