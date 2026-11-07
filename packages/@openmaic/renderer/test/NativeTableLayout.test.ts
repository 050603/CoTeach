import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PPTTableElement } from '@openmaic/dsl';
import { StaticTable } from '../src/elements/table/StaticTable';

const table: PPTTableElement = { id: 'table', type: 'table', left: 50, top: 150, width: 450, height: 280,
  rotate: 0, colWidths: [0.2, 0.8], cellMinHeight: 24, outline: { width: 1, color: '#888' }, rowHeights: [29, 54],
  data: [[{ id: 'head', text: '<p style="font-weight:700; color:#123456">完整表头</p>', colspan: 1, rowspan: 1 },
    { id: 'other', text: '另一列', colspan: 1, rowspan: 1 }],
  [{ id: 'body', text: '保留全部正文', colspan: 2, rowspan: 1, padding: '3px 8px', style: { fontsize: '18px' } }]] };

describe('measured native table playback contract', () => {
  it('matches production cell metrics, exact rich HTML and row minima without a second min-height container', () => {
    const html = renderToStaticMarkup(createElement(StaticTable, { elementInfo: { ...table, layoutVersion: 'measured-native-table-v1' } }));
    expect(html).toContain('line-height:1.55'); expect(html).toContain('padding:1px 5px');
    expect(html).toContain('padding:3px 8px'); expect(html).toContain('font-family:Noto Sans SC');
    expect(html).toContain('font-size:16px'); expect(html).toContain('font-size:18px');
    expect(html).toContain('height:29px'); expect(html).toContain('height:54px');
    expect(html).toContain('<p style="font-weight:700; color:#123456">完整表头</p>');
    expect(html).not.toContain('&nbsp;'); expect(html).not.toContain('min-height:');
    expect(html).toContain('class="slide-renderer-prose"');
    expect(html).toContain('colSpan="2"');
  });

  it('preserves the unmarked legacy inner-container and line-height behavior', () => {
    const html = renderToStaticMarkup(createElement(StaticTable, { elementInfo: table }));
    expect(html).toContain('line-height:1'); expect(html).toContain('min-height:25px');
    expect(html).not.toContain('line-height:1.55');
  });
});
