import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
const attr = (el: Element, name: string) => el.attrs.find(item => item.name === name)?.value;
function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
}

/** Recover lost wiring only when the adopted plan and the actual markup
 * independently identify one object. No new control, handler or model is
 * synthesized. The caller rechecks the entire contract and runs the page. */
export function recoverExplorationTargets(html: string, widget: unknown, targets: readonly string[]) {
  if (!widget || typeof widget !== 'object') return html;
  const plan = widget as Record<string, unknown>;
  const declared = entries(plan.directManipulationTargets);
  const resets = entries(plan.controls).filter(c => c.type === 'reset');
  if (!declared.length && !resets.length) return html;
  const elements: Element[] = [];
  const blocked = new Set<Element>();
  function walk(node: DefaultTreeAdapterTypes.Node, inert = false) {
    if ('tagName' in node) {
      elements.push(node);
      inert ||= ['hidden', 'disabled', 'inert'].some(name => attr(node, name) !== undefined)
        || attr(node, 'aria-hidden') === 'true' || attr(node, 'aria-disabled') === 'true';
      if (inert) blocked.add(node);
    }
    if ('childNodes' in node) node.childNodes.forEach(child => walk(child, inert));
  }
  walk(parse(html, { sourceCodeLocationInfo: true }));
  const edits = new Map<number, string>();
  const insert = (node: Element, field: string) => {
    const tag = node.sourceCodeLocation?.startTag;
    if (!tag || blocked.has(node) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
    edits.set(tag.startOffset + 1 + node.tagName.length, field);
  };
  const models = elements.filter(el => attr(el, 'data-maic-model') !== undefined);
  if (models.length === 1 && ['section', 'div'].includes(models[0].tagName) && attr(models[0], 'id') === undefined) {
    const label = attr(models[0], 'aria-label');
    const bindings = declared.filter(d => d.label === label);
    const id = bindings[0]?.id;
    if (label?.trim() && bindings.length === 1 && typeof id === 'string' && /^[a-zA-Z][\w-]{0,120}$/.test(id)
      && targets.includes(id) && declared.filter(d => d.id === id).length === 1
      && !elements.some(el => attr(el, 'id') === id)
      && ![...entries(plan.controls), ...entries(plan.readouts)].some(c => c.id === id)) {
      insert(models[0], 'id="' + id + '"');
    }
  }
  // A reset can be a utility outside the narrated teaching targets. Require
  // agreement between the authored action, widget config and native button.
  const resetId = resets[0]?.id;
  if (resets.length === 1 && typeof resetId === 'string' && resetId.trim()
    && !plan.resetControl && !plan.reset && entries(plan.controls).filter(c => c.id === resetId).length === 1
    && !elements.some(el => attr(el, 'data-activity-reset') !== undefined)) {
    const configs = elements.filter(el => attr(el, 'id') === 'widget-config');
    const config = configs[0];
    const text = config?.childNodes[0];
    if (configs.length === 1 && config.tagName === 'script' && attr(config, 'type') === 'application/json'
      && text && 'value' in text) {
      let controls: Record<string, unknown>[];
      try { controls = entries(JSON.parse(text.value)?.model?.controls); } catch { return html; }
      const matches = elements.filter(el => attr(el, 'id') === resetId);
      const button = matches[0];
      const resetActions = controls.filter(c => c.action === 'reset');
      if (matches.length === 1 && button.tagName === 'button' && attr(button, 'type')?.toLowerCase() === 'button'
        && attr(button, 'data-activity-complete') === undefined && resetActions.length === 1
        && resetActions[0].id === resetId && controls.filter(c => c.id === resetId).length === 1) {
        insert(button, 'data-activity-reset');
      }
    }
  }
  for (const [offset, field] of [...edits].sort(([a], [b]) => b - a)) {
    html = html.slice(0, offset) + ' ' + field + html.slice(offset);
  }
  return html;
}
