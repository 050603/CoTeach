// @vitest-environment node
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import type { PPTTextElement } from '@openmaic/dsl';
import { launchSlideBrowser } from '@/lib/openmaic/generation/slide-browser';
import { BaseTextElement as PlayerTextElement } from './components/element/TextElement/BaseTextElement';
import { BaseTextElement as SharedTextElement } from '../../../../packages/@openmaic/renderer/src/elements/text/BaseTextElement';
import { SLIDE_RENDERER_STYLES } from '../../../../packages/@openmaic/renderer/src/styles';
import { TextElement as EditableTextElement } from './components/element/TextElement';
import textElementStyles from './components/element/TextElement/text-element.module.css';

const paragraphSpacingCss = readFileSync(new URL('./components/element/TextElement/text-element.module.css', import.meta.url), 'utf8')
  .replaceAll('.paragraphSpacing', `.${textElementStyles.paragraphSpacing}`);

vi.mock('@openmaic/lib/hooks/use-canvas-operations', () => ({
  useCanvasOperations: () => ({ updateElement: vi.fn(), deleteElement: vi.fn() }),
}));
vi.mock('@openmaic/lib/hooks/use-history-snapshot', () => ({
  useHistorySnapshot: () => ({ addHistorySnapshot: vi.fn() }),
}));
// Exercise the editor's actual box layout here; its live ProseMirror updates
// and persistence are covered by text-element-lifecycle.test.tsx.
vi.mock('./components/element/ProsemirrorEditor', () => ({
  ProsemirrorEditor: ({ value }: { value: string }) => createElement('div', {
    dangerouslySetInnerHTML: { __html: value },
  }),
}));

const shortContent = '<p style="font-size:20px;margin:0">关系说明</p>';
const baseElement: PPTTextElement = {
  id: 'explanation', type: 'text', left: 40, top: 30, width: 320, height: 160, rotate: 0,
  content: shortContent, fill: '#eef2f6', opacity: 0.6,
  defaultFontName: 'Arial', defaultColor: '#15243b', lineHeight: 1.5,
  outline: { width: 1, color: '#334455', style: 'solid' },
};

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await launchSlideBrowser();
  page = await browser.newPage();
}, 30_000);
afterAll(async () => { await browser?.close(); });

for (const [label, Component] of [['classroom player', PlayerTextElement], ['shared renderer', SharedTextElement], ['slide editor', EditableTextElement]] as const) {
  describe(`${label} text box layout`, () => {
    async function measure(overrides: Partial<PPTTextElement> = {}, scale = 1) {
      const html = renderToStaticMarkup(createElement(Component, { elementInfo: { ...baseElement, ...overrides } }));
      await page.setContent(`<!doctype html><style>
        ${SLIDE_RENDERER_STYLES}
        ${paragraphSpacingCss}
        body { margin:0; }
        #stage { position:relative; width:1000px; height:563px; transform:scale(${scale}); transform-origin:top left; }
        .element-outline { position:absolute; top:0; left:0; overflow:visible; }
        .drag-handler { position:absolute; height:10px; }
      </style><div id="stage">${html}</div>`);
      return page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('.base-element-text, .editable-element-text')!;
        const wrapper = root.querySelector<HTMLElement>('.rotate-wrapper')!;
        const content = root.querySelector<HTMLElement>('.element-content')!;
        const paragraphs = [...content.querySelectorAll('p')];
        const box = (element: Element) => {
          const { top, right, bottom, left, width, height } = element.getBoundingClientRect();
          return { top, right, bottom, left, width, height };
        };
        return {
          root: box(root), wrapper: box(wrapper), content: box(content),
          outline: box(root.querySelector('.element-outline')!),
          first: box(paragraphs[0]), last: box(paragraphs.at(-1)!),
          paragraphs: paragraphs.map(box),
          paragraphMargins: paragraphs.map((paragraph) => getComputedStyle(paragraph).marginBottom),
          fill: getComputedStyle(wrapper).backgroundColor,
          opacity: getComputedStyle(root).opacity,
          rootOverflow: getComputedStyle(root).overflow,
          wrapperOverflow: getComputedStyle(wrapper).overflow,
        };
      });
    }

    it.each([undefined, 'top', 'middle', 'bottom'] as const)('respects vertical alignment %s while keeping the full background and border', async (vAlign) => {
      const result = await measure({ vAlign });
      const topGap = result.first.top - result.root.top;
      const bottomGap = result.root.bottom - result.last.bottom;
      if (vAlign === 'middle') expect(topGap).toBeCloseTo(bottomGap, 2);
      else if (vAlign === 'bottom') expect(bottomGap).toBeCloseTo(10, 2);
      else expect(topGap).toBeCloseTo(10, 2);
      expect(result.wrapper).toEqual(result.root);
      expect(result.outline).toEqual(result.root);
      expect(result.fill).toBe('rgb(238, 242, 246)');
      expect(result.opacity).toBe('0.6');
    });

    it.each(['middle', 'bottom'] as const)('keeps all overflowing text visible from its first line for %s', async (vAlign) => {
      const content = Array.from({ length: 7 }, (_, index) =>
        `<p style="font-size:20px;margin:0">第${index + 1}行完整内容</p>`).join('');
      const result = await measure({ vAlign, content });
      expect(result.content.top).toBeCloseTo(result.root.top, 2);
      expect(result.first.top - result.root.top).toBeCloseTo(10, 2);
      expect(result.content.height).toBeCloseTo(230, 2);
      expect(result.last.bottom).toBeGreaterThan(result.root.bottom);
      expect(result.rootOverflow).toBe('visible');
      expect(result.wrapperOverflow).toBe('visible');
    });

    it.each([undefined, 0, 12])('uses paragraphSpace %s between paragraphs and keeps the last paragraph flush', async (paragraphSpace) => {
      const content = ['第一段', '第二段', '最后一段'].map((text) => `<p style="font-size:20px">${text}</p>`).join('');
      const result = await measure({ vAlign: 'middle', paragraphSpace, content });
      const spacing = paragraphSpace ?? 5;
      expect(result.paragraphMargins).toEqual([`${spacing}px`, `${spacing}px`, '0px']);
      expect(result.paragraphs[1].top - result.paragraphs[0].bottom).toBeCloseTo(spacing, 2);
      expect(result.paragraphs[2].top - result.paragraphs[1].bottom).toBeCloseTo(spacing, 2);
      expect(result.content.height).toBeCloseTo(110 + spacing * 2, 2);
      expect(result.first.top - result.root.top).toBeCloseTo(result.root.bottom - result.last.bottom, 2);
    });

    it('keeps centered text, background and outline in the same coordinates when scaled', async () => {
      const result = await measure({ vAlign: 'middle' }, 0.5);
      expect(result.wrapper.height).toBeCloseTo(80, 2);
      expect(result.first.top - result.root.top).toBeCloseTo(result.root.bottom - result.last.bottom, 2);
      expect(result.outline).toEqual(result.root);
    });

    it('rotates the full background and border around the same text box', async () => {
      const result = await measure({ vAlign: 'middle', rotate: 25 });
      expect(result.wrapper.width).toBeGreaterThan(result.root.width);
      expect(result.outline).toEqual(result.wrapper);
    });
  });
}
