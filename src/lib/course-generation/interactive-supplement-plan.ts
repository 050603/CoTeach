import { OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS } from '@openmaic/generation';
import { z } from 'zod';
import type { Scene } from '@/lib/openmaic/types/stage';

const nonempty = z.string().trim().min(1);
const list = z.array(nonempty).min(1);
const modelFields = z.array(z.union([nonempty, z.object({ id: nonempty }).passthrough()])).min(1);
export const openMaicSupplementPlan = z.object({
  title: nonempty, description: nonempty, keyPoints: list,
  widgetType: z.enum(OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS.allowedWidgetTypes),
  widgetOutline: z.object({ concept: nonempty }).passthrough(),
  estimatedDuration: z.number().positive().optional(),
});

// Only an already-started simulation request uses the pre-migration schema.
export const interactiveSupplementPlan = z.object({
  title: nonempty, description: nonempty, keyPoints: list,
  widgetOutline: z.object({ concept: nonempty, designIdea: nonempty, keyVariables: z.array(z.union([
      nonempty, z.object({ name: nonempty }).passthrough(), z.object({ label: nonempty }).passthrough(),
    ])).min(1),
    initialState: nonempty, controls: modelFields, readouts: modelFields, reset: nonempty }).passthrough(),
  interactionPlan: z.object({ version: z.literal('guided-operation-v1'), initialVisibleTargetIds: list,
    estimatedOperationSec: z.number().int().positive(), stages: z.array(z.object({ id: nonempty,
      operation: nonempty, feedback: nonempty, completion: nonempty, targetIds: list, segmentIds: z.array(nonempty) })).min(1) }),
});

export function isCompleteSupplementScene(scene: Scene | undefined, outlineId: string): scene is Scene {
  if (scene?.outlineId !== outlineId || scene.content.type !== 'interactive' || (scene.content.activityLifecycle === 'openmaic-native-v1'
      ? !openMaicSupplementPlan.shape.widgetType.safeParse(scene.content.widgetType).success
      : scene.content.widgetType !== 'simulation')
    || !scene.content.html?.trim()) return false;
  const narration = scene.actions?.filter(action => action.type === 'speech').filter(action => action.text.trim());
  return Boolean(narration?.length && narration.every(action => action.audioUrl?.trim()));
}
