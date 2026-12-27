import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
const attr = (el: Element, name: string) => el.attrs.find(a => a.name === name)?.value;

/**
 * A label's "for" must resolve to its control. When an inert layout wrapper
 * repeats the enclosed control's ID, both getElementById and the browser's
 * label algorithm stop at the wrapper. Use HTML source spans, as in OpenMAIC's
 * interactive post-processor, so scripts, examples and CSS stay byte-identical.
 * Never choose between two inputs, rename script targets or edit saved pages.
 */
export function repairControlBindings(html: string): string {
  if (!/<label\b/i.test(html) || !/<(?:input|select|textarea)\b/i.test(html)) return html;
  const ids = new Map<string, Element[]>();
  const labels = new Set<string>();
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html, { sourceCodeLocationInfo: true })];
  while (pending.length) {
    const node = pending.pop()!;
    if ('tagName' in node) {
      const id = attr(node, 'id');
      if (id) {
        const group = ids.get(id) ?? [];
        group.push(node);
        ids.set(id, group);
      }
      if (node.tagName === 'label') {
        const target = attr(node, 'for');
        if (target) labels.add(target);
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) pending.push(child);
  }

  const patches: { startOffset: number; endOffset: number }[] = [];
  for (const id of labels) {
    const pair = ids.get(id);
    if (pair?.length !== 2) continue;
    const [wrapper, control] = pair;
    if (!['div', 'span'].includes(wrapper.tagName) || !['input', 'select', 'textarea'].includes(control.tagName)
      || attr(control, 'type')?.toLowerCase() === 'hidden'
      || wrapper.attrs.some(a => !['class', 'id', 'style'].includes(a.name))
      || html.includes('#' + id)) continue;
    let parent = control.parentNode;
    while (parent && parent !== wrapper && 'parentNode' in parent) parent = parent.parentNode;
    const range = wrapper.sourceCodeLocation?.attrs?.id;
    if (parent === wrapper && range) patches.push(range);
  }
  for (const { startOffset, endOffset } of patches.sort((a, b) => b.startOffset - a.startOffset)) {
    html = html.slice(0, startOffset) + html.slice(endOffset);
  }
  return html;
}
