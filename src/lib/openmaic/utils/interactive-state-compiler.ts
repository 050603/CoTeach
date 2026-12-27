import acorn from 'next/dist/compiled/acorn/acorn.js';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

// A selector may edit just one cell of a larger model. When the document
// declares no adapter, bind only fixed choices also present in its UI. This
// runs during course assembly, never on the client or against stored HTML.
type Node = {
  type: string; start: number; end: number; name?: string; value?: unknown; computed?: boolean;
  id?: Node; init?: Node; property?: Node; object?: Node; left?: Node; right?: Node;
  callee?: Node; arguments?: Node[]; expression?: Node; body?: Node | Node[];
  declarations?: Node[]; elements?: Node[]; params?: Node[]; key?: Node; properties?: Node[];
  async?: boolean; generator?: boolean; kind?: string; operator?: string;
};
const identifier = (v?: Node) => v?.type === 'Identifier' ? v.name : undefined;
const member = (v?: Node) => v?.type === 'MemberExpression' && !v.computed ? identifier(v.property) : undefined;
const literal = (v?: Node) => v?.type === 'Literal' ? v.value : undefined;
const validName = (s: string) => /^[a-zA-Z_$][\w$]{0,63}$/.test(s)
  && !/password|token|secret|credential|api.?key|passcode|private|answer|__proto__|constructor|prototype/i.test(s);
function statements(v?: Node): Node[] { return Array.isArray(v?.body) ? v.body : []; }
function walk(v: unknown, visit: (node: Node) => boolean | void) {
  if (Array.isArray(v)) { for (const child of v) walk(child, visit); return; }
  if (!v || typeof v !== 'object' || !('type' in v) || typeof v.type !== 'string') return;
  if (visit(v as Node) === false) return;
  for (const child of Object.values(v)) walk(child, visit);
}

function listener(node: Node) {
  if (node.type !== 'CallExpression' || member(node.callee) !== 'addEventListener') return;
  const [event, fn] = node.arguments ?? [];
  if (fn && ['FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type) && fn.body && !Array.isArray(fn.body)
    && !fn.async && !fn.generator) return { event: literal(event), body: fn.body };
}

// Follow rendering helpers, but not callbacks they install. In particular a
// restored snapshot must never synthesize a click, submit, run, or navigate.
const drawMethods = new Set(('getElementById querySelector querySelectorAll createElement createElementNS setAttribute '
  + 'appendChild removeChild replaceChildren forEach map indexOf entries join slice push includes').split(' '));
function rendererReads(draw: string, functions: Map<string, Node>) {
  const seen = new Set<string>(), reads = new Set<string>();
  let safe = true, visibleWrite = false;
  function scan(name: string) {
    if (seen.has(name)) return;
    seen.add(name);
    const fn = functions.get(name);
    if (!fn || fn.async || fn.generator) { safe = false; return; }
    walk(fn.body, node => {
      if (!safe) return false;
      if (node.type === 'Identifier' && node.name) reads.add(node.name);
      if (node.type === 'CallExpression') {
        if (listener(node)) return false;
        const method = member(node.callee), call = identifier(node.callee);
        if (call && functions.has(call)) scan(call);
        else if (method && drawMethods.has(method)) {
          if (method === 'appendChild' || method === 'replaceChildren') visibleWrite = true;
        } else if (call !== 'String' && call !== 'Number') safe = false;
      } else if (node.type === 'AssignmentExpression') {
        const prop = member(node.left);
        if (prop === 'innerHTML' || prop === 'textContent') visibleWrite = true;
        else if (prop !== 'value') safe = false;
      } else if (['NewExpression', 'ImportExpression', 'TaggedTemplateExpression', 'AwaitExpression'].includes(node.type)) safe = false;
    });
  }
  scan(draw);
  return safe && visibleWrite ? reads : undefined;
}

type Domain = { select: string } | { index: number } | { attribute: string };
type Field = { expression: string; domain: Domain; array: boolean };
function bindScope(body: Node, source: string) {
  const statementsHere = statements(body);
  const functions = new Map<string, Node>(), declared = new Map<string, Node>();
  for (const stmt of statementsHere) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id?.name) functions.set(stmt.id.name, stmt);
    for (const d of stmt.declarations ?? []) if (d.id?.name && d.init) declared.set(d.id.name, d.init);
  }
  const initialCalls = statementsHere.flatMap(s => {
    const call = s.expression, name = identifier(call?.callee);
    return call?.type === 'CallExpression' && !call.arguments?.length && name && validName(name)
      && functions.get(name)?.params?.length === 0 ? [name] : [];
  });
  if (initialCalls.length !== 1) return;
  const draw = initialCalls[0]!;
  const reads = rendererReads(draw, functions);
  if (!reads) return;
  const slice = (v: Node) => source.slice(v.start, v.end);
  const attributes = new Map<string, string>();
  const edits: Node[] = [];
  walk(body, node => {
    // Match a rendered region's data attribute to the very expression its
    // selection handler writes. No coordinates, selector or code cross frames.
    if (node.type === 'Property' && typeof literal(node.key) === 'string' && node.value && typeof node.value === 'object') {
      const attr = String(literal(node.key));
      if (/^data-[a-z][a-z0-9-]{0,40}$/.test(attr)) {
        const key = slice(node.value as Node);
        attributes.set(key, attributes.has(key) && attributes.get(key) !== attr ? '' : attr);
      }
    }
    const handler = listener(node);
    if (!handler || !['change', 'input', 'click'].includes(String(handler.event))) return;
    const actions = statements(handler.body).map(s => s.expression);
    if (!actions.some(a => a?.type === 'CallExpression' && identifier(a.callee) === draw)) return;
    for (const a of actions) if (a?.type === 'AssignmentExpression' && a.operator === '=') edits.push(a);
  });
  function selectId(v: Node) {
    const target = declared.get(identifier(v.object) ?? '');
    if (member(v) === 'value' && member(target?.callee) === 'getElementById' && identifier(target?.callee?.object) === 'document') {
      const id = literal(target?.arguments?.[0]);
      if (typeof id === 'string' && /^[\w.-]{1,80}$/.test(id) && validName(id.replace(/[-.]/g, '_'))) return id;
    }
  }
  const controls = new Set<string>();
  function domain(v: Node): Domain | undefined {
    const id = selectId(v);
    if (id) { controls.add(id); return { select: id }; }
    if (member(v.callee) === 'indexOf') {
      const n = declared.get(identifier(v.callee?.object) ?? '')?.elements?.length;
      const input = v.arguments?.[0] && selectId(v.arguments[0]);
      if (input && n && n <= 128) { controls.add(input); return { index: n }; }
    }
    const key = member(v);
    if (key && validName(key) && member(v.object) === 'dataset' && /^[a-z]+$/.test(key)) return { attribute: 'data-' + key };
    const attr = attributes.get(slice(v));
    if (attr && v.type === 'BinaryExpression') return { attribute: attr };
  }
  const fields = new Map<string, Field>();
  const required = new Set<string>();
  for (const { left, right } of edits) {
    if (!left || !right) continue;
    const name = identifier(left) ?? identifier(left.object);
    if (!name || !reads.has(name) || !declared.has(name) || !validName(name)) continue;
    let seed = declared.get(name)!;
    const array = left.computed === true;
    let expression = name;
    if (array) {
      if (member(seed.callee) === 'slice') seed = declared.get(identifier(seed.callee?.object) ?? '') ?? seed;
      if (!seed.elements?.length || seed.elements.length > 128 || !seed.elements.every(el => typeof literal(el) === 'string')) continue;
    } else if (member(left)) {
      const property = member(left)!;
      const p = seed.properties?.find(q => !q.computed && q.kind === 'init' && identifier(q.key) === property);
      if (!p || !validName(property) || !reads.has(property)) continue;
      seed = p.value as Node;
      expression += '.' + property;
    }
    if (!array && !['number', 'string'].includes(typeof literal(seed))) continue;
    required.add(expression);
    const options = domain(right);
    if (options) {
      const earlier = fields.get(expression);
      if (earlier && JSON.stringify(earlier.domain) !== JSON.stringify(options)) return;
      fields.set(expression, { expression, domain: options, array });
    }
  }
  if (!controls.size || fields.size !== required.size || fields.size < 2 || fields.size > 16) return;
  const slots = Array.from(fields.values());
  const read = slots.map(f => f.expression).join(',');
  const assign = slots.map(({ expression, array }, i) => array
    ? expression + '.splice(0,' + expression + '.length,...__maicValues[' + i + ']);'
    : expression + '=__maicValues[' + i + '];').join('');
  return '\n;(' + choiceAdapter + ')(()=>[' + read + '],(__maicValues)=>{' + assign + '},' + draw + ','
    + JSON.stringify(slots.map(f => f.domain)) + ',' + JSON.stringify([...controls]) + ');\n';
}

/** No history or private fields are sent. Only indexes into the local page's
 * fixed UI choices survive a snapshot. Rebuild the whole edit buffer before
 * painting it once, with no synthetic input or pointer events. */
const choiceAdapter = String.raw`function(read, write, paint, sources, ids) {
  const api = window.__maicSync;
  if (!api || api.registered || document.querySelector('[data-sync],[data-sync-region],form,input,textarea,[contenteditable]')) return;
  const selects = ids.map(id => document.getElementById(id));
  if (selects.length !== document.querySelectorAll('select').length ||
      selects.some(el => !el || el.tagName !== 'SELECT' || el.multiple || el.closest('[hidden],[inert]') ||
        el.options.length > 128 || /password|token|secret|credential|api.?key|passcode|cc-/i.test(el.name + ' ' + el.autocomplete))) return;
  const seed = read();
  const domains = sources.map((source, i) => {
    if (source.index) return Array.from({length: source.index}, (_, i) => i);
    if (source.select) {
      const el = document.getElementById(source.select);
      return selects.includes(el) ? Array.from(el.options, o => o.value) : [];
    }
    const attr = source.attribute;
    const targets = document.querySelectorAll('[role=button][' + attr + '],button[aria-pressed][' + attr + ']');
    const values = Array.from(targets, el => el.getAttribute(attr));
    return Array.from(new Set(typeof seed[i] === 'number' ? values.map(Number) : values));
  });
  if (domains.some(d => !d.length || d.length > 128 || d.some(v => typeof v === 'number' && !Number.isSafeInteger(v)))) return;
  const counts = seed.map(v => Array.isArray(v) ? v.length : 1);
  const size = counts.reduce((n, v) => n + v, 0) + selects.length;
  function capture() {
    const values = read();
    const indexes = selects.map(el => el.selectedIndex);
    for (let i = 0; i < domains.length; i++) {
      const row = Array.isArray(seed[i]) ? values[i] : [values[i]];
      if (!Array.isArray(row) || row.length !== counts[i]) return null;
      for (const value of row) indexes.push(domains[i].indexOf(value));
    }
    return indexes.includes(-1) ? null : { indexes };
  }
  if (!capture()) return;
  api.register({ capture, restore({indexes}) {
    if (!Array.isArray(indexes) || indexes.length !== size ||
        !indexes.every(i => Number.isSafeInteger(i) && i >= 0) ||
        selects.some((el, i) => !el.isConnected || indexes[i] >= el.options.length)) return;
    const values = [];
    let offset = selects.length;
    for (let i = 0; i < domains.length; i++) {
      const cells = [];
      for (let n = 0; n < counts[i]; n++) {
        const key = indexes[offset++];
        if (key >= domains[i].length) return;
        cells.push(domains[i][key]);
      }
      values.push(Array.isArray(seed[i]) ? cells : cells[0]);
    }
    selects.forEach((el, i) => { el.selectedIndex = indexes[i]; });
    write(values);
    paint();
  }});
}`;

export function bindInteractiveState(html: string): string {
  if (!html.includes('DOMContentLoaded') || !/<select\b/i.test(html)
    || /__maicSync|__maicValues|\bmaic\s*\.\s*mount\b|data-sync\b/.test(html)) return html;
  try {
    const bindings: { at: number; code: string }[] = [];
    function visit(node: DefaultTreeAdapterTypes.Node) {
      if ('tagName' in node && node.tagName === 'script' && !node.attrs.some(a => a.name === 'src' || a.name === 'type' && !/^text\/javascript$/i.test(a.value))) {
        const loc = node.sourceCodeLocation;
        if (!loc?.startTag || !loc.endTag) return;
        const offset = loc.startTag.endOffset;
        const source = html.slice(offset, loc.endTag.startOffset);
        if (!source.includes('DOMContentLoaded')) return;
        const program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' }) as Node;
        for (const stmt of statements(program)) {
          const root = stmt.expression && listener(stmt.expression);
          if (root?.event !== 'DOMContentLoaded' || root.body.type !== 'BlockStatement'
            || !['document', 'window'].includes(identifier(stmt.expression?.callee?.object) ?? '')) continue;
          const code = bindScope(root.body, source);
          if (code) bindings.push({ at: offset + root.body.end - 1, code });
        }
      }
      if ('childNodes' in node) node.childNodes.forEach(visit);
    }
    visit(parse(html, { sourceCodeLocationInfo: true }));
    if (bindings.length !== 1) return html;
    const [{ at, code }] = bindings;
    return html.slice(0, at) + code + html.slice(at);
  } catch { return html; }
}
