import { trackGenerationCall, type GenerationCallTiming } from '@/lib/course-generation/performance';
import { unsentAdmissionReason } from '@/lib/course-generation/provider-admission-wait';
import type { LanguageModel, UserModelMessage } from 'ai';
import { Output } from 'ai';
import { randomUUID } from 'node:crypto';
import { callLLM, callStreamingLLMText } from '@openmaic/lib/ai/llm';
import type { ThinkingConfig } from '@openmaic/lib/types/provider';
import type { AICallFn } from '@openmaic/lib/generation/pipeline-types';
import {
  withGenerationRetry,
  type GenerationRetryEvent,
} from '@openmaic/lib/generation/generation-retry';
import {
  runWithCourseGenerationLlmCallContext,
  withCourseGenerationLlmSlot,
  markCourseGenerationLlmStarted,
} from '@/lib/course-generation/llm-concurrency';
import {
  isFirstPassProviderRejection,
  MAX_FIRST_PASS_TRANSPORT_RETRIES,
} from '@/lib/course-generation/first-pass-policy';
import { isModelHeadersTimeout } from '@/lib/course-generation/failure-policy';
import { createLogger } from '@openmaic/lib/logger';
import { isRecoveryAuthoringTarget, prepareAuthorizedRecoveryPrompt } from '@/lib/course-generation/recovery-authoring';
import { currentGenerationExecution } from '@/lib/course-generation/execution-context';
import { reserveRecoveryContentCall } from '@/lib/course-generation/recovery-call-budget';
import { modelProviderIdentity, modelProviderTokenReservation } from '../ai/model-provider-identity';
import { withScheduledProviderCall } from '@/lib/course-generation/shared-provider-quota';
import { generationProviderQuotaLedger } from '@/lib/course-generation/provider-quota-ledger';

import {
  assertCourseContextCapacity,
  calculateCourseExecutionDurationMs,
  COURSE_EXECUTION_BUDGET_VERSION,
  type CourseExecutionBudgetOptions,
  type CourseOutputBudgetVersion,
} from '@openmaic/lib/generation/course-output-budget';

const log = createLogger('CourseGenerationAI');
// Ask the provider for JSON while keeping each raw text delta available to
// activity tracking and draft storage. Output.json() buffers partial JSON;
// the existing course parsers validate the complete authored text instead.
const jsonTextOutput = { ...Output.text(), responseFormat: Output.json().responseFormat };

const ANIMATION_CONTRACT_HEADERS = new Set([
  'INDEPENDENT_TEACHING_ANIMATION_V1',
  'INDEPENDENT_TEACHING_HTML_ANIMATION_V2',
  'INDEPENDENT_TEACHING_AUTHORED_ANIMATION_V3',
  // Both v4 and the resilient v5 contract start with this header.
  'INDEPENDENT_TEACHING_DESIGNED_ANIMATION_V4',
  'SINGLE_PASS_TEACHING_ANIMATION_V6',
  'PLANNED_FIRST_PASS_ANIMATION_V1',
  // The separately pinned planned-first-pass-v3 retains the v2 scene schema.
  'PLANNED_FIRST_PASS_ANIMATION_V2',
]);

/** Only the host-owned leading contract classifies the request. Adopted source
 * passages, prompt data and repair instructions later in the system cannot
 * turn ordinary PPT guidance or another teaching request into an animation. */
export function courseGenerationLlmRequestClass(system: string): 'core' | 'animation' {
  const header = /^([A-Z][A-Z0-9_]*):(?:[ \t]|$)/u.exec(system.trimStart())?.[1];
  return header && ANIMATION_CONTRACT_HEADERS.has(header) ? 'animation' : 'core';
}

export type CourseGenerationAuthoringResponse = {
  callId?: string;
  source: string; system: string; prompt: string; text: string;
  outputBudgetPolicy?: CourseOutputBudgetVersion;
  maxOutputTokens?: number;
  /** An interrupted/truncated response is never eligible for saved-draft acceptance. */
  complete?: boolean;
  headersTimedOut?: true;
};

export type CourseGenerationAiCallContext = {
  /** Locally assembled reference for an equivalent, less compact request.
   * Never sent, persisted as the request, or used for context occupancy. */
  minimumBudgetInput?: () => { system: string; prompt: string } | undefined;
  requestFingerprint?: string;
  pageId?: string;
  sectionId?: string;
  purpose?: string;
  attemptsStarted?: number;
  /** Request identity owns complete and partial raw drafts before parsing. */
  onResponse?: (input: CourseGenerationAuthoringResponse) => Promise<void> | void;
  onQueued?: (input: { attempt: number; totalAttempt: number; queuedAt: number }) => Promise<void> | void;
  onAttemptStarting?: (input: {
    attempt: number;
    totalAttempt: number;
    queuedAt: number;
    slotAcquiredAt: number;
    queueMs: number;
  }) => Promise<void> | void;
  onStarted?: (input: {
    attempt: number;
    totalAttempt: number;
    queueMs: number;
    startedAt: number;
    requestPolicy?: {
      maxOutputTokens?: number; thinking?: ThinkingConfig;
      outputBudgetPolicy?: CourseOutputBudgetVersion;
      executionBudgetVersion?: string; idleTimeoutMs?: number; maxDurationMs?: number;
      responseFormat?: 'json';
      contextBudget?: ReturnType<typeof assertCourseContextCapacity>;
    };
  }) => void;
  onActivity?: (input: {
    attempt: number;
    at: number;
    kind: 'reasoning' | 'text';
    reasoningCharacters: number;
    textCharacters: number;
    firstOutputAt: number;
  }) => void;
  onRetry?: (event: GenerationRetryEvent) => Promise<void> | void;
  onSettled?: (input: {
    attempt: number; totalAttempt: number; durationMs: number;
    outcome: 'response' | 'failed' | 'aborted';
  }) => Promise<void> | void;
};

type ContextualAICallFn = AICallFn & {
  withExecutionContext: (context: CourseGenerationAiCallContext) => AICallFn;
};

export function withCourseGenerationAiCallContext(
  aiCall: AICallFn,
  context: CourseGenerationAiCallContext,
): AICallFn {
  const contextual = aiCall as Partial<ContextualAICallFn>;
  return contextual.withExecutionContext?.(context) ?? aiCall;
}

type StreamDeadline = {
  signal: AbortSignal;
  markActivity: () => void;
  timeoutError: () => Error | undefined;
  dispose: () => void;
};

function createStreamDeadline(input: {
  idleTimeoutMs: number;
  maxDurationMs: number;
  signal?: AbortSignal;
}): StreamDeadline {
  const controller = new AbortController();
  let timeoutKind: 'idle' | 'maximum-duration' | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const abortFor = (kind: NonNullable<typeof timeoutKind>) => {
    if (controller.signal.aborted) return;
    timeoutKind = kind;
    controller.abort();
  };
  const armIdleTimer = () => {
    if (idleTimer) idleTimer.refresh();
    else idleTimer = setTimeout(() => abortFor('idle'), input.idleTimeoutMs);
  };
  armIdleTimer();
  const maximumTimer = setTimeout(
    () => abortFor('maximum-duration'),
    input.maxDurationMs,
  );
  return {
    signal: input.signal
      ? AbortSignal.any([controller.signal, input.signal])
      : controller.signal,
    markActivity: armIdleTimer,
    timeoutError: () => timeoutKind === 'idle'
      ? Object.assign(new Error('Course model stream timed out after no reasoning or text activity'), {
          name: 'TimeoutError', code: 'LLM_STREAM_IDLE_TIMEOUT', isRetryable: false,
        })
      : timeoutKind === 'maximum-duration'
        ? Object.assign(new Error('Course model stream exceeded its maximum duration'), {
            code: 'LLM_EXECUTION_BUDGET_EXCEEDED',
            isRetryable: false,
          })
        : undefined,
    dispose: () => {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(maximumTimer);
    },
  };
}

/** The only retry boundary for course LLM requests; model outputs are never retried. */
export function createCourseGenerationAiCall(options: {
  model: LanguageModel; vision: boolean; source: string; signal?: AbortSignal;
  maxOutputTokens?: number; timeoutMs?: number; thinking?: ThinkingConfig;
  modelContextWindow?: number;
  /** Visual token estimate per image, independent of its encoded URL length. */
  contextImageTokensPerImage?: number;
  /** Optional provider tokenizer for final prepared text; excludes image tokens. */
  estimateInputTokens?: (system: string, prompt: string) => number;
  /** Per-artifact budget, resolved once before transport retries. */
  outputBudget?: ((system: string, prompt: string) => number) & { policyVersion?: CourseOutputBudgetVersion };
  /** Simplify instructions after allocating the original output/time budget.
   * Callers must version this policy in their fingerprinted authoring input. */
  preparePrompt?: (system: string, prompt: string) => { system: string; prompt: string };
  temperature?: number;
  /** Transport retries only. Completed or invalid model output is never
   * regenerated. Large HTML widgets use one longer attempt instead. */
  maxRetries?: number;
  /** Stream large text responses so the provider can send headers before the
   * complete document has been generated. The returned contract stays text. */
  streamResponse?: boolean;
  /** Request native JSON output for object contracts before authoring starts.
   * HTML and other free text callers leave this unset. No output correction or
   * second request is commissioned when a provider rejects this format. */
  responseFormat?: 'json';
  /** Absolute safety ceiling for an active stream. The ordinary timeout is an
   * inactivity deadline and is refreshed by reasoning and visible text. */
  streamMaxDurationMs?: number;
  /** Opt in to a work-based deadline. An explicit streamMaxDurationMs still wins. */
  executionBudget?: CourseExecutionBudgetOptions;
  /** Observe completed text before parsing; diagnostic failures never replay a request. */
  onResponse?: (input: CourseGenerationAuthoringResponse) => Promise<void> | void;
  /** Production checkpoints must save the raw draft before any parsing/acceptance. */
  requireResponsePersistence?: boolean;
  /** Include the physical provider request ID for a durable wire receipt. */
  captureProviderCallId?: true;
}): AICallFn {
  const execute = async (
    system: string,
    prompt: string,
    images?: Array<{ id: string; src: string }>,
    context: CourseGenerationAiCallContext = {},
  ) => {
    let maxOutputTokens = options.outputBudget?.(system, prompt) ?? options.maxOutputTokens;
    const reference = context.minimumBudgetInput?.();
    if (reference && options.outputBudget) {
      maxOutputTokens = Math.max(maxOutputTokens ?? 0, options.outputBudget(reference.system, reference.prompt));
    }
    const prepared = options.preparePrompt?.(system, prompt);
    if (prepared) {
      system = prepared.system;
      prompt = prepared.prompt;
    }
    const recoveryPrepared = await prepareAuthorizedRecoveryPrompt(system, prompt, options.source, context);
    if (recoveryPrepared.system !== system || recoveryPrepared.prompt !== prompt) {
      maxOutputTokens = Math.max(maxOutputTokens ?? 0,
        options.outputBudget?.(recoveryPrepared.system, recoveryPrepared.prompt) ?? maxOutputTokens ?? 0) || undefined;
    }
    ({ system, prompt } = recoveryPrepared);
    const llmClass = courseGenerationLlmRequestClass(system);
    const maxDurationMs = options.streamMaxDurationMs ?? (options.executionBudget
      ? calculateCourseExecutionDurationMs(maxOutputTokens, options.timeoutMs ?? 0, options.executionBudget)
      : options.timeoutMs);
    const contextPrompt = options.vision && images?.length
      ? [prompt, ...images.map((image) => `Image reference: ${image.id}`)].join('\n') : prompt;
    const contextBudget = assertCourseContextCapacity({ system, prompt: contextPrompt,
      maxOutputTokens, modelContextWindow: options.modelContextWindow,
      estimatedTextTokens: options.estimateInputTokens?.(system, contextPrompt),
      imageCount: options.vision ? images?.length ?? 0 : 0,
      imageTokensPerImage: options.contextImageTokensPerImage,
    });
    const configuredMaxRetries = Math.max(0, Math.min(MAX_FIRST_PASS_TRANSPORT_RETRIES,
      Math.floor(options.maxRetries ?? MAX_FIRST_PASS_TRANSPORT_RETRIES)));
    const attemptsStarted = Math.max(0, Math.floor(context.attemptsStarted ?? 0));
    const maximumAttempts = configuredMaxRetries + 1;
    // Another invocation is another authoring, even if a transport allowance
    // remains. Only the retry loop of this original request can use that slot.
    if (attemptsStarted > 0) {
      throw Object.assign(
        new Error(`[${options.source}] this authoring request has already started; reuse its saved draft`),
        { code: 'LLM_RETRY_BUDGET_EXHAUSTED', isRetryable: false },
      );
    }
    let providerCallStarted = false;
    let outputStarted = false;
    let cancelledRawResponse: string | undefined;
    const persistResponse = async (text: string, complete: boolean, failure?: unknown) => {
      try {
        const response = { source: options.source, system, prompt, text, complete,
          ...(options.captureProviderCallId && providerCallStarted && lastTiming ? { callId: lastTiming.callId } : {}),
          ...(!complete && !text && isModelHeadersTimeout(failure) ? { headersTimedOut: true as const } : {}),
          ...(options.outputBudget?.policyVersion ? { outputBudgetPolicy: options.outputBudget.policyVersion } : {}),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}) };
        await context.onResponse?.(response);
        await options.onResponse?.(response);
      } catch (error) {
        if (options.requireResponsePersistence) {
          const failure = Object.assign(new Error(`[${options.source}] could not persist the model draft`, { cause: error }), {
            code: 'LLM_RESPONSE_PERSISTENCE_FAILED', isRetryable: false,
          });
          Object.defineProperty(failure, 'rawResponse', { value: text });
          throw failure;
        }
        log.warn('Could not record course model response');
      }
    };
    let lastTiming: GenerationCallTiming | undefined;
    let response: string;
    try {
    response = await withGenerationRetry(async (attempt) => {
    providerCallStarted = false;
    outputStarted = false;
    let cancelledAfterProviderFinished = false;
    const totalAttempt = attemptsStarted + attempt;
    const callId = randomUUID();
    const recovery = currentGenerationExecution()?.recovery;
    const headers = { 'X-Client-Request-Id': callId };
    const queuedAt = Date.now();
    const timing = trackGenerationCall({ callId, source: options.source, pageId: context.pageId, sectionId: context.sectionId, queuedAt });
    lastTiming = timing;
    await context.onQueued?.({ attempt, totalAttempt, queuedAt });
    const admitted = <T>(work: () => Promise<T>): Promise<T> => {
      const identity = modelProviderIdentity(options.model);
      // Synthetic model adapters do not make provider I/O. Real resolved models
      // always carry their non-public account identity from getModel().
      return identity ? withScheduledProviderCall({ ...identity, kind: 'llm', llmClass, signal: options.signal,
        estimatedTokens: modelProviderTokenReservation(identity, maxOutputTokens),
        pacingInputTokens: contextBudget.estimatedInputTokens,
        outcomeIsKnown: () => !providerCallStarted || cancelledAfterProviderFinished || undefined,
        wasProviderInvoked: () => providerCallStarted,
        ...generationProviderQuotaLedger({ source: options.source, requestFingerprint: context.requestFingerprint }),
      }, work) : withCourseGenerationLlmSlot(work, { signal: options.signal, llmClass });
    };
    return admitted(() => runWithCourseGenerationLlmCallContext(async () => {
      const slotAcquiredAt = Date.now();
      timing.admittedAt = slotAcquiredAt;
      const queueMs = slotAcquiredAt - queuedAt;
      markCourseGenerationLlmStarted(slotAcquiredAt, queueMs);
      await reserveRecoveryContentCall(options.source, context, system, prompt, attempt, callId);
      // Persist the attempt after the global slot is acquired but before any
      // provider I/O. A process exit while merely queued must not consume the
      // stage's durable request budget.
      await context.onAttemptStarting?.({
        attempt,
        totalAttempt,
        queuedAt,
        slotAcquiredAt,
        queueMs,
      });
      // Keep the marker after completion and on every failure. It prevents
      // parser/storage failures or task recovery from starting another draft.
      context.attemptsStarted = totalAttempt;
      const startedAt = Date.now();
      const requestPolicy = {
        maxOutputTokens, thinking: options.thinking,
        ...(options.outputBudget?.policyVersion ? { outputBudgetPolicy: options.outputBudget.policyVersion } : {}),
        ...(typeof options.modelContextWindow === 'number' && Number.isFinite(options.modelContextWindow)
          && options.modelContextWindow > 0 ? { contextBudget } : {}),
        ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
        ...(options.executionBudget ? {
          executionBudgetVersion: COURSE_EXECUTION_BUDGET_VERSION,
          idleTimeoutMs: options.timeoutMs, maxDurationMs,
        } : {}),
      };
      context.onStarted?.({ attempt, totalAttempt, queueMs, startedAt, requestPolicy });
      log.info(`[${options.source}] model slot acquired (attempt=${totalAttempt}/${maximumAttempts}, queueMs=${queueMs}, requestPolicy=${JSON.stringify(requestPolicy)})`);
      // Start transport deadlines after this request owns a provider slot. A
      // saturated course queue must not consume the model's execution budget.
      const streamDeadline = options.streamResponse && options.timeoutMs
        ? createStreamDeadline({
            idleTimeoutMs: options.timeoutMs,
            maxDurationMs: maxDurationMs ?? options.timeoutMs,
            signal: options.signal,
          })
        : undefined;
      const timeout = !options.streamResponse && options.timeoutMs
        ? AbortSignal.timeout(options.timeoutMs)
        : undefined;
      const signal = streamDeadline?.signal
        ?? (timeout && options.signal ? AbortSignal.any([timeout, options.signal]) : timeout ?? options.signal);
      const content: UserModelMessage['content'] = options.vision && images?.length
        ? [{ type: 'text', text: prompt }, ...images.flatMap((image) => [
            { type: 'text' as const, text: `Image reference: ${image.id}` },
            { type: 'file' as const, data: image.src,
              mediaType: /^data:(image\/[^;,]+)/i.exec(image.src)?.[1] ?? 'image/*' },
          ])]
        : prompt;
      let outcome: 'response' | 'failed' | 'aborted' = 'failed';
      try {
        signal?.throwIfAborted();
        providerCallStarted = true;
        timing.startedAt = Date.now();
        if (options.streamResponse) {
          const response = await callStreamingLLMText({
            model: options.model, headers, system, messages: [{ role: 'user', content }],
            abortSignal: signal, maxOutputTokens, maxRetries: 0,
            temperature: options.temperature,
            ...(options.responseFormat === 'json' ? { output: jsonTextOutput } : {}),
          }, options.source, options.thinking, {
            onActivity: (activity) => {
              outputStarted ||= activity.reasoningCharacters > 0 || activity.textCharacters > 0;
              if (outputStarted) timing.firstOutputAt ??= Date.now();
              streamDeadline?.markActivity();
              context.onActivity?.({ attempt, at: Date.now(), ...activity });
            },
            bypassCourseGenerationLimit: true,
          });
          outcome = 'response';
          return response;
        }
        const result = await callLLM({
          model: options.model, headers, system, messages: [{ role: 'user', content }],
          abortSignal: signal, maxOutputTokens, maxRetries: 0,
          temperature: options.temperature,
          ...(options.responseFormat === 'json' ? { output: jsonTextOutput } : {}),
        }, options.source, undefined, options.thinking, { bypassCourseGenerationLimit: true });
        outcome = 'response';
        return result.text;
      } catch (error) {
        // User cancellation wins even when it races a local deadline or the
        // provider wraps the abort in a transport error.
        if (options.signal?.aborted) {
          outcome = 'aborted';
          cancelledAfterProviderFinished = (error != null && typeof error === 'object'
            && 'providerExecutionFinished' in error && error.providerExecutionFinished === true)
            || isFirstPassProviderRejection(error, outputStarted);
          if (error && typeof error === 'object' && 'rawResponse' in error
            && typeof error.rawResponse === 'string') cancelledRawResponse = error.rawResponse;
          throw options.signal.reason;
        }
        const streamTimeoutError = streamDeadline?.timeoutError();
        // An active request exhausting our execution budget is not a broken
        // connection. Replaying it would consume the same budget again.
        const timeoutError = streamTimeoutError ?? (timeout?.aborted
          ? Object.assign(new Error('Course model request timed out'), {
              name: 'TimeoutError', code: 'LLM_REQUEST_TIMEOUT', isRetryable: false,
            }) : undefined);
        if (timeoutError) {
          if (error && typeof error === 'object' && 'rawResponse' in error) {
            Object.defineProperty(timeoutError, 'rawResponse', { value: error.rawResponse });
          }
          throw timeoutError;
        }
        throw error;
      } finally {
        streamDeadline?.dispose();
        try {
          await context.onSettled?.({ attempt, totalAttempt, durationMs: Date.now() - startedAt, outcome });
        } catch (error) {
          // A lost job lease or database write must not turn a usable model
          // response into a transport failure. The started marker remains
          // recoverable if the stage result was not committed.
          log.warn(`[${options.source}] could not persist model-attempt settlement`, error);
        }
      }
    }, { source: options.source, callId, attempt: totalAttempt, queuedAt,
      ...(recovery && isRecoveryAuthoringTarget(recovery, options.source, context) ? { recoveryRequestId: recovery.requestId } : {}),
      ...(context.requestFingerprint ? { requestFingerprint: context.requestFingerprint } : {}),
      ...(context.pageId ? { pageId: context.pageId } : {}),
      ...(context.sectionId ? { sectionId: context.sectionId } : {}),
      ...(context.purpose ? { purpose: context.purpose } : {}),
      transportRetry: attempt > 1 })).then(value => {
      timing.outcome = 'response'; return value;
    }, error => {
      timing.outcome = unsentAdmissionReason(error) ?? (error?.statusCode === 429 || error?.status === 429 ? 'provider-429' : 'failed');
      throw error;
    }).finally(() => { timing.finishedAt = Date.now(); });
  }, {
    label: options.source,
    maxRetries: Math.max(0, configuredMaxRetries - attemptsStarted),
    signal: options.signal,
    shouldRetryError: (error) => providerCallStarted && isFirstPassProviderRejection(error, outputStarted),
    onRetry: async (event) => {
      const totalFailedAttempts = attemptsStarted + event.attempt;
      log.warn(
        `[${options.source}] transient provider failure; retry ${totalFailedAttempts + 1}/${maximumAttempts} `
        + `in ${event.nextDelayMs}ms (${event.reason})`,
      );
      await context.onRetry?.({
        ...event,
        attempt: totalFailedAttempts,
        maxAttempts: maximumAttempts,
      });
    },
  });
    } catch (error) {
      const retainedResponse = error && typeof error === 'object' && 'rawResponse' in error
        ? (error as { rawResponse?: unknown }).rawResponse : undefined;
      const rawResponse = typeof retainedResponse === 'string' ? retainedResponse : cancelledRawResponse;
      // Stream interruption and usage persistence failures retain the partial
      // response. Save it without reclassifying it as an accepted stage result.
      if (typeof rawResponse === 'string') await persistResponse(rawResponse, false, error);
      throw error;
    }
    // Raw-response storage is outside the retry/deadline/slot boundary.
    await persistResponse(response, true);
    if (lastTiming) lastTiming.savedAt = Date.now();
    return response;
  };
  const aiCall = ((system, prompt, images) => execute(system, prompt, images)) as ContextualAICallFn;
  aiCall.withExecutionContext = (context) => (
    (system, prompt, images) => execute(system, prompt, images, context)
  );
  return aiCall;
}
