import { describe, expect, it } from 'vitest';
import { normalizeFullWidthJsonSyntax, parseJsonResponse, tryParseJson } from './json-repair';

describe('AI JSON repair', () => {
  it('keeps fenced teaching examples inside the complete authored document', () => {
    const authored = {
      questions: [{ question: '输入数组为 ```json [3,1,2]```，排序后的首项是什么？' }],
      phaseNarration: [{ type: 'text', phase: 'intro', content: '请根据材料作答。' }],
    };
    const json = JSON.stringify(authored);
    expect(parseJsonResponse(json)).toEqual(authored);
    expect(parseJsonResponse(['```json', json, '```'].join('\n'))).toEqual(authored);
  });

  it('normalizes full-width separators outside strings without changing teaching prose', () => {
    const malformed = '{"pages":[{"examples":["先比较，后判断：证据是否独立"] ，"conditions":["适用：有来源"]}]}';

    expect(normalizeFullWidthJsonSyntax(malformed)).toBe(
      '{"pages":[{"examples":["先比较，后判断：证据是否独立"] ,"conditions":["适用：有来源"]}]}',
    );
    expect(tryParseJson<{ pages: Array<{ examples: string[]; conditions: string[] }> }>(malformed))
      .toEqual({
        pages: [{
          examples: ['先比较，后判断：证据是否独立'],
          conditions: ['适用：有来源'],
        }],
      });
  });
});
