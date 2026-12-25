import { afterEach, describe, expect, it } from 'vitest';
import { interactiveFeedbackMarkup } from './interactive-feedback';

function mount(content: string) {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.body.innerHTML = content;
  const script = interactiveFeedbackMarkup(content);
  const markup = doc.createElement('template');
  markup.innerHTML = script;
  new Function('window', 'document', markup.content.querySelector('script')!.textContent!)(frame.contentWindow, doc);
  if (doc.readyState === 'loading') doc.dispatchEvent(new Event('DOMContentLoaded'));
  return doc;
}

describe('interactive feedback wording', () => {
  afterEach(() => document.body.replaceChildren());

  it('does not inject into unrelated documents', () => {
    expect(interactiveFeedbackMarkup('<p>多多益善</p>')).toBe('');
  });

  it('corrects only corroborated quantity prefixes and follows replacement and reset', async () => {
    const doc = mount('<p id="comparison-text">起始状态</p>');
    const el = doc.querySelector('p')!;
    el.textContent = '上一次：温度 5 °C，湿度 30%。当前：温度 6 °C，湿度 22%。温度温度增加 1 °C，湿度湿度减少 8%。';
    const child = el.firstChild!;
    await Promise.resolve();
    expect(el.firstChild).toBe(child);
    expect(el.textContent).toBe('上一次：温度 5 °C，湿度 30%。当前：温度 6 °C，湿度 22%。温度增加 1 °C，湿度减少 8%。');
    child.nodeValue = '先前：浓度为 20%。浓度浓度没有变化。';
    await Promise.resolve();
    expect(el.textContent).toBe('先前：浓度为 20%。浓度没有变化。');
    el.textContent = '起始状态';
    await Promise.resolve();
    expect(el.textContent).toBe('起始状态');
    doc.body.innerHTML = '<section><p data-maic-feedback>当前：总里程 50 km。总里程总里程延长了 10 km。</p></section>';
    await Promise.resolve();
    expect(doc.body.textContent).toBe('当前：总里程 50 km。总里程延长了 10 km。');
  });

  it('uses a separate readout for an isolated statement, without modifying that readout', () => {
    const doc = mount('<dl><dt>压强 P</dt><dd><output>5</output> Pa</dd></dl><p data-maic-feedback>压强压强升高至 5 Pa。</p>');
    expect(doc.querySelector('p')!.textContent).toBe('压强升高至 5 Pa。');
    expect(doc.querySelector('dl')!.textContent).toBe('压强 P5 Pa');
  });

  it('preserves other wording, ambiguous labels, deliberate repetition, and quoted or mathematical content', () => {
    const cases = [
      '面积面积增加 3 平方米。', '车速 6。车速车速变化的例句。', '人人 3。人人人人增加 1。',
      '研究研究这个现象，走走看看。', '面积 2。面积面积增加很多。', '温度 3。温度温度变化率增加了 5%。',
      '温度 3。“温度温度增加 3”是一处笔误。', '温度 3。温度温度增加 3。T=3。',
      '表面积 2。面积面积增加 1。', '温度 3。温度温度增加规律。',
    ];
    const doc = mount(cases.map(text => '<p data-maic-feedback>' + text + '</p>').join(''));
    expect([...doc.querySelectorAll('p')].map(node => node.textContent)).toEqual(cases);
  });

  it.each(['<input>', '<textarea></textarea>', '<input type="text">', '<div contenteditable></div>'])(
    'never rewrites student input or its possible echoes with %s present', field => {
      const s = '数量 3。数量数量增加 2。';
      const doc = mount(field + '<p data-maic-feedback>' + s + '</p>');
      expect(doc.querySelector('p')!.textContent).toBe(s);
    });

  it('leaves rich markup, unrelated paragraphs, controls, formulas and sources untouched', () => {
    const s = '体积 3。体积体积减少 1。';
    const html = '<p>' + s + '</p><p data-maic-feedback><b>' + s + '</b></p>'
      + ['pre', 'code', 'q', 'blockquote', 'button', 'output', 'label'].map(tag =>
        '<' + tag + '><span data-maic-feedback>' + s + '</span></' + tag + '>').join('')
      + '<div class="katex"><span data-maic-feedback>' + s + '</span></div>'
      + '<p data-maic-bind="v" data-maic-feedback>' + s + '</p>';
    const doc = mount(html);
    expect(doc.body.textContent).toBe(s.repeat(11));
  });
});
