import acorn from 'next/dist/compiled/acorn/acorn.js';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Node = { type: string; [key: string]: unknown };
type Signal = 'ready' | 'complete' | 'reset';
const classicScriptTypes = new Set([
  'application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
  'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
  'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript',
  'text/x-ecmascript', 'text/x-javascript',
]);
const node = (value: unknown): value is Node => Boolean(value && typeof value === 'object' && 'type' in value && typeof value.type === 'string');
const identifier = (value: unknown, name?: string): boolean => node(value) && value.type === 'Identifier' && (name === undefined || value.name === name);
const property = (value: Node): unknown => value.computed ? node(value.property) && value.property.type === 'Literal' ? value.property.value : undefined
  : node(value.property) && value.property.type === 'Identifier' ? value.property.name : undefined;
const host = (value: unknown): value is Node => node(value) && value.type === 'MemberExpression' && identifier(value.object, 'window') && property(value) === '__maicActivity';
const hostReference = (value: unknown, alias?: string): boolean => host(value) || Boolean(alias && identifier(value, alias));
const method = (value: unknown, parameter: string, alias?: string): boolean => node(value) && value.type === 'MemberExpression'
  && hostReference(value.object, alias) && value.computed === true && identifier(value.property, parameter);
const forward = (value: unknown, parameter: string, alias?: string, payload?: string): boolean => node(value) && value.type === 'CallExpression'
  && value.optional !== true && method(value.callee, parameter, alias) && Array.isArray(value.arguments) && (value.arguments.length === 0 || Boolean(payload && value.arguments.length === 1 && identifier(value.arguments[0], payload)));
function guard(value: unknown, parameter: string, alias?: string): boolean {
  if (hostReference(value, alias)) return true;
  if (!node(value)) return false;
  if (value.type === 'LogicalExpression' && value.operator === '&&') return guard(value.left, parameter, alias) && guard(value.right, parameter, alias);
  if (value.type !== 'BinaryExpression' || !['===', '=='].includes(String(value.operator))) return false;
  const check = (left: unknown, right: unknown) => node(left) && left.type === 'UnaryExpression' && left.operator === 'typeof'
    && method(left.argument, parameter, alias) && node(right) && right.type === 'Literal' && right.value === 'function';
  return check(value.left, value.right) || check(value.right, value.left);
}
function unavailableGuard(value: unknown, parameter: string, alias?: string): boolean {
  if (!node(value)) return false;
  if (value.type === 'UnaryExpression' && value.operator === '!') return guard(value.argument, parameter, alias);
  if (value.type === 'LogicalExpression' && value.operator === '||') return unavailableGuard(value.left, parameter, alias) && unavailableGuard(value.right, parameter, alias);
  if (value.type !== 'BinaryExpression' || !['!==', '!='].includes(String(value.operator))) return false;
  const check = (left: unknown, right: unknown) => node(left) && left.type === 'UnaryExpression' && left.operator === 'typeof'
    && method(left.argument, parameter, alias) && node(right) && right.type === 'Literal' && right.value === 'function';
  return check(value.left, value.right) || check(value.right, value.left);
}
function returnsWithoutDispatch(value: unknown): boolean {
  if (!node(value)) return false;
  if (value.type === 'ReturnStatement') return value.argument === null;
  return value.type === 'BlockStatement' && Array.isArray(value.body) && returnsWithoutDispatch(value.body.at(-1));
}
function forwardingStatements(statements: unknown[], parameter: string, alias?: string, payload?: string): boolean {
  if (statements.length === 1) return forwardingBody(statements[0], parameter, alias, payload);
  if (statements.length !== 2) return false;
  const earlyExit = statements[0];
  // The unavailable branch reports the error and returns. Only the remaining
  // normal path proves dispatch; error handling cannot supply that evidence.
  return node(earlyExit) && earlyExit.type === 'IfStatement' && earlyExit.alternate === null
    && unavailableGuard(earlyExit.test, parameter, alias) && returnsWithoutDispatch(earlyExit.consequent)
    && forwardingBody(statements[1], parameter, alias, payload);
}
/** Recognize the normal host dispatch guarded by that same method. Error
 * reporting is independent from proof of the successful execution path. */
function forwardingBody(value: unknown, parameter: string, alias?: string, payload?: string): boolean {
  if (!node(value)) return false;
  if (value.type === 'BlockStatement') {
    if (!Array.isArray(value.body)) return false;
    if (forwardingStatements(value.body, parameter, alias, payload)) return true;
    // A local alias is a normal way to access the runtime API. Its entire
    // remaining normal body must be the forwarder. Reassignments and
    // shadowing, including error handlers, are checked separately.
    const declaration = value.body[0];
    if (alias || ![2, 3].includes(value.body.length) || !node(declaration) || declaration.type !== 'VariableDeclaration'
      || !['const', 'let', 'var'].includes(String(declaration.kind)) || !Array.isArray(declaration.declarations) || declaration.declarations.length !== 1) return false;
    const binding = declaration.declarations[0];
    return node(binding) && identifier(binding.id) && !identifier(binding.id, 'window') && !identifier(binding.id, parameter) && !identifier(binding.id, payload ?? parameter)
      && host(binding.init) && forwardingStatements(value.body.slice(1), parameter, String((binding.id as Node).name), payload);
  }
  if (value.type === 'ExpressionStatement') return forward(value.expression, parameter, alias, payload);
  if (value.type === 'ReturnStatement') return forward(value.argument, parameter, alias, payload);
  if (value.type === 'IfStatement') return forwardingBody(value.consequent, parameter, alias, payload)
    && (guard(value.test, parameter, alias) || value.alternate !== null && forwardingBody(value.alternate, parameter, alias, payload));
  if (value.type === 'TryStatement') return value.finalizer === null && forwardingBody(value.block, parameter, alias, payload)
    && node(value.handler) && value.handler.type === 'CatchClause' && node(value.handler.body);
  return false;
}
function walk(value: unknown, visit: (value: Node) => void): void {
  if (Array.isArray(value)) { value.forEach(child => walk(child, visit)); return; }
  if (!node(value)) return;
  visit(value); Object.values(value).forEach(child => { if (Array.isArray(child) || node(child)) walk(child, visit); });
}
/** Error reporting runs only when the guarded normal dispatch did not succeed.
 * It does not erase that proven call. Keep method/payload/host identity fixed,
 * but do not impose a UI implementation whitelist on catch/else handlers. */
function mutatesForwarder(fn: Node, parameters: Set<string>): boolean {
  const aliases = new Set<string>();
  walk(fn.body, value => {
    if (value.type === 'VariableDeclarator' && identifier(value.id) && host(value.init)) aliases.add(String((value.id as Node).name));
  });
  let changed = false;
  const declarations = new Map<string, number>();
  walk(fn.body, value => {
    const bindings = value.type === 'VariableDeclarator' ? bindingNames(value.id)
      : value.type === 'CatchClause' ? bindingNames(value.param)
      : ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(value.type)
        ? [...bindingNames(value.id), ...(Array.isArray(value.params) ? value.params.flatMap(bindingNames) : [])] : [];
    for (const name of bindings) {
      declarations.set(name, (declarations.get(name) ?? 0) + 1);
      if (parameters.has(name) || aliases.has(name) && declarations.get(name)! > 1) changed = true;
    }
    if (value.type !== 'AssignmentExpression' && value.type !== 'UpdateExpression') return;
    const target = value.left ?? value.argument;
    if (identifier(target) && (parameters.has(String((target as Node).name)) || aliases.has(String((target as Node).name)))) changed = true;
    if (node(target) && target.type === 'MemberExpression' && identifier(target.object)
      && (parameters.has(String((target.object as Node).name)) || aliases.has(String((target.object as Node).name)))) changed = true;
  });
  return changed;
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

/** Read the same HTML tree the browser executes. Text inside a textarea,
 * comments and inert templates must never count as executable JavaScript. */
export function inspectInteractiveDocument(html: string): {
  programs: unknown[];
  elements: DefaultTreeAdapterTypes.Element[];
  issues: string[];
} {
  const issues: string[] = [];
  const document = parse(html, { onParseError(error) {
    if (['eof-in-tag', 'eof-in-element-that-can-contain-only-text'].includes(error.code)) {
      issues.push(`invalid HTML structure: ${error.code}`);
    }
  } });
  const programs: unknown[] = [];
  const elements: DefaultTreeAdapterTypes.Element[] = [];
  const parseScript = (source: string, module = false, handler = false) => {
    try {
      programs.push(acorn.parse(source, {
        ecmaVersion: 'latest', sourceType: module ? 'module' : 'script',
        allowReturnOutsideFunction: handler,
      }));
    } catch (error) {
      issues.push(`invalid executable JavaScript: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const visit = (current: DefaultTreeAdapterTypes.Node) => {
    if ('tagName' in current) {
      elements.push(current);
      if (current.tagName === 'script') {
        const attributes = new Map(current.attrs.map(attribute => [attribute.name, attribute.value]));
        const language = attributes.get('language');
        const type = (attributes.get('type') ?? (language ? `text/${language}` : '')).trim().toLowerCase();
        const executable = type === 'module' || (!attributes.has('nomodule') && (!type || classicScriptTypes.has(type)));
        if (!attributes.has('src') && executable) {
          parseScript(current.childNodes.flatMap(child => 'value' in child ? [child.value] : []).join(''), type === 'module');
        }
      } else {
        // Historical pages may use handlers. Parse real DOM attributes rather
        // than accepting strings that merely describe a handler or host call.
        current.attrs.filter(attribute => /^on[a-z]+$/.test(attribute.name))
          .forEach(attribute => parseScript(attribute.value, false, true));
      }
    }
    if ('childNodes' in current) current.childNodes.forEach(visit);
  };
  visit(document);
  return { programs, elements, issues: [...new Set(issues)] };
}

function inspectHostBindings(programs: unknown[]) {
  type Binding = { initializers: unknown[]; mutated: boolean };
  type Scope = { parent?: Scope; functionScope: boolean; bindings: Map<string, Binding> };
  const scope = (parent?: Scope, functionScope = false): Scope => ({ parent, functionScope, bindings: new Map() });
  const root = scope(undefined, true), locations = new Map<Node, Scope>();
  const nodes: Node[] = [];
  const resolve = (name: string, current: Scope | undefined): Binding | undefined => {
    for (let cursor = current; cursor; cursor = cursor.parent) {
      const binding = cursor.bindings.get(name);
      if (binding) return binding;
    }
    return undefined;
  };
  const declare = (current: Scope, pattern: unknown, initializer?: unknown) => {
    for (const name of bindingNames(pattern)) {
      const binding = current.bindings.get(name) ?? { initializers: [], mutated: false };
      binding.initializers.push(identifier(pattern, name) ? initializer : undefined);
      current.bindings.set(name, binding);
    }
  };
  // Collect declarations before resolving calls: var/function hoisting and
  // lexical shadowing apply even when a declaration occurs after a callback.
  const visit = (value: unknown, parent: Scope): void => {
    if (Array.isArray(value)) { value.forEach(child => visit(child, parent)); return; }
    if (!node(value)) return;
    let current = parent;
    if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(value.type)) {
      if (value.type === 'FunctionDeclaration') declare(parent, value.id, value);
      current = scope(parent, true);
      if (value.type === 'FunctionExpression' && value.id) declare(current, value.id);
      if (Array.isArray(value.params)) value.params.forEach(param => declare(current, param));
      locations.set(value, current); nodes.push(value);
      visit(value.params, current); visit(value.body, current);
      return;
    }
    if (['ClassDeclaration', 'ClassExpression'].includes(value.type)) {
      if (value.type === 'ClassDeclaration') declare(parent, value.id);
      current = scope(parent);
      if (value.id) declare(current, value.id);
      locations.set(value, current); nodes.push(value);
      visit(value.superClass, current); visit(value.body, current);
      return;
    }
    if (['BlockStatement', 'StaticBlock', 'CatchClause', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement'].includes(value.type)) {
      current = scope(parent, value.type === 'StaticBlock');
      if (value.type === 'CatchClause') declare(current, value.param);
    }
    locations.set(value, current); nodes.push(value);
    if (value.type === 'VariableDeclaration' && Array.isArray(value.declarations)) {
      let owner = current;
      if (value.kind === 'var') while (!owner.functionScope && owner.parent) owner = owner.parent;
      for (const declaration of value.declarations) if (node(declaration)) declare(owner, declaration.id, declaration.init);
    }
    if (value.type === 'ImportDeclaration' && Array.isArray(value.specifiers)) {
      for (const specifier of value.specifiers) if (node(specifier)) declare(current, specifier.local);
    }
    Object.values(value).forEach(child => { if (Array.isArray(child) || node(child)) visit(child, current); });
  };
  for (const program of programs) visit(program, node(program) && program.sourceType === 'module' ? scope(root, true) : root);
  const realHost = (value: unknown): value is Node => host(value)
    && !resolve('window', locations.get(value));
  const emptyFunction = (fn: unknown): boolean => node(fn) && ['FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type)
    && fn.async !== true && fn.generator !== true && Array.isArray(fn.params) && fn.params.length === 0
    && node(fn.body) && fn.body.type === 'BlockStatement' && Array.isArray(fn.body.body) && fn.body.body.length === 0;
  const emptyFallback = (value: unknown): boolean => {
    if (!node(value) || value.type !== 'ObjectExpression' || !Array.isArray(value.properties)) return false;
    if (!value.properties.length) return true;
    if (value.properties.length !== 3) return false;
    const names = new Set<string>();
    for (const entry of value.properties) {
      if (!node(entry) || entry.type !== 'Property' || entry.kind !== 'init' || entry.computed === true || !node(entry.key)) return false;
      const name = entry.key.type === 'Identifier' ? entry.key.name : entry.key.type === 'Literal' ? entry.key.value : undefined;
      if (typeof name !== 'string' || !['ready', 'complete', 'reset'].includes(name) || names.has(name)) return false;
      if (!emptyFunction(entry.value)) return false;
      names.add(name);
    }
    return names.size === 3;
  };
  const fallbackAssignment = (value: unknown): value is Node => node(value) && value.type === 'AssignmentExpression'
    && value.operator === '=' && realHost(value.left) && emptyFallback(value.right);
  const guardedFallbacks = new Set<Node>();
  const hostPreservingAssignments = new Set<Node>();
  const hostMethod = (value: unknown): value is Node => node(value) && value.type === 'MemberExpression'
    && realHost(value.object) && ['ready', 'complete', 'reset'].includes(String(property(value)));
  const singleExpression = (value: unknown): Node | undefined => {
    if (node(value) && value.type === 'BlockStatement' && Array.isArray(value.body) && value.body.length === 1) value = value.body[0];
    return node(value) && value.type === 'ExpressionStatement' && node(value.expression) ? value.expression : undefined;
  };
  const guardedMethodDefault = (value: Node, methodName: (value: unknown) => string | undefined): Node | undefined => {
    if (value.type !== 'IfStatement' || value.alternate || !node(value.test)
      || value.test.type !== 'BinaryExpression' || value.test.operator !== '!=='
      || !node(value.test.left) || value.test.left.type !== 'UnaryExpression' || value.test.left.operator !== 'typeof'
      || !node(value.test.right) || value.test.right.type !== 'Literal' || value.test.right.value !== 'function') return;
    const name = methodName(value.test.left.argument);
    const assignment = singleExpression(value.consequent);
    if (name && assignment?.type === 'AssignmentExpression' && assignment.operator === '='
      && methodName(assignment.left) === name && emptyFunction(assignment.right)) return assignment;
  };
  for (const value of nodes) {
    // Only these exact default branches leave an injected, truthy host intact.
    // Do not exempt their surrounding code or any other writes to the host.
    if (value.type === 'LogicalExpression' && ['||', '??'].includes(String(value.operator))
      && realHost(value.left) && fallbackAssignment(value.right)) guardedFallbacks.add(value.right);
    // patchHtmlForIframe injects a complete API before authored scripts run.
    // These standalone defaults preserve that same object and all its methods;
    // they are not evidence of signals on their own. Keep rejecting real writes.
    if (value.type === 'AssignmentExpression' && realHost(value.left) && (
      ['||=', '??='].includes(String(value.operator)) && emptyFallback(value.right)
      || value.operator === '=' && node(value.right) && value.right.type === 'LogicalExpression'
      && ['||', '??'].includes(String(value.right.operator)) && realHost(value.right.left) && emptyFallback(value.right.right)
    )) {
      guardedFallbacks.add(value);
      hostPreservingAssignments.add(value);
    }
    const methodDefault = guardedMethodDefault(value, target => hostMethod(target) ? String(property(target)) : undefined);
    if (methodDefault) guardedFallbacks.add(methodDefault);
    if (value.type === 'IfStatement' && !value.alternate && node(value.test)
      && value.test.type === 'UnaryExpression' && value.test.operator === '!' && realHost(value.test.argument)) {
      let statement = value.consequent;
      if (node(statement) && statement.type === 'BlockStatement' && Array.isArray(statement.body) && statement.body.length === 1) statement = statement.body[0];
      if (node(statement) && statement.type === 'ExpressionStatement' && fallbackAssignment(statement.expression)) guardedFallbacks.add(statement.expression);
    }
  }
  const pureHostExpression = (value: unknown): boolean => realHost(value)
    || node(value) && (hostPreservingAssignments.has(value)
      || value.type === 'LogicalExpression' && ['||', '??'].includes(String(value.operator))
      && realHost(value.left) && node(value.right)
      && (value.right.type === 'Literal' && value.right.value === null || guardedFallbacks.has(value.right)));
  // A standalone page can fill missing methods on its host alias by iterating
  // over the three literal signal names. The player supplies all methods, so
  // that exact guarded empty fallback leaves its injected API intact.
  const hostAliases = new Set<Binding>();
  for (const value of nodes) {
    // Hosts are complete before the widget runs. Permit individual standalone
    // defaults through the same lexical alias as the method check.
    if (value.type === 'IfStatement') {
      let alias: Binding | undefined;
      const assignment = guardedMethodDefault(value, target => {
        if (!node(target) || target.type !== 'MemberExpression' || !node(target.object) || !identifier(target.object)) return;
        const name = property(target);
        if (typeof name !== 'string' || !['ready', 'complete', 'reset'].includes(name)) return;
        const binding = resolve(String(target.object.name), locations.get(target));
        if (!binding || (alias && alias !== binding) || binding.initializers.length !== 1
          || !pureHostExpression(binding.initializers[0])) return;
        alias = binding;
        return name;
      });
      if (assignment && alias) {
        guardedFallbacks.add(assignment);
        hostAliases.add(alias);
      }
      continue;
    }
    if (value.type !== 'CallExpression' || value.optional === true
      || !node(value.callee) || value.callee.type !== 'MemberExpression' || value.callee.optional === true
      || property(value.callee) !== 'forEach' || !node(value.callee.object) || value.callee.object.type !== 'ArrayExpression'
      || !Array.isArray(value.callee.object.elements) || value.callee.object.elements.length !== 3
      || !Array.isArray(value.arguments) || value.arguments.length !== 1) continue;
    const names = new Set(value.callee.object.elements.map(entry => node(entry) && entry.type === 'Literal' ? entry.value : undefined));
    if (!names.has('ready') || !names.has('complete') || !names.has('reset')) continue;
    const callback = value.arguments[0];
    if (!node(callback) || !['FunctionExpression', 'ArrowFunctionExpression'].includes(callback.type)
      || callback.async === true || callback.generator === true || !Array.isArray(callback.params)
      || callback.params.length !== 1 || !node(callback.params[0]) || !identifier(callback.params[0])
      || !node(callback.body) || callback.body.type !== 'BlockStatement'
      || !Array.isArray(callback.body.body) || callback.body.body.length !== 1 || !node(callback.body.body[0])) continue;
    const key = String(callback.params[0].name);
    let alias: Binding | undefined;
    const assignment = guardedMethodDefault(callback.body.body[0], target => {
      if (!node(target) || target.type !== 'MemberExpression' || !target.computed
        || !identifier(target.property, key) || !node(target.object) || !identifier(target.object)) return;
      const binding = resolve(String(target.object.name), locations.get(target));
      if (!binding || binding.initializers.length !== 1 || !pureHostExpression(binding.initializers[0])
        || alias && alias !== binding) return;
      alias = binding;
      return key;
    });
    if (assignment && alias) {
      guardedFallbacks.add(assignment);
      hostAliases.add(alias);
    }
  }
  let hostChanged = false, dynamicBindings = false;
  const markAssignment = (target: unknown) => {
    if (!node(target)) return;
    const current = locations.get(target);
    if (target.type === 'MemberExpression') {
      let owner = target;
      while (owner.type === 'MemberExpression' && node(owner.object)) {
        if (realHost(owner)) hostChanged = true;
        owner = owner.object;
      }
      if (identifier(owner)) {
        const binding = resolve(String(owner.name), current);
        if (binding) {
          binding.mutated = true;
          if (hostAliases.has(binding) || binding.initializers.some(pureHostExpression)) hostChanged = true;
        }
      }
    } else {
      for (const name of bindingNames(target)) {
        const binding = resolve(name, current);
        if (binding) binding.mutated = true;
        else if (name === 'window') hostChanged = true;
      }
    }
  };
  for (const value of nodes) {
    if ((value.type === 'AssignmentExpression' || value.type === 'UpdateExpression') && !guardedFallbacks.has(value)) markAssignment(value.left ?? value.argument);
    if (value.type === 'UnaryExpression' && value.operator === 'delete') markAssignment(value.argument);
    if (['ForInStatement', 'ForOfStatement'].includes(value.type) && node(value.left) && value.left.type !== 'VariableDeclaration') markAssignment(value.left);
    if ((value.type === 'CallExpression' || value.type === 'NewExpression') && (identifier(value.callee, 'eval') || identifier(value.callee, 'Function'))) dynamicBindings = true;
  }
  // Opaque execution cannot establish that these otherwise harmless writes
  // still see the original host. Keep this exception stricter than direct calls.
  if (dynamicBindings && guardedFallbacks.size) hostChanged = true;
  const hostBinding = (binding: Binding | undefined, seen = new Set<Binding>()): boolean => {
    if (!binding || binding.mutated || binding.initializers.length !== 1 || seen.has(binding)) return false;
    seen.add(binding);
    return hostSource(binding.initializers[0], seen);
  };
  const hostSource = (initializer: unknown, seen = new Set<Binding>()): boolean => {
    if (pureHostExpression(initializer)) return true;
    if (identifier(initializer)) return hostBinding(resolve(String((initializer as Node).name), locations.get(initializer as Node)), seen);
    if (!node(initializer) || initializer.type !== 'CallExpression' || initializer.optional === true
      || !identifier(initializer.callee) || !Array.isArray(initializer.arguments) || initializer.arguments.length !== 0) return false;
    const getter = resolve(String((initializer.callee as Node).name), locations.get(initializer));
    if (!getter || getter.mutated || getter.initializers.length !== 1 || seen.has(getter)) return false;
    const fn = getter.initializers[0];
    // A zero-argument getter with one return expression preserves the exact
    // lexical host identity. Do not interpret arbitrary helper code or calls.
    if (!node(fn) || !['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type)
      || fn.async === true || fn.generator === true || !Array.isArray(fn.params) || fn.params.length !== 0 || !node(fn.body)) return false;
    if (fn.type === 'ArrowFunctionExpression' && fn.body.type !== 'BlockStatement') return pureHostExpression(fn.body);
    if (fn.body.type !== 'BlockStatement' || !Array.isArray(fn.body.body) || fn.body.body.length !== 1) return false;
    const statement = fn.body.body[0];
    return node(statement) && statement.type === 'ReturnStatement' && pureHostExpression(statement.argument);
  };
  const signals = new Set<Signal>();
  for (const value of nodes) {
    if (value.type !== 'CallExpression' || !node(value.callee) || value.callee.type !== 'MemberExpression') continue;
    const owner = value.callee.object;
    const alias = !dynamicBindings && hostSource(owner);
    if (hostChanged || !realHost(owner) && !alias) continue;
    const signal = property(value.callee);
    if (signal === 'ready' || signal === 'complete' || signal === 'reset') signals.add(signal);
  }
  return { signals, hostChanged, guardedFallbacks };
}

export function inspectInteractiveLifecycle(html: string) {
  const document = inspectInteractiveDocument(html);
  if (document.issues.length) return { ...document, signals: new Set<Signal>() };
  const bindings = inspectHostBindings(document.programs);
  const { signals } = bindings;
  for (const signal of forwardedSignals(document.programs, bindings)) signals.add(signal);
  return { ...document, signals };
}

/** Recognize static calls through an unambiguous JavaScript forwarder without
 * executing model HTML, inventing lifecycle calls, or accepting dynamic names. */
export function forwardedActivitySignals(html: string): Set<Signal> {
  const document = inspectInteractiveDocument(html);
  return document.issues.length ? new Set() : forwardedSignals(document.programs, inspectHostBindings(document.programs));
}

function forwardedSignals(programs: unknown[], bindings: ReturnType<typeof inspectHostBindings>): Set<Signal> {
  if (bindings.hostChanged) return new Set();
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
    if ((value.type === 'AssignmentExpression' || value.type === 'UpdateExpression') && !bindings.guardedFallbacks.has(value)) {
      const target = value.left ?? value.argument;
      if (identifier(target)) writes.add(String((target as Node).name));
      if (node(target) && target.type === 'MemberExpression' && identifier(target.object, 'window') && typeof property(target) === 'string') writes.add(String(property(target)));
      if (host(target) || node(target) && target.type === 'MemberExpression' && host(target.object)) unsafeGlobal = true;
    }
    if ((value.type === 'CallExpression' || value.type === 'NewExpression') && (identifier(value.callee, 'eval') || identifier(value.callee, 'Function'))) unsafeGlobal = true;
  });
  if (unsafeGlobal || declarations.has('window') || writes.has('window')) return new Set();
  const wrappers = new Set(functions.filter(fn => node(fn.id) && declarations.get(String(fn.id.name)) === 1 && !writes.has(String(fn.id.name))
    && fn.async !== true && fn.generator !== true && Array.isArray(fn.params) && [1, 2].includes(fn.params.length) && fn.params.every(param => identifier(param))
    && (fn.params.length === 1 || (fn.params[1] as Node).name !== (fn.params[0] as Node).name)
    && !mutatesForwarder(fn, new Set(fn.params.map(param => String((param as Node).name))))
    && forwardingBody(fn.body, String((fn.params[0] as Node).name), undefined, fn.params.length === 2 ? String((fn.params[1] as Node).name) : undefined)).map(fn => String((fn.id as Node).name)));
  const signals = new Set<Signal>();
  for (const program of programs) walk(program, value => {
    if (value.type !== 'CallExpression' || !identifier(value.callee) || !wrappers.has(String((value.callee as Node).name))
      || !Array.isArray(value.arguments) || ![1, 2].includes(value.arguments.length)) return;
    const argument = value.arguments[0];
    if (node(argument) && argument.type === 'Literal' && (argument.value === 'ready' || argument.value === 'complete' || argument.value === 'reset')) signals.add(argument.value);
  });
  return signals;
}
