import { interactiveSupplementPlan } from './interactive-supplement-plan';
import { baselineInteractiveDesignGuidance, INTERACTIVE_GENERATION_POLICY } from '@openmaic/generation';
import { createCourseGenerationAiCall, withCourseGenerationAiCallContext } from '@/lib/openmaic/server/course-generation-ai-call';
import { createCourseOutputBudget } from '@/lib/openmaic/generation/course-output-budget';
import { resolveModel } from '@/lib/openmaic/server/resolve-model';
import { resolveLlmRequestTimeoutMs } from '@/lib/llm/request-policy';
import { resolveServerThinkingConfig } from '@/lib/openmaic/server/provider-config';
import { parseJsonResponse } from '@/lib/openmaic/generation/json-repair';
import type { OpenMaicSceneOutlineSnapshot } from '@/lib/session/types';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
import { fingerprintGenerationValue } from './page-checkpoints';
import { loadGenerationCheckpoint, saveGenerationCheckpoint } from './checkpoint-storage';
import type { PersistedCourseGenerationRequest } from './job-runner';

export async function planInteractiveSupplement(input: {
  jobId: string; executionId: string; request: PersistedCourseGenerationRequest;
  anchor: SceneOutline; outlineId: string; neighbours: SceneOutline[]; signal: AbortSignal;
}) {
  const { request, anchor, outlineId, signal } = input;
  const system = baselineInteractiveDesignGuidance(INTERACTIVE_GENERATION_POLICY)
    + '\nDesign one native simulation after the selected teaching page. Preserve its named entities, evidence, causal direction and teaching language. A learner must manipulate the model and see the subject itself change between initial, intermediate and final states. Label a stable reference when motion matters. Return only the requested JSON.';
  const prompt = JSON.stringify({ course: request.courseTitle, language: request.languageDirective, anchor: {
      title: anchor.title, keyPoints: anchor.keyPoints, description: anchor.description, objective: anchor.teachingObjective,
      evidence: anchor.teachingBrief?.evidence, explanation: anchor.teachingBrief?.explanation, examples: anchor.teachingBrief?.examples },
    neighbours: input.neighbours.filter(page => page.id !== anchor.id).map(page => ({ title: page.title, keyPoints: page.keyPoints })),
    output: { title: 'page title', description: 'learning task', keyPoints: ['source fact'],
      widgetOutline: { concept: 'subject', designIdea: 'visible model and causal relation', keyVariables: ['variable, range and unit'],
        initialState: 'starting state', controls: ['control id and effect'], readouts: ['observable change'], reset: 'restore starting state' },
      interactionPlan: { version: 'guided-operation-v1', estimatedOperationSec: 60, initialVisibleTargetIds: ['visible model id'],
        stages: [{ id: 'stage id', targetIds: ['control id'], segmentIds: [], operation: 'learner action', feedback: 'visible result',
          completion: 'learner chooses to finish exploration' }] } } });
  const fingerprint = fingerprintGenerationValue({ system, prompt, model: request.generationModelString, outlineId });
  const step = `aux-authoring:interactive-supplement:${fingerprint}`;
  const saved = await loadGenerationCheckpoint(input.jobId, step, { signal }) as { rawResponse?: string; complete?: boolean; attemptsStarted?: number } | null;
  let raw = saved?.rawResponse;
  if (!raw) {
    if (saved?.attemptsStarted) throw new Error('互动设计请求已经发出，尚无完整响应，请核对该次请求。');
    const model = await resolveModel({ modelString: request.generationModelString });
    const thinking = resolveServerThinkingConfig(model.providerId, 'generate-classroom') ?? model.thinkingConfig;
    const call = withCourseGenerationAiCallContext(createCourseGenerationAiCall({ responseFormat: 'json', model: model.model, modelContextWindow: model.modelInfo?.contextWindow,
      source: 'interactive-supplement-plan', vision: false, signal, thinking, maxRetries: 0, streamResponse: true,
      requireResponsePersistence: true, timeoutMs: resolveLlmRequestTimeoutMs('long-generation'),
      outputBudget: createCourseOutputBudget({ policyVersion: request.outputBudgetPolicy, resource: 'planning',
        modelOutputWindow: model.modelInfo?.outputWindow, thinking }) }), {
      requestFingerprint: fingerprint, pageId: outlineId,
      onAttemptStarting: async () => { await saveGenerationCheckpoint(input.jobId, step, { attemptsStarted: 1 }, { executionId: input.executionId }); },
      onResponse: async response => { await saveGenerationCheckpoint(input.jobId, step, { attemptsStarted: 1,
        rawResponse: response.text, complete: response.complete !== false }, { executionId: input.executionId }); },
    });
    raw = await call(system, prompt);
  } else if (!saved?.complete) throw new Error('互动设计响应中断，已保留首稿。');
  const parsed = interactiveSupplementPlan.safeParse(parseJsonResponse(raw));
  if (!parsed.success) throw new Error('互动设计首稿缺少模型、可操作变量或可观察变化。');
  const { title, description, keyPoints, widgetOutline, interactionPlan } = parsed.data;
  return { id: outlineId, order: 0, type: 'interactive', title, description, keyPoints,
    stageKey: anchor.stageKey, stageLabel: anchor.stageLabel, audience: anchor.audience,
    generationPurpose: anchor.generationPurpose, lectureSectionId: anchor.lectureSectionId,
    lectureSectionTitle: anchor.lectureSectionTitle, knowledgePointIds: anchor.knowledgePointIds,
    teachingUnitIds: anchor.teachingUnitIds,
    teachingObjective: anchor.teachingObjective, detailKind: 'interactive-practice', resourceTypes: ['interactive-demo'],
    widgetType: 'simulation', widgetOutline, interactionPlan, interactiveGenerationPolicy: INTERACTIVE_GENERATION_POLICY,
    estimatedDuration: interactionPlan.estimatedOperationSec, targetDurationSec: interactionPlan.estimatedOperationSec,
    ...(anchor.teachingBrief ? { teachingBrief: {
      ...anchor.teachingBrief, manuscript: undefined, teachingPlan: undefined, pageTask: undefined, interactionPlan,
    } } : {}) } satisfies SceneOutline & OpenMaicSceneOutlineSnapshot;
}
