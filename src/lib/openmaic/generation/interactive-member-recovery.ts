import acorn from 'next/dist/compiled/acorn/acorn.js';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { inspectInteractiveDocument } from './interactive-lifecycle-contract';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';

// Only an existing field projection may be restored. Both the output key
// and a separate executable reference to the same plain property path must
// corroborate the join. Comments, text and references on other objects do not.
function isConfirmedRead(tree: unknown, source: string, start: number, name: string) {
  const paths: string[] = [];
  let projection: string | undefined;
  function visit(node: unknown) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isNode(node)) return;
    if (node.type === 'MemberExpression' && !node.computed && isNode(node.property)
      && node.property.type === 'Identifier' && node.property.name === name && node.property.start !== start) {
      paths.push(source.slice(node.start, node.end));
    }
    if (node.type === 'Property' && !node.computed && node.kind === 'init'
      && isNode(node.key) && node.key.type === 'Identifier' && node.key.name === name) {
      let value = node.value;
      while (isNode(value) && value.type === 'UnaryExpression' && value.operator === '!') value = value.argument;
      if (isNode(value) && value.type === 'MemberExpression' && !value.computed
        && isNode(value.property) && value.property.type === 'Identifier'
        && value.property.start === start && value.property.name === name) {
        projection = source.slice(value.start, value.end);
      }
    }
    Object.values(node).forEach(visit);
  }
  visit(tree);
  return projection && /^[$A-Z_a-z][$\w]*(?:\.[$A-Z_a-z][$\w]*)+$/.test(projection) && paths.includes(projection);
}

function joinAtParseError(source: string, sourceType: 'module' | 'script') {
  const options = { ecmaVersion: 'latest', sourceType } as const;
  try {
    acorn.parse(source, options);
    return;
  } catch (error) {
    if (!(error instanceof SyntaxError) || !('pos' in error) || typeof error.pos !== 'number'
      || !error.message.startsWith('Unexpected token')) return;
    const left = /\.([$A-Z_a-z][$\w]*)([ \t]+)$/.exec(source.slice(0, error.pos));
    const right = /^[$A-Z_a-z][$\w]*/.exec(source.slice(error.pos));
    if (!left || !right) return;
    const candidate = source.slice(0, error.pos - left[2].length) + source.slice(error.pos);
    const tree = acorn.parse(candidate, options);
    if (isConfirmedRead(tree, candidate, left.index + 1, left[1] + right[0])) return candidate;
  }
}

/** Try a single whitespace deletion in an invalid inline script. The caller
 * still applies the full teaching-target, lifecycle and browser checks. */
export function recoverSplitInteractiveMember(html: string): string {
  let candidate: string | undefined;
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ('tagName' in node && node.tagName === 'script' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const attrs = new Map(node.attrs.map(a => [a.name, a.value]));
      const type = (attrs.get('type') ?? '').trim().toLowerCase();
      const location = node.sourceCodeLocation;
      if (attrs.has('src') || attrs.has('nomodule') || attrs.has('language')
        || !['', 'module', 'text/javascript', 'application/javascript'].includes(type)
        || !location?.startTag || !location.endTag) return;
      const start = location.startTag.endOffset, end = location.endTag.startOffset;
      const revised = joinAtParseError(html.slice(start, end), type === 'module' ? 'module' : 'script');
      if (revised) candidate = html.slice(0, start) + revised + html.slice(end);
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  }
  try {
    visit(parse(html, { sourceCodeLocationInfo: true }));
    if (candidate && !inspectInteractiveDocument(candidate).issues.length) return candidate;
  } catch {
    // A second syntax error or unsupported syntax keeps the original diagnostic.
  }
  return html;
}
