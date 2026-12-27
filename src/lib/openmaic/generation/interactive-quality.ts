import type { WidgetType } from '@openmaic/lib/types/widgets';
import type { GeneratedInteractiveContent, SceneOutline } from '../types/generation';
import { inspectInteractiveDocument, inspectInteractiveLifecycle } from './interactive-lifecycle-contract';

export interface InteractiveQualityAudit {
  passed: boolean;
  reasons: string[];
}

const DIRECT_MANIPULATION_PATTERN = /(?:<input\b|<select\b|<textarea\b|contenteditable\s*=|draggable\s*=|\b(?:pointerdown|pointermove|mousedown|mousemove|touchstart|touchmove|keydown)\b)/i;
const EXPLORATION_STATE_PATTERN = /\b(?:visited|inspected|explored|attempts?|history|observations?|comparisons?|completedStates|selectedStates|revealedPaths?)\b|new\s+Set\s*\(/i;
const PSEUDO_INTERACTION_LABEL = /^(?:下一步|上一步|继续|查看详情|查看详细信息|显示详情|展开|收起|了解更多|next|previous|prev|continue|view details?|show details?|learn more)$/i;

type ScriptNode = { type: string; [key: string]: unknown };
const scriptNode = (value: unknown): value is ScriptNode => Boolean(value && typeof value === 'object' && 'type' in value && typeof value.type === 'string');
const scriptIdentifier = (value: unknown, name?: string): value is ScriptNode => scriptNode(value) && value.type === 'Identifier' && (name === undefined || value.name === name);
const scriptMember = (value: unknown, name: string): value is ScriptNode => scriptNode(value) && value.type === 'MemberExpression'
  && scriptNode(value.property) && (value.computed ? value.property.type === 'Literal' && value.property.value === name : scriptIdentifier(value.property, name));
const literalText = (value: unknown): string | undefined => scriptNode(value) && value.type === 'Literal' && typeof value.value === 'string' ? value.value : undefined;
function walkScript(value: unknown, visit: (value: ScriptNode) => void): void {
  if (Array.isArray(value)) { value.forEach(child => walkScript(child, visit)); return; }
  if (!scriptNode(value)) return;
  visit(value);
  Object.values(value).forEach(child => { if (Array.isArray(child) || scriptNode(child)) walkScript(child, visit); });
}

/** Recognize an explicitly named WebGL canvas attached to an existing target.
 * Keep creation, naming and attachment in the same statement list; arbitrary
 * DOM factories, string examples and unattached ids provide no such evidence. */
function attachedRendererTargets(programs: unknown[], existingIds: Set<string>): Set<string> {
  const targets = new Set<string>();
  let shadowedRuntime = false;
  for (const program of programs) walkScript(program, value => {
    const patterns = value.type === 'VariableDeclarator' || value.type === 'ClassDeclaration' ? [value.id]
      : ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(value.type)
        ? [value.id, ...(Array.isArray(value.params) ? value.params : [])] : value.type === 'CatchClause' ? [value.param] : [];
    if (patterns.some(pattern => scriptIdentifier(pattern) && ['document', 'THREE'].includes(String(pattern.name)))) shadowedRuntime = true;
  });
  if (shadowedRuntime) return targets;
  for (const program of programs) walkScript(program, block => {
    if (!['Program', 'BlockStatement'].includes(block.type) || !Array.isArray(block.body)) return;
    const containers = new Set<string>(), renderers = new Map<string, string | undefined>();
    const bind = (name: string, initializer: unknown) => {
      containers.delete(name); renderers.delete(name);
      if (!scriptNode(initializer)) return;
      if (initializer.type === 'CallExpression' && scriptMember(initializer.callee, 'getElementById') && scriptIdentifier(initializer.callee.object, 'document')
        && Array.isArray(initializer.arguments) && initializer.arguments.length === 1 && existingIds.has(literalText(initializer.arguments[0]) ?? '')) containers.add(name);
      if (initializer.type === 'NewExpression' && scriptMember(initializer.callee, 'WebGLRenderer') && scriptIdentifier(initializer.callee.object, 'THREE')) renderers.set(name, undefined);
    };
    const canvasOwner = (value: unknown): string | undefined => scriptMember(value, 'domElement') && scriptIdentifier(value.object) ? String(value.object.name) : undefined;
    for (const statement of block.body) {
      if (!scriptNode(statement)) continue;
      if (statement.type === 'VariableDeclaration' && Array.isArray(statement.declarations)) {
        for (const declaration of statement.declarations) if (scriptNode(declaration) && scriptIdentifier(declaration.id)) bind(String(declaration.id.name), declaration.init);
      }
      const expression = statement.type === 'ExpressionStatement' && scriptNode(statement.expression) ? statement.expression : undefined;
      if (expression?.type === 'AssignmentExpression') {
        if (scriptIdentifier(expression.left)) bind(String(expression.left.name), expression.operator === '=' ? expression.right : undefined);
        if (scriptMember(expression.left, 'id')) {
          const owner = canvasOwner(expression.left.object);
          if (owner && renderers.has(owner)) renderers.set(owner, expression.operator === '=' ? literalText(expression.right) : undefined);
        } else {
          const owner = canvasOwner(expression.left);
          if (owner) renderers.delete(owner);
        }
      }
      if (expression?.type === 'CallExpression' && scriptMember(expression.callee, 'appendChild') && scriptIdentifier(expression.callee.object)
        && containers.has(String(expression.callee.object.name)) && Array.isArray(expression.arguments) && expression.arguments.length === 1) {
        const owner = canvasOwner(expression.arguments[0]), id = owner && renderers.get(owner);
        if (id) targets.add(id);
      }
    }
  });
  return targets;
}

export function interactiveTeachingTargets(outline: SceneOutline) {
  const plan = outline.interactionPlan ?? outline.teachingBrief?.interactionPlan;
  return plan ? [...new Set([...plan.initialVisibleTargetIds, ...plan.stages.flatMap(stage => stage.targetIds)])] : [];
}

/** A receipt is local to a single classroom assembly. Never persist it on
 * generated HTML or reuse it for an edited widget or a different plan. */
export type VerifiedInteractiveMount = { html: string; targetIds: readonly string[] };
export type VerifyInteractiveMount = (
  content: GeneratedInteractiveContent, targetIds: string[], staticIssues?: string[],
) => Promise<VerifiedInteractiveMount | undefined>;

/** Playback protocol validation, independent of teaching-content review. */
export function findInteractiveRuntimeContractIssues(html: string, options: {
  requiredTargetIds?: string[];
  requireReady?: boolean;
  activityLifecycle?: import('../types/stage').InteractiveActivityLifecycle;
  mounted?: VerifiedInteractiveMount;
} = {}): string[] {
  const playerManaged = options.activityLifecycle === 'player-managed-v1';
  const lifecycle = playerManaged ? undefined : inspectInteractiveLifecycle(html);
  const document = lifecycle ?? inspectInteractiveDocument(html);
  const reasons = [...document.issues];
  if (playerManaged && options.mounted?.html === html
    && options.requiredTargetIds?.every(id => options.mounted!.targetIds.includes(id))) return reasons;
  if (playerManaged) {
    for (const action of ['reset', 'complete']) {
      const controls = document.elements.filter(element => element.attrs.some(attribute => attribute.name === `data-activity-${action}`));
      const [control] = controls;
      if (controls.length !== 1 || control?.tagName !== 'button'
        || !control.attrs.some(attribute => attribute.name === 'type' && attribute.value.toLowerCase() === 'button')
        || control.attrs.some(attribute => ['disabled', 'hidden', 'inert', 'data-activity-' + (action === 'reset' ? 'complete' : 'reset')].includes(attribute.name))) {
        reasons.push(`expected one enabled native button with data-activity-${action} and type="button"`);
      }
    }
  } else if (lifecycle) {
    if (!lifecycle.signals.has('complete')) reasons.push('missing activity completion signal');
    if (!lifecycle.signals.has('reset')) reasons.push('missing activity reset signal');
    if (options.requireReady && !lifecycle.signals.has('ready')) reasons.push('missing activity ready signal');
  }
  const ids = new Set(document.elements.flatMap(element => element.attrs
    .filter(attribute => attribute.name === 'id').map(attribute => attribute.value)));
  for (const id of attachedRendererTargets(document.programs, ids)) ids.add(id);
  for (const id of new Set(options.requiredTargetIds ?? [])) {
    if (!ids.has(id)) reasons.push(`missing teaching target: ${id}`);
  }
  return reasons;
}

/**
 * Reject only high-confidence low-agency widgets. The outline planner decides
 * whether an interaction belongs in the lesson; this audit checks that a
 * generated interaction actually records meaningful exploration instead of
 * degrading into a clickable information page.
 */
export function auditInteractiveHtml(
  html: string,
  widgetType: WidgetType,
): InteractiveQualityAudit {
  const document = inspectInteractiveLifecycle(html);
  const reasons = [...document.issues];
  if (!document.signals.has('complete')) {
    reasons.push('missing meaningful activity completion signal');
  }
  if (!document.signals.has('reset')) {
    reasons.push('missing full activity reset signal');
  }

  const text = (element: { childNodes?: unknown[]; value?: string }): string => element.value
    ?? (element.childNodes ?? []).map(child => text(child as typeof element)).join(' ');
  const buttons = document.elements.filter(element => element.tagName === 'button')
    .map(element => text(element).trim()).filter(Boolean);
  const onlyPseudoNavigation = buttons.length > 0
    && buttons.every((label) => PSEUDO_INTERACTION_LABEL.test(label));
  if (
    widgetType !== 'procedural-skill'
    && onlyPseudoNavigation
    && !DIRECT_MANIPULATION_PATTERN.test(html)
    && !EXPLORATION_STATE_PATTERN.test(html)
  ) {
    reasons.push('only next/detail-style controls without learner manipulation or exploration state');
  }

  return { passed: reasons.length === 0, reasons };
}
