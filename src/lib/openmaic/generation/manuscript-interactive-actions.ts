import type { Action } from '@openmaic/lib/types/action';
import type { SceneOutline, GeneratedInteractiveContent } from '@openmaic/lib/types/generation';
import type { NarrationModuleOutput } from './action-binding-types';
import { findInteractiveRuntimeContractIssues } from './interactive-quality';

/** Bind saved speech to the authored widget, without a second authoring call.
 * The widget owns feedback and all task steps; the player waits once after the
 * complete pre-operation narration, never fabricating a student's answer. */
export function compileManuscriptInteractiveActions(input: {
  outline: SceneOutline;
  content: GeneratedInteractiveContent;
  narration: NarrationModuleOutput;
  verifyMountedDesign?: boolean;
}): Action[] {
  const { outline, content, narration } = input;
  const plan = outline.interactionPlan ?? outline.teachingBrief?.interactionPlan;
  if (!plan) return narration.segments.map(segment => ({
    id: segment.id, type: 'speech', text: segment.text,
  }));
  const targets = [...new Set([...plan.initialVisibleTargetIds, ...plan.stages.flatMap(stage => stage.targetIds)])];
  const issues = findInteractiveRuntimeContractIssues(content.html, {
    requiredTargetIds: targets, requireReady: true, activityLifecycle: content.activityLifecycle,
    verifyAfterMount: input.verifyMountedDesign,
  });
  const segmentIds = new Set(narration.segments.map(segment => segment.id));
  for (const stage of plan.stages) for (const id of stage.segmentIds) {
    if (!segmentIds.has(id)) issues.push(`unknown interactive narration segment: ${id}`);
  }
  if (issues.length) throw Object.assign(new Error(`互动页面不能执行已采用的讲解：${issues.join('; ')}`), {
    code: 'COURSE_GENERATION_INTERACTIVE_RUNTIME_INVALID', generationFailureKind: 'technical',
    stage: 'actions', artifactId: outline.id, isRetryable: false,
  });
  return narration.segments.flatMap((segment): Action[] => {
    // A canonical paragraph can introduce several later operation stages. It
    // owns one entry focus, not a rapid tour of every control before speech
    // starts (which would leave a small screen at the final/reset control).
    // Without an exact in-speech anchor, retain the first adopted focus rather
    // than pretending these later targets have sentence-level timing.
    const stage = plan.stages.find(stage => stage.segmentIds.includes(segment.id) && stage.targetIds.length);
    const primaryTarget = stage?.targetIds[0] ?? plan.initialVisibleTargetIds[0];
    const highlightTargets = primaryTarget ? [primaryTarget] : [];
    // Attribute selectors support punctuation and Unicode in authored HTML ids.
    return [...highlightTargets.map((id, index): Action => ({
      id: `${segment.id}:target:${index}`, type: 'widget_highlight', target: `[id=${JSON.stringify(id)}]`,
    })), { id: segment.id, type: 'speech', text: segment.text }];
  });
}
