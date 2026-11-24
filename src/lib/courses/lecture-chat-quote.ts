import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

type Node = DefaultTreeAdapterTypes.ChildNode;

/** Show the textbook's own figure labels as plain text and preserve surrounding prose. */
export function readableLectureQuote(quote: string): string {
  if (!/<svg[\s>]/iu.test(quote)) return quote;
  const figures: Array<{ start: number; end: number; label: string }> = [];
  function readLabels(node: Node, insideLabel = false): string {
    if ('value' in node) return insideLabel ? node.value : '';
    if (!('tagName' in node) || ['defs', 'script', 'style', 'metadata', 'foreignObject'].includes(node.tagName)) return '';
    const label = insideLabel || ['title', 'desc', 'text'].includes(node.tagName);
    return node.childNodes.map(child => readLabels(child, label)).join(label ? '' : '\n');
  }
  function visit(node: Node): void {
    if (!('tagName' in node)) return;
    if (node.tagName === 'svg' && node.sourceCodeLocation) {
      const title = node.attrs.find(attr => attr.name === 'aria-label')?.value.trim();
      const labels = [...new Set([title ?? '', ...readLabels(node).split('\n')].map(line => line.trim()).filter(Boolean))];
      figures.push({ start: node.sourceCodeLocation.startOffset, end: node.sourceCodeLocation.endOffset,
        label: labels.length ? `教材插图文字：${labels.join(' · ')}` : '教材插图（图中无文字标注）' });
    } else node.childNodes.forEach(visit);
  }
  parseFragment(quote, { sourceCodeLocationInfo: true }).childNodes.forEach(visit);
  let result = quote;
  for (const { start, end, label } of figures.reverse()) {
    const before = result.slice(0, start);
    const after = result.slice(end);
    result = before + (/\S$/u.test(before) ? '\n' : '') + label + (/^\S/u.test(after) ? '\n' : '') + after;
  }
  return result;
}
