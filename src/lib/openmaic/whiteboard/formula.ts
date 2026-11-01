import katex from 'katex';

/** Shared by the native projection and server-side natural-size measurement. */
export const WHITEBOARD_FORMULA_FONT_SIZE = 28;

export function renderWhiteboardFormulaHtml(latex: string): string {
  return `<span style="font-size:${WHITEBOARD_FORMULA_FONT_SIZE}px">${katex.renderToString(latex, {
    throwOnError: true,
    trust: false,
    strict: 'ignore',
    maxExpand: 1000,
    displayMode: true,
    output: 'html',
  })}</span>`;
}
