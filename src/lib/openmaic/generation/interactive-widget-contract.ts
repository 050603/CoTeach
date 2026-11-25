import { isWidgetType } from '@openmaic/dsl';
import type { WidgetType } from '../types/widgets';
import type { WidgetOutline } from '../types/generation';
import { INTERACTIVE_GENERATION_POLICY, isInteractiveGenerationPolicy, type InteractiveGenerationPolicy } from '@openmaic/generation';

/** Only the pinned source envelope may supply a missing task. An existing
 * page-level task stays authoritative; natural language is never compared. */
export function resolveInteractiveLearningTaskAlias(input: {
  learningTask: unknown; widgetOutline: unknown;
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
}): unknown {
  if (input.learningTask !== undefined || !isInteractiveGenerationPolicy(input.interactiveGenerationPolicy)) {
    return input.learningTask;
  }
  if (!input.widgetOutline || typeof input.widgetOutline !== 'object' || Array.isArray(input.widgetOutline)) return undefined;
  const task = (input.widgetOutline as Record<string, unknown>).learningTask;
  if (input.interactiveGenerationPolicy === INTERACTIVE_GENERATION_POLICY && task
    && typeof task === 'object' && !Array.isArray(task)) {
    const exploration = task as Record<string, unknown>;
    // Some complete exploration drafts put the explicit operation in the
    // nested task object. Adopt that exact text; keep target/expectedOutput
    // and every other source field in widgetOutline without inventing metadata.
    if (typeof exploration.operation === 'string' && exploration.operation.trim()
      && typeof exploration.expectedOutput === 'string' && exploration.expectedOutput.trim()) return exploration.operation;
  }
  return typeof task === 'string' && task.trim() ? task : undefined;
}

/** The renderer's widget identities are authoritative. Historical choice names
 * select the existing quiz game without discarding their adopted task data. */
export function normalizeInteractiveWidgetContract(input: {
  widgetType: unknown; widgetOutline: unknown; pageId?: string; learningTask?: unknown;
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
  interactionDecision?: unknown; sectionInteractivePageCount?: number; sourcePageIds?: readonly unknown[];
}): { widgetType: WidgetType; widgetOutline: WidgetOutline } {
  const invalid = (detail: string): never => {
    throw Object.assign(new Error(`互动源设计不可执行：${detail}`), {
      code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', generationFailureKind: 'source-contract',
      stage: 'content', artifactId: input.pageId, isRetryable: false,
    });
  };
  if (!input.widgetOutline || typeof input.widgetOutline !== 'object' || Array.isArray(input.widgetOutline)) {
    return invalid('widgetOutline 必须是完整对象');
  }
  const config = input.widgetOutline as Record<string, unknown>;
  if (!Object.keys(config).length) return invalid('widgetOutline 不能为空');
  let widgetType = input.widgetType;
  if (isInteractiveGenerationPolicy(input.interactiveGenerationPolicy) && config.widgetType !== undefined) {
    if (!isWidgetType(config.widgetType)) return invalid(`未知嵌套 widgetType ${String(config.widgetType)}`);
    if (isWidgetType(widgetType) && widgetType !== config.widgetType) return invalid('页级与 widgetOutline.widgetType 声明冲突');
    widgetType ??= config.widgetType;
  }
  if (isInteractiveGenerationPolicy(input.interactiveGenerationPolicy) && widgetType === undefined
    && config.widgetType === undefined && input.sectionInteractivePageCount === 1
    && input.interactionDecision && typeof input.interactionDecision === 'object' && !Array.isArray(input.interactionDecision)) {
    const decision = input.interactionDecision as Record<string, unknown>;
    const pageIds = [input.pageId, ...(input.sourcePageIds ?? [])]
      .filter((id): id is string => typeof id === 'string' && Boolean(id));
    // A sole interactive page can adopt the same draft's explicit selection.
    // Any stated identity must still name this page; never infer from gameType.
    if (decision.selected === true && isWidgetType(decision.widgetType)
      && (decision.pageId === undefined || pageIds.includes(decision.pageId as string))) {
      widgetType = decision.widgetType;
    }
  }
  // A complete variable-controlled simulation can select its executor even
  // when its author omitted the enum. Keep the actual model, controls and
  // readings; ambiguous or explicitly conflicting configurations still fail.
  const hasNamedEntries = (value: unknown, key: string) => Array.isArray(value) && value.length > 0
    && value.every(entry => entry && typeof entry === 'object' && typeof entry[key] === 'string' && entry[key].trim());
  const hasLabeledControls = (value: unknown) => Array.isArray(value) && value.length > 0
    && value.every(entry => typeof entry === 'string' && entry.trim());
  const hasText = (value: unknown) => typeof value === 'string' && Boolean(value.trim());
  const explicitSimulation = hasNamedEntries(config.controls, 'id') && hasNamedEntries(config.readouts, 'id')
    && hasText(config.initialState) && hasText(config.feedback);
  const describedSimulation = hasLabeledControls(config.controls) && hasLabeledControls(config.readouts)
    && hasText(input.learningTask ?? config.learningTask) && hasText(config.expectedOutput) && hasText(config.designIdea)
    && Array.isArray(config.keyVariables) && config.keyVariables.every(variable => variable && variable.range);
  if (input.interactiveGenerationPolicy === INTERACTIVE_GENERATION_POLICY && widgetType === undefined
    && config.widgetType === undefined && !['gameType', 'nodes', 'edges', 'language', 'scene3d', 'responseInputs'].some(key => key in config)
    && !(input.interactionDecision && typeof input.interactionDecision === 'object' && 'widgetType' in input.interactionDecision)
    && hasNamedEntries(config.keyVariables, 'name') && (explicitSimulation || describedSimulation)) widgetType = 'simulation';
  const choice = widgetType === 'single-choice' || widgetType === 'multiple-choice'
    || widgetType === 'single-choice-quiz';
  if (choice) {
    // No answer, option count, response mode or correctness is inferred here.
    return { widgetType: 'game', widgetOutline: { ...config, gameType: 'quiz',
      adoptedWidgetType: widgetType } as WidgetOutline };
  }
  if (!isWidgetType(widgetType)) return invalid(`未知 widgetType ${String(widgetType)}`);
  return { widgetType, widgetOutline: config as WidgetOutline };
}
