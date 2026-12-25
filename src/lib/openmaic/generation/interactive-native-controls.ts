import { parse, type DefaultTreeAdapterTypes } from 'parse5';

// Restore only missing lifecycle attributes. An adopted widget may declare
// the reset as an ordinary control, in which case require an exact action
// token in its id and a distinct, explicitly named completion control.
export function bindDeclaredActivityButtons(html: string, widget: unknown, targets: readonly string[]) {
  if (!widget || typeof widget !== 'object') return html;
  const spec = widget as Record<string, unknown>;
  const idOf = (value: unknown) => value && typeof value === 'object' && 'id' in value
    && typeof value.id === 'string' ? value.id : undefined;
  const complete = idOf(spec.completionControl) ?? idOf(spec.completion);
  if (!complete || !targets.includes(complete)) return html;
  const controls = Array.isArray(spec.controls) ? spec.controls : [];
  const resets = controls.filter(c => c?.type === 'button' && /(?:^|[-_])reset(?:[-_]|$)/i.test(idOf(c) ?? ''));
  const reset = idOf(spec.resetControl) ?? idOf(spec.reset) ?? (resets.length === 1 && spec.resetBehavior ? idOf(resets[0]) : undefined);
  if (!reset || reset === complete || !targets.includes(reset)) return html;
  const elements: DefaultTreeAdapterTypes.Element[] = [];
  function walk(node: DefaultTreeAdapterTypes.Node) {
    if ('tagName' in node) elements.push(node);
    if ('childNodes' in node) node.childNodes.forEach(walk);
  }
  walk(parse(html, { sourceCodeLocationInfo: true }));
  const edits: { offset: number; name: string }[] = [];
  for (const [action, id] of [['reset', reset], ['complete', complete]]) {
    const matching = elements.filter(el => el.attrs.some(a => a.name === 'id' && a.value === id));
    const [button] = matching;
    if (matching.length !== 1 || button.tagName !== 'button' || !button.sourceCodeLocation?.startTag
      || button.namespaceURI !== 'http://www.w3.org/1999/xhtml'
      || !button.attrs.some(a => a.name === 'type' && a.value.toLowerCase() === 'button')
      || button.attrs.some(a => ['hidden', 'disabled', 'inert'].includes(a.name))) return html;
    const name = 'data-activity-' + action;
    const bound = elements.filter(el => el.attrs.some(a => a.name === name));
    if (bound.some(el => el !== button)) return html;
    if (!bound.length) edits.push({ offset: button.sourceCodeLocation.startTag.startOffset + '<button'.length, name });
  }
  for (const { offset, name } of edits.sort((a, b) => b.offset - a.offset)) {
    html = html.slice(0, offset) + ' ' + name + html.slice(offset);
  }
  return html;
}
