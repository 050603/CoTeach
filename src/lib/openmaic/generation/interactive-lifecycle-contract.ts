import acorn from 'next/dist/compiled/acorn/acorn.js';

type Node = { type: string; [key: string]: unknown };
type Signal = 'complete' | 'reset';
const node = (value: unknown): value is Node => Boolean(value && typeof value === 'object' && 'type' in value && typeof value.type === 'string');
const identifier = (value: unknown, name?: string): boolean => node(value) && value.type === 'Identifier' && (name === undefined || value.name === name);
const property = (value: Node): unknown => value.computed ? node(value.property) && value.property.type === 'Literal' ? value.property.value : undefined
  : node(value.property) && value.property.type === 'Identifier' ? value.property.name : undefined;
const host = (value: unknown): value is Node => node(value) && value.type === 'MemberExpression' && identifier(value.object, 'window') && property(value) === '__maicActivity';
const method = (value: unknown, parameter: string): boolean => node(value) && value.type === 'MemberExpression'
  && host(value.object) && value.computed === true && identifier(value.property, parameter);
const forward = (value: unknown, parameter: string): boolean => node(value) && value.type === 'CallExpression'
  && value.optional !== true && method(value.callee, parameter) && Array.isArray(value.arguments) && value.arguments.length === 0;
function guard(value: unknown, parameter: string): boolean {
  if (host(value)) return true;
  if (!node(value)) return false;
  if (value.type === 'LogicalExpression' && value.operator === '&&') return guard(value.left, parameter) && guard(value.right, parameter);
  if (value.type !== 'BinaryExpression' || !['===', '=='].includes(String(value.operator))) return false;
  const check = (left: unknown, right: unknown) => node(left) && left.type === 'UnaryExpression' && left.operator === 'typeof'
    && method(left.argument, parameter) && node(right) && right.type === 'Literal' && right.value === 'function';
  return check(value.left, value.right) || check(value.right, value.left);
}
/** Deliberately narrow: every supported body has exactly one host dispatch,
 * guarded only by the existence/type of that same host method. */
function forwardingBody(value: unknown, parameter: string): boolean {
  if (!node(value)) return false;
  if (value.type === 'BlockStatement') return Array.isArray(value.body) && value.body.length === 1 && forwardingBody(value.body[0], parameter);
  if (value.type === 'ExpressionStatement') return forward(value.expression, parameter);
  if (value.type === 'ReturnStatement') return forward(value.argument, parameter);
  if (value.type === 'IfStatement') return guard(value.test, parameter) && forwardingBody(value.consequent, parameter)
    && (value.alternate === null || node(value.alternate) && value.alternate.type === 'BlockStatement' && Array.isArray(value.alternate.body) && value.alternate.body.length === 0);
  if (value.type === 'TryStatement') return value.finalizer === null && forwardingBody(value.block, parameter)
    && node(value.handler) && value.handler.type === 'CatchClause' && node(value.handler.body)
    && Array.isArray(value.handler.body.body) && value.handler.body.body.length === 0;
  return false;
}
function walk(value: unknown, visit: (value: Node) => void): void {
  if (Array.isArray(value)) { value.forEach(child => walk(child, visit)); return; }
  if (!node(value)) return;
  visit(value); Object.values(value).forEach(child => { if (Array.isArray(child) || node(child)) walk(child, visit); });
}
function bindingNames(value: unknown): string[] {
  if (identifier(value)) return [String((value as Node).name)];
  if (!node(value)) return [];
  if (value.type === 'AssignmentPattern') return bindingNames(value.left);
  if (value.type === 'RestElement') return bindingNames(value.argument);
  if (value.type === 'ArrayPattern') return Array.isArray(value.elements) ? value.elements.flatMap(bindingNames) : [];
  if (value.type === 'ObjectPattern') return Array.isArray(value.properties) ? value.properties.flatMap(item => node(item) ? bindingNames(item.type === 'RestElement' ? item.argument : item.value) : []) : [];
  return [];
}

/** Recognize static calls through an unambiguous JavaScript forwarder without
 * executing model HTML, inventing lifecycle calls, or accepting dynamic names. */
export function forwardedActivitySignals(html: string): Set<Signal> {
  const programs: unknown[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = match[1]!, source = match[2]!;
    const type = attributes.match(/\btype\s*=\s*(["'])(.*?)\1/i)?.[2]?.toLowerCase();
    if (/\bsrc\s*=/i.test(attributes) || type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
    try { programs.push(acorn.parse(source, { ecmaVersion: 'latest', sourceType: type === 'module' ? 'module' : 'script' })); }
    catch { return new Set(); }
  }
  const declarations = new Map<string, number>(), functions: Node[] = [], writes = new Set<string>();
  let unsafeGlobal = false;
  const declare = (value: unknown) => bindingNames(value).forEach(name => declarations.set(name, (declarations.get(name) ?? 0) + 1));
  for (const program of programs) walk(program, value => {
    if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(value.type)) {
      if (value.id) declare(value.id);
      if (Array.isArray(value.params)) value.params.forEach(declare);
      if (value.type === 'FunctionDeclaration') functions.push(value);
    }
    if (value.type === 'VariableDeclarator') declare(value.id);
    if (value.type === 'ClassDeclaration' || value.type === 'CatchClause') declare(value.id ?? value.param);
    if (value.type === 'AssignmentExpression' || value.type === 'UpdateExpression') {
      const target = value.left ?? value.argument;
      if (identifier(target)) writes.add(String((target as Node).name));
      if (node(target) && target.type === 'MemberExpression' && identifier(target.object, 'window') && typeof property(target) === 'string') writes.add(String(property(target)));
      if (host(target) || node(target) && target.type === 'MemberExpression' && host(target.object)) unsafeGlobal = true;
    }
    if ((value.type === 'CallExpression' || value.type === 'NewExpression') && (identifier(value.callee, 'eval') || identifier(value.callee, 'Function'))) unsafeGlobal = true;
  });
  if (unsafeGlobal || declarations.has('window') || writes.has('window')) return new Set();
  const wrappers = new Set(functions.filter(fn => node(fn.id) && declarations.get(String(fn.id.name)) === 1 && !writes.has(String(fn.id.name))
    && fn.async !== true && fn.generator !== true && Array.isArray(fn.params) && fn.params.length === 1 && identifier(fn.params[0])
    && forwardingBody(fn.body, String((fn.params[0] as Node).name))).map(fn => String((fn.id as Node).name)));
  const signals = new Set<Signal>();
  for (const program of programs) walk(program, value => {
    if (value.type !== 'CallExpression' || !identifier(value.callee) || !wrappers.has(String((value.callee as Node).name))
      || !Array.isArray(value.arguments) || value.arguments.length !== 1) return;
    const argument = value.arguments[0];
    if (node(argument) && argument.type === 'Literal' && (argument.value === 'complete' || argument.value === 'reset')) signals.add(argument.value);
  });
  return signals;
}
