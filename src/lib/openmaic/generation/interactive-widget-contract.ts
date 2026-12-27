import { isWidgetType } from '@openmaic/dsl';
import type { WidgetType } from '../types/widgets';
import type { WidgetOutline } from '../types/generation';
import { isAgencyOpenMaicPolicy, isOpenMaicInteractivePolicy, OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS, INTERACTIVE_GENERATION_POLICY, isInteractiveGenerationPolicy, type InteractiveGenerationPolicy } from '@openmaic/generation';

/** Only the pinned source envelope may supply a missing task. An existing
 * page-level task stays authoritative; natural language is never compared. */
export function resolveInteractiveLearningTaskAlias(input: {
  learningTask: unknown; widgetOutline: unknown;
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
}): unknown {
  if (isOpenMaicInteractivePolicy(input.interactiveGenerationPolicy)) return undefined;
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

/** Native authors can return the typed outline without repeating its discriminator.
 * Accept one complete widget family only. No text matching, default renderer,
 * or substitution when the page supplies an invalid or ambiguous declaration. */
function singleNativeWidgetFamily(config: Record<string, unknown>): WidgetType | undefined {
  const text = (value: unknown) => typeof value === 'string' && !!value.trim();
  if (!text(config.learnerTask) || 'procedureType' in config) return;
  const families = ['keyVariables', 'gameType', 'diagramType', 'visualizationType', 'language']
    .filter(key => Object.hasOwn(config, key));
  if (families.length !== 1) return;
  const list = (value: unknown) => Array.isArray(value) && value.length > 0;
  switch (families[0]) {
    case 'keyVariables':
      return text(config.concept) && Array.isArray(config.keyVariables) && config.keyVariables.length > 0
        && config.keyVariables.every(v => text(v) || (v && typeof v === 'object' && (text(v.name) || text(v.label))))
        ? 'simulation' : undefined;
    case 'gameType':
      return text(config.gameType) && text(config.challenge) && list(config.playerControls) ? 'game' : undefined;
    case 'diagramType':
      return text(config.diagramType) && list(config.nodes) ? 'diagram' : undefined;
    case 'visualizationType':
      return text(config.visualizationType) && list(config.objects) && list(config.interactions) ? 'visualization3d' : undefined;
    case 'language':
      return text(config.language) && text(config.starterCode) ? 'code' : undefined;
  }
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
  // OpenMAIC plans its own widget. No task aliases or quiz conversion.
  if (isOpenMaicInteractivePolicy(input.interactiveGenerationPolicy)) {
    // Both locations describe this page. Adopt an explicit nested discriminator
    // without guessing a renderer from the subject or another page's decision.
    let type = input.widgetType;
    if (isAgencyOpenMaicPolicy(input.interactiveGenerationPolicy) && config.widgetType !== undefined) {
      if (type !== undefined && type !== config.widgetType) return invalid('页级与 widgetOutline.widgetType 声明冲突');
      if (!Object.keys(config).some(key => key !== 'widgetType')) return invalid('widgetOutline 缺少设计内容');
      type = config.widgetType;
    }
    if (isAgencyOpenMaicPolicy(input.interactiveGenerationPolicy) && type === undefined) {
      type = singleNativeWidgetFamily(config);
    }
    if (!isWidgetType(type) || !OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS.allowedWidgetTypes.some(kind => kind === type)) {
      return invalid(`未知 widgetType ${String(type)}`);
    }
    // Keep the adopted learner task distinct from the author's worked example.
    // A section-level choice belongs to one unambiguous page only. Never forward
    // teacher notes, selection rationale or a sibling's task to a widget writer.
    if (isAgencyOpenMaicPolicy(input.interactiveGenerationPolicy)
      && config.learnerTask === undefined && input.interactionDecision
      && typeof input.interactionDecision === 'object' && !Array.isArray(input.interactionDecision)) {
      const choice = input.interactionDecision as Record<string, unknown>;
      const matches = choice.pageId === undefined ? input.sectionInteractivePageCount === 1
        : typeof choice.pageId === 'string' && !!choice.pageId.trim()
          && [input.pageId, ...(input.sourcePageIds ?? [])].includes(choice.pageId);
      if (matches && choice.selected === true && typeof choice.learnerTask === 'string' && choice.learnerTask.trim()) {
        return { widgetType: type, widgetOutline: { ...config, learnerTask: choice.learnerTask.trim() } };
      }
    }
    return { widgetType: type, widgetOutline: config as WidgetOutline };
  }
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
