import type { WidgetType } from '@openmaic/lib/types/widgets';
import { inspectInteractiveLifecycle } from './interactive-lifecycle-contract';

export interface InteractiveQualityAudit {
  passed: boolean;
  reasons: string[];
}

const DIRECT_MANIPULATION_PATTERN = /(?:<input\b|<select\b|<textarea\b|contenteditable\s*=|draggable\s*=|\b(?:pointerdown|pointermove|mousedown|mousemove|touchstart|touchmove|keydown)\b)/i;
const EXPLORATION_STATE_PATTERN = /\b(?:visited|inspected|explored|attempts?|history|observations?|comparisons?|completedStates|selectedStates|revealedPaths?)\b|new\s+Set\s*\(/i;
const PSEUDO_INTERACTION_LABEL = /^(?:下一步|上一步|继续|查看详情|查看详细信息|显示详情|展开|收起|了解更多|next|previous|prev|continue|view details?|show details?|learn more)$/i;

/** Playback protocol validation, independent of teaching-content review. */
export function findInteractiveRuntimeContractIssues(html: string, options: {
  requiredTargetIds?: string[];
  requireReady?: boolean;
} = {}): string[] {
  const document = inspectInteractiveLifecycle(html);
  const reasons = [...document.issues];
  if (!document.signals.has('complete')) reasons.push('missing activity completion signal');
  if (!document.signals.has('reset')) reasons.push('missing activity reset signal');
  if (options.requireReady && !document.signals.has('ready')) reasons.push('missing activity ready signal');
  const ids = new Set(document.elements.flatMap(element => element.attrs
    .filter(attribute => attribute.name === 'id').map(attribute => attribute.value)));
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
