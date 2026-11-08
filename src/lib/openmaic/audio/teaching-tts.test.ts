import { describe, expect, it } from 'vitest';
import { teachingTtsDelivery } from './teaching-tts';

describe('classroom speech delivery', () => {
  it('produces valid markup with exact original text, including formulas, quotes and whitespace', () => {
    const text = '这个定义里有几个不能丢的条件。\n比较“甲 < 乙”与“甲 > 乙”，还要注意 A & B、\'原文\'和"引号"。';
    const { ssml } = teachingTtsDelivery('qwen-tts', 'longanlingxin', text);
    const xml = new DOMParser().parseFromString(`<root>${ssml}</root>`, 'application/xml');
    expect(xml.querySelector('parsererror')).toBeNull();
    expect(xml.documentElement.textContent).toBe(text);
  });

  it('compensates short-sentence rushing gradually while retaining the natural rate of long explanations', () => {
    const text = `${'字'.repeat(14)}。${'字'.repeat(28)}。${'字'.repeat(48)}。`;
    const { ssml } = teachingTtsDelivery('qwen-tts', 'longanlingxin', text, 0.95);
    const xml = new DOMParser().parseFromString(`<root>${ssml}</root>`, 'application/xml');
    const rates = [...xml.querySelectorAll('speak')].map(node => Number(node.getAttribute('rate')));
    expect(rates[0]).toBe(0.665);
    expect(rates[1]).toBeGreaterThan(rates[0]!);
    expect(rates[1]).toBeLessThan(rates[2]!);
    expect(rates[2]).toBe(0.95);
    expect(xml.documentElement.textContent).toBe(text);
  });

  it('keeps English and long Chinese passages free of unnecessary markup', () => {
    expect(teachingTtsDelivery('qwen-tts', 'longanlingxin', 'Observe this leaf. Why does it change?').ssml).toBeUndefined();
    expect(teachingTtsDelivery('qwen-tts', 'longanlingxin', '字'.repeat(50)).ssml).toBeUndefined();
  });

  it('respects SSML rate limits and avoids unsupported voice/provider parameters', () => {
    const { ssml } = teachingTtsDelivery('qwen-tts', 'longanlingxin', '请注意这个关键条件。', 0.5);
    expect(ssml).toContain('rate="0.500"');
    expect(teachingTtsDelivery('qwen-tts', 'unknown-voice', '请注意这个关键条件。').ssml).toBeUndefined();
    expect(teachingTtsDelivery('openai-tts', 'alloy', '请注意这个关键条件。')).toEqual({});
  });
});
