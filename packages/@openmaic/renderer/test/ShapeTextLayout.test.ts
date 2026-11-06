import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PPTShapeElement } from '../../dsl/src';
import { BaseShapeElement } from '../src/elements/shape/BaseShapeElement';

const shape: PPTShapeElement = { id: 'flow-card', type: 'shape', left: 30, top: 80, width: 220, height: 100,
  rotate: 0, viewBox: [220, 100], path: 'M0 0H220V100H0Z', fill: '#EFF6FF', fixedRatio: false,
  text: { content: '<p>共同前提<br>完整教学关系</p>', align: 'middle', defaultFontName: 'Noto Sans SC', defaultColor: '#334155' } };

describe('portable native shape text layout', () => {
  it.each([0, 20, 12.5])('uses an authored %ipx content inset while preserving native shape size and rich text', (padding) => {
    const html = renderToStaticMarkup(createElement(BaseShapeElement, { elementInfo: { ...shape, text: { ...shape.text!, padding } } }));
    expect(html).toContain(`padding:${padding}px`);
    expect(html).toContain('box-sizing:border-box');
    expect(html).toContain('width:220px;height:100px');
    expect(html).toContain('line-height:1.5');
    expect(html).toContain('<p>共同前提<br>完整教学关系</p>');
  });

  it.each([undefined, -1, NaN, Infinity, -Infinity, '20', null])('uses the legacy 10px inset for missing or invalid saved padding %s', (padding) => {
    const html = renderToStaticMarkup(createElement(BaseShapeElement, { elementInfo: { ...shape, text: { ...shape.text!, padding: padding as number } } }));
    expect(html).toContain('padding:10px');
    expect(html).toContain('box-sizing:border-box');
  });

  it('retains authored line-height and letter spacing within the same inset', () => {
    const html = renderToStaticMarkup(createElement(BaseShapeElement, { elementInfo: { ...shape, text: {
      ...shape.text!, padding: 20, lineHeight: 1.25, wordSpace: 2,
    } } }));
    expect(html).toContain('padding:20px');
    expect(html).toContain('line-height:1.25');
    expect(html).toContain('letter-spacing:2px');
  });
});
