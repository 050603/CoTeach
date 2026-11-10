/** A model quote identifies an actual text range, not an entire paragraph.
 * Normalize presentation differences while retaining offsets into the original
 * text so surrounding answers and formatting can stay untouched.
 */
export function resolveDocumentTextTarget(documentText: string, targetText: string):
  | { ok: true; from: number; to: number; text: string }
  | { ok: false; reason: 'missing' | 'ambiguous' } {
  const normalize = (value: string) => {
    let text = '';
    const starts: number[] = [], ends: number[] = [];
    let offset = 0;
    for (const character of value) {
      const normalized = character.normalize('NFKC')
        .replace(/[\s\u200b-\u200d\ufeff]/gu, '')
        .replace(/[“”]/gu, '"').replace(/[‘’]/gu, "'")
        .replace(/[‐‑‒–—−]/gu, '-');
      text += normalized;
      for (let index = 0; index < normalized.length; index++) {
        starts.push(offset);
        ends.push(offset + character.length);
      }
      offset += character.length;
    }
    return { text, starts, ends };
  };
  const document = normalize(documentText), target = normalize(targetText).text;
  if (!target) return { ok: false, reason: 'missing' };
  const matches: number[] = [];
  for (let index = document.text.indexOf(target); index >= 0; index = document.text.indexOf(target, index + 1)) matches.push(index);
  if (!matches.length) return { ok: false, reason: 'missing' };
  // Preserve an unambiguous complete block quote when the same words also
  // occur inside a different paragraph. Both adapters separate blocks by \n.
  const complete = matches.filter(index => {
    const from = document.starts[index], to = document.ends[index + target.length - 1];
    const next = index + target.length;
    return (index === 0 || documentText.slice(document.ends[index - 1], from).includes('\n'))
      && (next === document.text.length || documentText.slice(to, document.starts[next]).includes('\n'));
  });
  const candidates = complete.length === 1 ? complete : matches;
  if (candidates.length !== 1) return { ok: false, reason: 'ambiguous' };
  const index = candidates[0];
  const from = document.starts[index], to = document.ends[index + target.length - 1];
  return { ok: true, from, to, text: documentText.slice(from, to) };
}
