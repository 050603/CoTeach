import type { PPTElement } from '@openmaic/dsl';

/** Shared by page selection and the trusted server-side content projection. */
export const MAX_LECTURE_REFERENCES = 8;

export type LectureReferenceElement = {
  elementId: string;
  type: 'text' | 'latex' | 'image' | 'chart' | 'table' | 'code' | 'shape';
  text: string;
};

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ensp: ' ', emsp: ' ', thinsp: ' ', ndash: '–', mdash: '—', bull: '•',
  middot: '·', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', times: '×', divide: '÷', plusmn: '±', minus: '−',
  le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', radic: '√', sum: '∑',
  prod: '∏', int: '∫', deg: '°', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ',
  epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', omega: 'ω',
  Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', rarr: '→', larr: '←', harr: '↔',
};

/** Keep the same content on browser and server, without creating a DOM. */
function plainText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z][\da-z]+);/gi, (entity, key: string) => {
      if (!key.startsWith('#')) return ENTITIES[key] ?? entity;
      const point = key[1]?.toLowerCase() === 'x'
        ? Number.parseInt(key.slice(2), 16)
        : Number.parseInt(key.slice(1), 10);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point)
        : entity;
    })
    .replace(/[\t \r]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Full element content; summaries shown in the UI may truncate this projection. */
export function lectureReferenceElement(element: PPTElement): LectureReferenceElement | null {
  let text: string;
  switch (element.type) {
    case 'text':
      text = plainText(element.content);
      if (!text) return null;
      break;
    case 'shape':
      text = plainText(element.text?.content ?? '');
      if (!text) return null;
      break;
    case 'latex':
      text = element.latex;
      break;
    case 'image':
      // The image source is resolved only by the authorized server-side page.
      text = element.name?.trim() || '图片';
      break;
    case 'chart':
      text = JSON.stringify({ chartType: element.chartType, data: element.data, options: element.options });
      break;
    case 'table':
      text = JSON.stringify({ rows: element.data.map((row) => row.map((cell) => ({
        text: plainText(cell.text), rowspan: cell.rowspan, colspan: cell.colspan,
      }))) });
      break;
    case 'code':
      text = JSON.stringify({ language: element.language, fileName: element.fileName, lines: element.lines });
      break;
    default:
      return null;
  }
  return { elementId: element.id, type: element.type, text };
}
