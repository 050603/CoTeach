import { isWidgetType } from '@openmaic/dsl';
import type { WidgetType } from '../types/widgets';
import type { WidgetOutline } from '../types/generation';

/** The renderer's widget identities are authoritative. Historical choice names
 * select the existing quiz game without discarding their adopted task data. */
export function normalizeInteractiveWidgetContract(input: {
  widgetType: unknown; widgetOutline: unknown; pageId?: string;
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
  const choice = input.widgetType === 'single-choice' || input.widgetType === 'multiple-choice'
    || input.widgetType === 'single-choice-quiz';
  if (choice) {
    // No answer, option count, response mode or correctness is inferred here.
    return { widgetType: 'game', widgetOutline: { ...config, gameType: 'quiz',
      adoptedWidgetType: input.widgetType } as WidgetOutline };
  }
  if (!isWidgetType(input.widgetType)) return invalid(`未知 widgetType ${String(input.widgetType)}`);
  return { widgetType: input.widgetType, widgetOutline: config as WidgetOutline };
}
