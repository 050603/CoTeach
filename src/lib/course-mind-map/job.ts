import { getCourse, updateCourse } from '@/lib/session/server-store';
import { readClassroom } from '@/lib/openmaic/server/classroom-storage';
import { initializeServerProviderConfig, resolveServerThinkingConfig } from '@/lib/openmaic/server/provider-config';
import { resolveModel } from '@/lib/openmaic/server/resolve-model';
import { createCourseGenerationAiCall } from '@/lib/openmaic/server/course-generation-ai-call';
import { createCourseOutputBudget, resolveCourseExecutionBudgetOptions } from '@/lib/openmaic/generation/course-output-budget';
import { resolveLlmRequestTimeoutMs } from '@/lib/llm/request-policy';
import { generateCourseMindMap, type CourseMindMapCheckpoint } from './generation';
import { computeCourseMindMapSourceFingerprint, isCourseMindMapSourceFingerprintCurrent } from './source';
import { resolveCourseMindMapBindings } from './bindings';
import type { CourseMindMap } from './types';
import type { Course } from '@/lib/session/types';
import type { Scene } from '@/lib/openmaic/types/stage';
import type { ThinkingConfig } from '@/lib/openmaic/types/provider';

type MindMapAuthoringOptions = {
  modelString?: string;
  thinking?: ThinkingConfig;
  omitEmptyTextbookEvidence?: boolean;
  signal?: AbortSignal;
  checkpoint?: CourseMindMapCheckpoint;
  saveCheckpoint: (checkpoint: CourseMindMapCheckpoint) => Promise<void>;
  assertExecution: () => Promise<void>;
  /** A missing supplementary map must not fail an already saved classroom. */
  onUnavailable?: (error: unknown) => Promise<void> | void;
};

export type CourseMindMapDraft = { sourceFingerprint: string; map?: CourseMindMap };

async function resolveMindMapAiCall(input: MindMapAuthoringOptions) {
  await initializeServerProviderConfig();
  const model = await resolveModel({ modelString: input.modelString });
  const configuredThinking = resolveServerThinkingConfig(model.providerId, 'generate-classroom') ?? model.thinkingConfig;
  const thinking = input.thinking ?? configuredThinking;
  const configuredBudget = createCourseOutputBudget({ resource: 'planning', modelOutputWindow: model.modelInfo?.outputWindow, thinking: configuredThinking });
  const selectedBudget = createCourseOutputBudget({ resource: 'planning', modelOutputWindow: model.modelInfo?.outputWindow, thinking });
  const outputBudget = Object.assign((system: string, prompt: string) => Math.max(
    configuredBudget(system, prompt), selectedBudget(system, prompt),
  ), { policyVersion: configuredBudget.policyVersion });
  return createCourseGenerationAiCall({
    model: model.model, modelContextWindow: model.modelInfo?.contextWindow, vision: false, source: 'course-mind-map', thinking, signal: input.signal,
    outputBudget,
    executionBudget: resolveCourseExecutionBudgetOptions(),
    timeoutMs: resolveLlmRequestTimeoutMs('long-generation'), maxRetries: 1,
    streamResponse: true, responseFormat: 'json',
  });
}

export async function prepareCourseMindMap(input: MindMapAuthoringOptions & {
  course: Course;
  scenes: Scene[];
}): Promise<CourseMindMapDraft> {
  await input.assertExecution();
  const { course, scenes } = input;
  const sourceFingerprint = computeCourseMindMapSourceFingerprint(course, scenes);
  const existing = course.content.courseMindMap;
  const checkpoint = input.checkpoint ?? (existing && isCourseMindMapSourceFingerprintCurrent(existing.sourceFingerprint, course, scenes)
    ? { schemaVersion: 1 as const, sourceFingerprint: existing.sourceFingerprint, attempts: 1, bestCandidate: existing,
      bestIssues: existing.diagnostics, complete: true } : undefined);
  let checkpointFailure: unknown;
  let checkpointFailed = false;
  try {
    const map = await generateCourseMindMap({ course, scenes, resolveAiCall: () => resolveMindMapAiCall(input), checkpoint,
      omitEmptyTextbookEvidence: input.omitEmptyTextbookEvidence,
      saveCheckpoint: async (state) => {
        try { await input.assertExecution(); await input.saveCheckpoint(state); }
        catch (error) { checkpointFailure = error; checkpointFailed = true; throw error; }
      } });
    return { sourceFingerprint, map };
  } catch (error) {
    if (checkpointFailed) throw checkpointFailure;
    if (input.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    await input.assertExecution();
    if (!input.onUnavailable) throw error;
    await input.onUnavailable(error);
    return { sourceFingerprint };
  }
}

/** Publish only against the linked classroom, using the persisted speech audio. */
export async function generateAndSaveCourseMindMap(input: MindMapAuthoringOptions & {
  courseId: string;
  classroomId: string;
  draft?: CourseMindMapDraft;
  waitForAudio?: () => Promise<unknown>;
}): Promise<CourseMindMap | undefined> {
  await input.assertExecution();
  const course = await getCourse(input.courseId);
  const classroom = await readClassroom(input.classroomId);
  if (!course || !classroom || (course.aiLearningClassroomId || course.content._openmaicClassroomId) !== classroom.id) {
    throw new Error('思维导图来源课堂与当前课程不一致');
  }
  const sourceFingerprint = computeCourseMindMapSourceFingerprint(course, classroom.scenes);
  const reuseDraft = input.draft?.sourceFingerprint === sourceFingerprint;
  const draft = reuseDraft ? input.draft! : await prepareCourseMindMap({ ...input, course, scenes: classroom.scenes });
  let map = draft.map;
  if (!map) return undefined;
  await input.waitForAudio?.();
  await input.assertExecution();
  const currentClassroom = await readClassroom(input.classroomId);
  if (!currentClassroom || computeCourseMindMapSourceFingerprint(course, currentClassroom.scenes) !== sourceFingerprint) {
    throw new Error('思维导图生成期间课堂内容已改变，候选未被采用');
  }
  if (reuseDraft || input.waitForAudio) map = resolveCourseMindMapBindings(map, currentClassroom.scenes);
  await updateCourse(input.courseId, (current) => {
    if ((current.aiLearningClassroomId || current.content._openmaicClassroomId) !== classroom.id
      || computeCourseMindMapSourceFingerprint(current, currentClassroom.scenes) !== sourceFingerprint) {
      throw new Error('思维导图生成期间课程来源已改变，候选未被采用');
    }
    return { ...current, content: { ...current.content, courseMindMap: map } };
  });
  return map;
}
