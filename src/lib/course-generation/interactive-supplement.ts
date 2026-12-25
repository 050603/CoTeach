import { FREE_DESIGN_ART_DIRECTION } from '@/lib/openmaic/generation/free-design';
import { EXPERIENCE_RENDERING } from '@/lib/openmaic/generation/subject-experience';
import { LEARNER_AGENCY_RENDERING, usesFreeDesign, usesLearnerAgency, usesSubjectExperience } from '@/lib/openmaic/generation/learner-agency';
import { interactiveSupplementPlan } from './interactive-supplement-plan';
import { baselineInteractiveDesignGuidance, INTERACTIVE_GENERATION_POLICY, INTERACTIVE_GENERATION_POLICY_V3 } from '@openmaic/generation';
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
  // Existing supplements were authored with V2 even on lecture-only courses.
  const interactiveGenerationPolicy = request.updateTarget?.interactiveGenerationPolicy ?? INTERACTIVE_GENERATION_POLICY;
  const exploration = interactiveGenerationPolicy === INTERACTIVE_GENERATION_POLICY_V3;
  const agency = exploration && usesLearnerAgency(request.generationPolicyVersion);
  const experience = agency && usesSubjectExperience(request.generationPolicyVersion);
  const freeDesign = agency && usesFreeDesign(request.generationPolicyVersion);
  const system = (freeDesign ? FREE_DESIGN_ART_DIRECTION : experience ? EXPERIENCE_RENDERING : agency ? LEARNER_AGENCY_RENDERING : baselineInteractiveDesignGuidance(interactiveGenerationPolicy))
    + (exploration ? '\nThe teacher has already selected this simulation. Use the output shape below. Match each targetIds entry to a real id. Show a reading and explain its cause immediately after each change. Keep completion voluntary.' : '')
    + '\nDesign one native simulation after the selected teaching page. Preserve its named entities, evidence, causal direction and teaching language. A learner must manipulate the model and see the subject itself change between initial, intermediate and final states. Label a stable reference when motion matters. Return only the requested JSON.';
  const prompt = JSON.stringify({ course: request.courseTitle, language: request.languageDirective, anchor: {
      title: anchor.title, keyPoints: anchor.keyPoints, description: anchor.description, objective: anchor.teachingObjective,
      evidence: anchor.teachingBrief?.evidence, explanation: anchor.teachingBrief?.explanation, examples: anchor.teachingBrief?.examples },
    neighbours: input.neighbours.filter(page => page.id !== anchor.id).map(page => ({ title: page.title, keyPoints: page.keyPoints })),
    output: { title: 'page title', description: 'learning task', keyPoints: ['source fact'],
      widgetOutline: { concept: 'subject', designIdea: 'visible model and causal relation',
        keyVariables: exploration ? [{ name: 'variable', range: ['minimum', 'maximum'], unit: 'unit if applicable', initial: 'initial value' }] : ['variable, range and unit'],
        ...(freeDesign ? {} : experience ? { experience: { mode: 'explore', subject: 'recognizable model', effect: 'view | structure | process | path | construction | execution',
          before: 'visible initial subject', after: 'visible change on it', insight: 'what the change reveals' } }
          : agency ? { experiment: { input: 'learner-created trial', rule: 'adopted relationship',
          evidence: 'observable change', contrast: 'how to revise and compare' } } : {}),
        initialState: 'starting state',
        controls: exploration ? [{ id: 'control-id', label: 'control name', effect: 'what changes' }] : ['control id and effect'],
        readouts: exploration ? [{ id: 'reading-id', label: 'observable quantity', explanation: 'why the value changes' }] : ['observable change'],
        reset: 'restore starting state' },
      interactionPlan: { version: 'guided-operation-v1', estimatedOperationSec: 60, initialVisibleTargetIds: exploration ? ['control-id', 'reading-id'] : ['visible model id'],
        stages: [{ id: 'stage id', targetIds: exploration ? ['control-id'] : ['control id'], segmentIds: [], operation: 'learner action', feedback: 'visible result',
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
    widgetType: 'simulation', widgetOutline, interactionPlan, interactiveGenerationPolicy,
    estimatedDuration: interactionPlan.estimatedOperationSec, targetDurationSec: interactionPlan.estimatedOperationSec,
    ...(anchor.teachingBrief ? { teachingBrief: {
      ...anchor.teachingBrief, manuscript: undefined, teachingPlan: undefined, pageTask: undefined, interactionPlan,
    } } : {}) } satisfies SceneOutline & OpenMaicSceneOutlineSnapshot;
}
