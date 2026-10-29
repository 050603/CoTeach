import { describe, expect, it } from 'vitest';
import type { PPTElement } from '@openmaic/dsl';
import { lectureReferenceElement, MAX_LECTURE_REFERENCES } from './lecture-chat-references';

function element(value: Record<string, unknown>): PPTElement {
  return { id: 'concept', top: 20, left: 10, width: 200, height: 100, rotate: 0, ...value } as PPTElement;
}

describe('lecture page element references', () => {
  it('keeps complete rich text, Chinese punctuation, paragraph boundaries and decoded entities', () => {
    const text = '需要完整保留的严谨定义。'.repeat(50);
    expect(lectureReferenceElement(element({ type: 'text', content: `<p><strong>概念</strong>：&lt;分类&gt;&nbsp;&#x3b1; &amp; &#946;</p><p>${text}<br>例子</p>` })))
      .toEqual({ elementId: 'concept', type: 'text', text: `概念：<分类> α & β\n${text}\n例子` });
  });

  it('preserves mathematical source and complete structured chart, table and code content', () => {
    const latex = String.raw`P(A\mid B)=\frac{P(B\mid A)P(A)}{P(B)}`;
    expect(lectureReferenceElement(element({ type: 'latex', latex }))?.text).toBe(latex);
    const data = { labels: ['甲', '乙'], legends: ['比例'], series: [[0, 0.7]] };
    expect(JSON.parse(lectureReferenceElement(element({ type: 'chart', chartType: 'bar', data, options: { stack: true } }))!.text))
      .toEqual({ chartType: 'bar', data, options: { stack: true } });
    expect(JSON.parse(lectureReferenceElement(element({ type: 'table', data: [[{ id: 'c', text: '<b>甲</b>&amp;乙', colspan: 2, rowspan: 1 }]] }))!.text))
      .toEqual({ rows: [[{ text: '甲&乙', colspan: 2, rowspan: 1 }]] });
    const lines = [{ id: 'one', content: 'if x < 2:' }, { id: 'two', content: '    print("概念")' }];
    expect(JSON.parse(lectureReferenceElement(element({ type: 'code', language: 'python', fileName: 'example.py', lines }))!.text))
      .toEqual({ language: 'python', fileName: 'example.py', lines });
  });

  it('allows images without leaking asset sources and excludes decorative or unsupported elements', () => {
    expect(lectureReferenceElement(element({ type: 'image', name: '学习曲线', src: 'private-image-token' })))
      .toEqual({ elementId: 'concept', type: 'image', text: '学习曲线' });
    expect(lectureReferenceElement(element({ type: 'shape', text: { content: '<p>有标签</p>' } }))?.text).toBe('有标签');
    for (const unsupported of [{ type: 'shape' }, { type: 'text', content: ' <p>&nbsp;</p>' }, { type: 'line' }, { type: 'audio' }, { type: 'video' }]) {
      expect(lectureReferenceElement(element(unsupported))).toBeNull();
    }
    expect(MAX_LECTURE_REFERENCES).toBe(8);
  });
});
