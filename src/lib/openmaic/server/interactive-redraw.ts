import acorn from 'next/dist/compiled/acorn/acorn.js';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
function node(n: unknown): n is Node {
  return !!n && typeof n === 'object' && 'type' in n && typeof n.type === 'string';
}

function children(n: Node): Node[] {
  return Object.values(n).flatMap(v => Array.isArray(v) ? v.filter(node) : node(v) ? [v] : []);
}

function identifier(n: unknown): string | undefined {
  return node(n) && n.type === 'Identifier' && typeof n.name === 'string' ? n.name : undefined;
}

// Only accept an equality or a sub-pixel comparison. A zero-size guard,
// initialization condition or additional model predicate is not a cache.
function sizePair(test: unknown): string[] | undefined {
  if (!node(test) || test.type !== 'BinaryExpression') return;
  let comparison = test;
  if (test.operator === '<' || test.operator === '<=') {
    const { left, right } = test;
    if (!node(right) || right.type !== 'Literal' || typeof right.value !== 'number' || right.value > 1
      || !node(left) || left.type !== 'CallExpression' || !node(left.callee) || left.callee.computed
      || identifier(left.callee.object) !== 'Math' || identifier(left.callee.property) !== 'abs'
      || !Array.isArray(left.arguments) || left.arguments.length !== 1) return;
    const difference = left.arguments[0];
    if (!node(difference) || difference.type !== 'BinaryExpression' || difference.operator !== '-') return;
    comparison = difference;
  } else if (test.operator !== '===') return;
  const a = identifier(comparison.left), b = identifier(comparison.right);
  if (a && b && a !== b) return [a, b];
}

function cacheDimension(stmt: unknown, pair: string[]) {
  if (!node(stmt) || stmt.type !== 'ExpressionStatement' || !node(stmt.expression)) return;
  const write = stmt.expression;
  if (write.type !== 'AssignmentExpression' || write.operator !== '=') return;
  const to = identifier(write.left), from = identifier(write.right);
  if (!to || !from || to === from || !pair.includes(to) || !pair.includes(from)) return;
  return /width$/i.test(from) ? 'width' : /height$/i.test(from) ? 'height' : undefined;
}

// A narrow candidate for older/unbound SVGs. Require a single early exit
// immediately followed by the matching two cache writes and a straight-line
// draw. Never edit a loop, a listener, a model update or a second guard.
function redrawGuard(body: Node[]): Node | undefined {
  const i = body.findIndex(stmt => stmt.type === 'IfStatement');
  if (i < 0 || !body.slice(0, i).every(stmt => stmt.type === 'VariableDeclaration')) return;
  const { test, alternate, consequent } = body[i];
  if (alternate || !node(consequent) || consequent.type !== 'ReturnStatement' || consequent.argument
    || !node(test) || test.type !== 'LogicalExpression' || test.operator !== '&&') return;
  const a = sizePair(test.left), b = sizePair(test.right);
  if (!a || !b || new Set([...a, ...b]).size !== 4) return;
  const dimensions = [cacheDimension(body[i + 1], a), cacheDimension(body[i + 2], b)];
  if (!dimensions.includes('width') || !dimensions.includes('height')) return;

  let label = false;
  for (const stmt of body.slice(i + 3)) {
    if (stmt.type === 'VariableDeclaration') continue;
    const expr = stmt.expression;
    if (stmt.type !== 'ExpressionStatement' || !node(expr)) return;
    if (expr.type === 'CallExpression' && node(expr.callee) && !expr.callee.computed
      && identifier(expr.callee.property) === 'setAttribute') continue;
    if (expr.type !== 'AssignmentExpression' || expr.operator !== '=' || !node(expr.left)
      || expr.left.computed || identifier(expr.left.property) !== 'textContent') return;
    if (node(expr.right) && expr.right.type !== 'Literal') label = true;
  }
  return label ? body[i] : undefined;
}

export function redrawCandidate(html: string, scripts: { start: number; end: number }[]): string | undefined {
  let edit: { start: number; end: number } | undefined;
  for (const script of scripts) {
    const source = html.slice(script.start, script.end);
    if (!source.includes('textContent')) continue;
    let tree: unknown;
    try { tree = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' }); }
    catch { continue; }
    if (!node(tree)) continue;
    const stack = [tree];
    while (stack.length) {
      const current = stack.pop()!;
      stack.push(...children(current));
      if (!['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(current.type)
        || !node(current.body) || !Array.isArray(current.body.body)) continue;
      const guard = redrawGuard(current.body.body);
      if (!guard) continue;
      if (edit) return;
      edit = { start: script.start + guard.start, end: script.start + guard.end };
    }
  }
  if (edit) return html.slice(0, edit.start) + html.slice(edit.end);
}
