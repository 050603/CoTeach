export const INVALID_SPOKEN_SECTION_STRUCTURE = 'INVALID_GENERATED_SPOKEN_SECTION_STRUCTURE';

export class InvalidSpokenSectionStructure extends Error {}

export function isSpokenSectionRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** A syntactically valid JSON array can still contain non-page fragments. */
export function spokenSectionPagesIssue(value: unknown): string | undefined {
  if (!isSpokenSectionRecord(value)) return '小节创作需要 JSON 对象';
  if (!Array.isArray(value.pages) || !value.pages.length) return '小节首稿没有可执行页面，pages 必须是非空数组';
  const invalidPage = value.pages.findIndex((page) => !isSpokenSectionRecord(page));
  if (invalidPage >= 0) return `pages[${invalidPage}] 必须是 JSON 对象，不能包含字符串或其他页面片段`;
}
