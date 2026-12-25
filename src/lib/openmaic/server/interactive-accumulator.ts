import { inspectInteractiveDocument } from '../generation/interactive-lifecycle-contract';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
function node(value: unknown): value is Node {
  return !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';
}
function children(n: Node): Node[] {
  return Object.values(n).flatMap(value => Array.isArray(value) ? value.filter(node) : node(value) ? [value] : []);
}

function predicate(n: Node): boolean {
  if (n.type === 'Identifier') return true;
  return n.type === 'LogicalExpression' && node(n.left) && node(n.right) && predicate(n.left) && predicate(n.right);
}

// Move only an empty, local accumulator to immediately before the guard that
// fills it. Every use after the block must be under the very same predicate.
// Never move the writes, introduce a default for a missing value, or change
// the scope of a binding that could be captured by a different function.
export function accumulatorCandidate(html: string, scripts: { start: number; end: number }[], errors: string[]) {
  const name = errors.length === 1 && /^(?:Uncaught )?ReferenceError: ([A-Za-z_]\w*) is not defined(?: \(about:srcdoc:\d+\))?$/.exec(errors[0])?.[1];
  if (!name || html.includes('\r')) return;
  const { programs, issues } = inspectInteractiveDocument(html);
  if (issues.length || programs.length !== scripts.length) return;
  const references: Node[] = [], functions = new Map<Node, number>();
  for (const [owner, program] of programs.entries()) {
    if (!node(program)) return;
    const stack = [program];
    while (stack.length) {
      const n = stack.pop()!;
      if (n.type === 'Identifier' && n.name === name) references.push(n);
      if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(n.type)) functions.set(n, owner);
      stack.push(...children(n));
    }
  }
  for (const [fn, owner] of functions) {
    if (!node(fn.body) || !Array.isArray(fn.body.body)) continue;
    const body = fn.body.body.filter(node);
    for (const [index, guard] of body.entries()) {
      if (guard.type !== 'IfStatement' || guard.alternate || !node(guard.test) || !predicate(guard.test)
        || !node(guard.consequent) || !Array.isArray(guard.consequent.body)) continue;
      const first: unknown = guard.consequent.body[0];
      if (!node(first) || first.type !== 'VariableDeclaration' || first.kind !== 'const'
        || !Array.isArray(first.declarations) || first.declarations.length !== 1) continue;
      const decl: unknown = first.declarations[0];
      if (!node(decl) || !node(decl.id) || decl.id.type !== 'Identifier' || decl.id.name !== name
        || !node(decl.init) || decl.init.type !== 'ArrayExpression' || !Array.isArray(decl.init.elements)
        || decl.init.elements.length) continue;
      const { start, end } = scripts[owner];
      const source = html.slice(start, end);
      const text = (n: Node) => source.slice(n.start, n.end);
      const seen = new Set([decl.id]);
      const condition = text(guard.test);
      let writes = 0, reads = 0;
      function visit(n: Node, filling: boolean, guarded: boolean) {
        if (functions.has(n)) return;
        if (n.type === 'ConditionalExpression' && node(n.test) && node(n.consequent)
          && text(n.test) === condition && !filling) {
          visit(n.consequent, false, true);
          return;
        }
        if (n.type === 'CallExpression' && node(n.callee) && n.callee.type === 'MemberExpression'
          && !n.callee.computed && node(n.callee.object) && n.callee.object.type === 'Identifier'
          && n.callee.object.name === name && node(n.callee.property)) {
          if (filling && n.callee.property.name === 'push') writes++;
          else if (guarded && n.callee.property.name === 'join') reads++;
          else return;
          seen.add(n.callee.object);
        }
        children(n).forEach(child => visit(child, filling, guarded));
      }
      visit(guard.consequent, true, false);
      body.slice(index + 1).forEach(n => visit(n, false, false));
      if (!writes || !reads || references.some(n => !seen.has(n))) return;
      return html.slice(0, start + guard.start) + text(first) + '\n'
        + html.slice(start + guard.start, start + first.start) + html.slice(start + first.end);
    }
  }
}
