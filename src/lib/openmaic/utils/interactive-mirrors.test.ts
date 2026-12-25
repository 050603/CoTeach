import { afterEach, describe, expect, it } from 'vitest';
import { interactiveMirrorMarkup } from './interactive-mirrors';

function run(fragment: string) {
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = fragment + interactiveMirrorMarkup(fragment);
  new Function('window', 'document', doc.querySelector('script')!.textContent!)(iframe.contentWindow, doc);
  if (doc.readyState === 'loading') doc.dispatchEvent(new Event('DOMContentLoaded'));
  return doc;
}

describe('interactive text mirrors', () => {
  afterEach(() => document.body.replaceChildren());

  it('leaves all legacy documents alone', () => {
    expect(interactiveMirrorMarkup('<span data-sync="value">old</span>')).toBe('');
  });

  it('copies exact text on input, SVG replacement and restoration without interpreting HTML', async () => {
    const svg = '<svg><text>v = <tspan data-maic-bind="rate"></tspan></text></svg>';
    const doc = run('<output id="rate">0.25</output><span data-maic-bind="rate"></span><div>' + svg + '</div>');
    const values = () => Array.from(doc.querySelectorAll('[data-maic-bind]'), el => el.textContent);
    expect(values()).toEqual(['0.25', '0.25']);
    doc.getElementById('rate')!.textContent = '<b>1.50</b>';
    await Promise.resolve();
    expect(values()).toEqual(['<b>1.50</b>', '<b>1.50</b>']);
    expect(doc.querySelector('b')).toBeNull();
    doc.querySelector('div')!.innerHTML = svg;
    await Promise.resolve();
    expect(values()[1]).toBe('<b>1.50</b>');
    doc.getElementById('rate')!.firstChild!.nodeValue = '0.25';
    await Promise.resolve();
    expect(values()).toEqual(['0.25', '0.25']);
  });

  it.each([['初始', '当前'], ['Baseline', 'Current reading']])('keeps the %s row when two rows share a live binding', async (start, now) => {
    const row = (heading: string, id: string, initial: string) =>
      `<tr><th scope="row">${heading}</th><td><span data-maic-bind="${id}">${initial}</span> m</td></tr>`;
    const doc = run('<output id="distance">12</output><output id="ref">8</output><table><tbody>'
      + row(start, 'distance', '12') + row(now, 'distance', '12') + '</tbody></table><table><tbody>'
      + row(start, 'ref', '8') + row(now, 'distance', '12') + '</tbody></table>');
    expect(doc.querySelectorAll('td [data-maic-bind]')).toHaveLength(3);
    for (const value of ['15', '10', '12']) {
      doc.getElementById('distance')!.textContent = value;
      doc.getElementById('ref')!.textContent = '7';
      await Promise.resolve();
      expect(Array.from(doc.querySelectorAll('td span'), el => el.textContent)).toEqual(['12', value, '7', value]);
    }
  });

  it('never rewrites a control, rich content, ambiguous source, missing source or a cycle', async () => {
    const markup = '<output id="r">42</output><button data-maic-bind="r">Run</button>'
      + '<span data-maic-bind="r"><i>label</i></span><span data-maic-bind="absent">-</span>'
      + '<span id="a" data-maic-bind="b">A</span><span id="b" data-maic-bind="a">B</span>'
      + '<b id="dup">1</b><b id="dup">2</b><span data-maic-bind="dup">?</span>';
    const doc = run(markup);
    await Promise.resolve();
    expect(doc.body.innerHTML.split('<script')[0]).toBe(markup);
  });
});
