/** Opt-in paired page acceptance; never a complete-course speed claim.
 * OPENPBL_RUN_ANIMATION_FIRST_PASS_ACCEPTANCE=1
 * OPENPBL_ANIMATION_ACCEPTANCE_MANIFEST=.openpbl-runtime/.../cases.json
 * OPENPBL_ANIMATION_ACCEPTANCE_DIR=.openpbl-runtime/.../run
 * OPENPBL_ANIMATION_MAX_PROVIDER_ATTEMPTS=12
 * pnpm exec vitest run --config tests/course-generation-acceptance/vitest.config.ts tests/course-generation-acceptance/animation-first-pass-acceptance.test.ts
 * Add OPENPBL_ANIMATION_ACCEPTANCE_REPLAY_ONLY=1 to forbid ALL new provider I/O.
 * Candidate-only follow-up: OPENPBL_ANIMATION_ACCEPTANCE_CANDIDATE_ONLY=1 and
 * OPENPBL_ANIMATION_ACCEPTANCE_BASELINE_DIR=.openpbl-runtime/.../prior-run.
 * Explicit unpaired profiling: CANDIDATE_ONLY=1 and
 * OPENPBL_ANIMATION_ACCEPTANCE_MEASURE_ONLY=1, without BASELINE_DIR.
 * This records fresh provider latency but can never pass paired quality.
 * OPENPBL_ANIMATION_ACCEPTANCE_AUTHORING_VERSION=planned-first-pass-v2 pins
 * only the v6 candidate; the saved v5 author contract stays unchanged.
 * OPENPBL_ANIMATION_ACCEPTANCE_PREFLIGHT_ONLY=1 records exact request budgets
 * and identities without sending any provider request.
 * Inputs are complete immutable source/slide/manuscript files, not short prompts.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { AICallFn } from '../../src/lib/openmaic/generation/pipeline-types';
import type { ActionCompilationResult } from '../../src/lib/openmaic/generation/action-bindings';
import { PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION,
  STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION,
  isFirstPassTeachingAnimationAuthoringVersion,
  type TeachingAnimationAuthoringVersion, type TeachingAnimationPolicy } from '../../src/lib/openmaic/teaching-animation/policy';
import type { CourseGenerationAuthoringResponse } from '../../src/lib/openmaic/server/course-generation-ai-call';
import { acceptanceFingerprint as hash, ignoredAcceptancePath, readAcceptanceJson as read, writeAcceptanceJson as write,
  validateAnimationAcceptanceManifest, validateAnimationAcceptanceInput, reserveAcceptanceProviderAttempt, animationPairQualityAccepted,
  readAnimationAcceptanceBaseline,
  readAnimationAcceptanceSavedAuthor,
  type AnimationPairQualityReview } from './animation-first-pass-contract';
import { teacherLaunchAuditContract } from './teacher-launch-audit-contract';

function candidateAuthoringVersion(value: string | undefined): TeachingAnimationAuthoringVersion | undefined {
  if (value === undefined || isFirstPassTeachingAnimationAuthoringVersion(value)) return value;
  throw new Error('OPENPBL_ANIMATION_ACCEPTANCE_AUTHORING_VERSION must be planned-first-pass-v1, planned-first-pass-v2, planned-first-pass-v3 or unset');
}
const candidateAuthoringOptions = (policy: TeachingAnimationPolicy, version: TeachingAnimationAuthoringVersion | undefined) =>
  policy === 'teaching-animation-v6' && version ? { teachingAnimationAuthoringVersion: version } : {};
const candidateAuthoringIdentity = (version: TeachingAnimationAuthoringVersion | undefined) =>
  version ? { candidateAuthoringVersion: version } : {};

it.skipIf(process.env.OPENPBL_RUN_ANIMATION_FIRST_PASS_ACCEPTANCE !== '1')(
  'compares the v6 first draft with the v5 adopted final at unchanged model, thinking, source and output allowance', async () => {
    const manifestFile = process.env.OPENPBL_ANIMATION_ACCEPTANCE_MANIFEST;
    if (!manifestFile) throw new Error('OPENPBL_ANIMATION_ACCEPTANCE_MANIFEST must identify complete immutable page inputs');
    const manifest = validateAnimationAcceptanceManifest(await read(ignoredAcceptancePath(manifestFile)));
    const runtime = ignoredAcceptancePath(process.env.OPENPBL_ANIMATION_ACCEPTANCE_DIR ?? `.openpbl-runtime/animation-first-pass/${Date.now()}`);
    const replayOnly = process.env.OPENPBL_ANIMATION_ACCEPTANCE_REPLAY_ONLY === '1';
    const preflightOnly = process.env.OPENPBL_ANIMATION_ACCEPTANCE_PREFLIGHT_ONLY === '1';
    const candidateOnly = process.env.OPENPBL_ANIMATION_ACCEPTANCE_CANDIDATE_ONLY === '1';
    const measureOnly = process.env.OPENPBL_ANIMATION_ACCEPTANCE_MEASURE_ONLY === '1';
    const authoringVersion = candidateAuthoringVersion(process.env.OPENPBL_ANIMATION_ACCEPTANCE_AUTHORING_VERSION);
    const baselineRuntime = process.env.OPENPBL_ANIMATION_ACCEPTANCE_BASELINE_DIR;
    if (measureOnly && (!candidateOnly || baselineRuntime)) throw new Error('Unpaired measurement requires candidate-only mode without a baseline; it cannot replace paired quality acceptance');
    if (candidateOnly && !baselineRuntime && !measureOnly) throw new Error('Candidate-only acceptance requires an explicit read-only baseline runtime');
    if (baselineRuntime) ignoredAcceptancePath(baselineRuntime);
    if (candidateOnly && baselineRuntime && ignoredAcceptancePath(baselineRuntime) === runtime) throw new Error('Candidate-only outputs must not modify the read-only baseline runtime');
    const maxProviderAttempts = Number(process.env.OPENPBL_ANIMATION_MAX_PROVIDER_ATTEMPTS ?? '0');
    if (!replayOnly && !preflightOnly && (!Number.isInteger(maxProviderAttempts) || maxProviderAttempts < 1)) throw new Error('Set an explicit paid provider attempt ceiling before live acceptance');
    await fs.mkdir(runtime, { recursive: true });
    // Production credentials/configuration are read through the regular server
    // loader, but this process cannot mutate classroom/application tables.
    const secrets = process.env.OPENPBL_SECRET_DIR ?? path.resolve('deploy/secrets');
    const catalogueUrl = new URL(process.env.PROVIDER_CONFIG_DATABASE_URL || process.env.DATABASE_URL
      || (await fs.readFile(path.join(secrets, 'database_url.txt'), 'utf8')).trim());
    catalogueUrl.searchParams.set('options', `${catalogueUrl.searchParams.get('options') ?? ''} -c default_transaction_read_only=on`.trim());
    process.env.PROVIDER_CONFIG_DATABASE_URL = catalogueUrl.toString(); process.env.DATABASE_URL = '';
    process.env.PROVIDER_ENCRYPTION_KEY ||= (await fs.readFile(path.join(secrets, 'provider_encryption_key.txt'), 'utf8')).trim();
    const { installEnvironmentHttpProxy } = await import('../../src/lib/network/environment-http-proxy'); installEnvironmentHttpProxy();
    const { initializeServerProviderConfig, resolveServerThinkingConfig } = await import('../../src/lib/openmaic/server/provider-config');
    await initializeServerProviderConfig();
    const { providerPrisma: catalogue } = await import('../../src/lib/db/client');
    const [catalogueMode] = await catalogue.$queryRaw<Array<{ mode: string }>>`SELECT current_setting('transaction_read_only') AS mode`;
    expect(catalogueMode?.mode).toBe('on');
    const { resolveModel } = await import('../../src/lib/openmaic/server/resolve-model');
    // Match generateClassroom's teacher-selected model and action thinking.
    // Do not silently change models via a special benchmark-only stage route.
    const resolved = await resolveModel({ modelString: process.env.OPENPBL_ANIMATION_ACCEPTANCE_MODEL });
    const thinking = resolveServerThinkingConfig(resolved.providerId, 'scene-actions')
      ?? resolveServerThinkingConfig(resolved.providerId, 'scene-content') ?? resolved.thinkingConfig;
    const { createCourseGenerationAiCall, withCourseGenerationAiCallContext } = await import('../../src/lib/openmaic/server/course-generation-ai-call');
    const { createCourseOutputBudget, resolveCourseExecutionBudgetOptions } = await import('../../src/lib/openmaic/generation/course-output-budget');
    const { resolveLlmRequestTimeoutMs } = await import('../../src/lib/llm/request-policy');
    const { generateManuscriptVisualActions } = await import('../../src/lib/openmaic/generation/manuscript-visual-actions');
    const { teachingAnimationFirstPassBudgetReference } = await import('../../src/lib/openmaic/generation/manuscript-teaching-animations');
    const { runWithCourseGenerationLlmContext, courseGenerationLlmConcurrencySnapshot } = await import('../../src/lib/course-generation/llm-concurrency');
    const { runWithGenerationProviderQuotaObserver } = await import('../../src/lib/course-generation/provider-quota-ledger');
    const { auditTeachingAnimationInBrowser, closeTeachingAnimationAuditBrowser } = await import('../../src/lib/openmaic/teaching-animation/browser-audit');
    const auditContract = await teacherLaunchAuditContract(); await write(path.join(runtime, 'audit-contract.json'), auditContract);
    const executionBudget = resolveCourseExecutionBudgetOptions();
    const modelIdentity = { model: resolved.modelString, provider: resolved.providerId, thinking: thinking ?? 'provider-default',
      transportContract: 'course-generation-stream-json-v1',
      contextWindow: resolved.modelInfo?.contextWindow ?? null, outputWindow: resolved.modelInfo?.outputWindow ?? null,
      connectionFingerprint: hash({ endpoint: resolved.baseUrl, credential: resolved.apiKey }) };
    const identity = { version: 'animation-first-pass-acceptance-v1', manifestFingerprint: hash(manifest), modelIdentity, executionBudget,
      ...candidateAuthoringIdentity(authoringVersion),
      ...(candidateOnly ? { candidateOnly: true, ...(measureOnly ? { measureOnly: true }
        : { baselineRuntime: ignoredAcceptancePath(baselineRuntime!) }) } : {}) };
    const priorRun = await read(path.join(runtime, 'run.json'));
    if (priorRun) expect(priorRun).toEqual(identity); else await write(path.join(runtime, 'run.json'), identity);
    const selection = process.env.OPENPBL_ANIMATION_ACCEPTANCE_CASES?.split(',').map(value => value.trim());
    const cases = manifest.cases.filter(fixture => !selection || selection.includes(fixture.id)); expect(cases.length).toBeGreaterThan(0);
    const outputBudget = createCourseOutputBudget({ resource: 'teaching-animation', thinking, modelOutputWindow: resolved.modelInfo?.outputWindow });
    const abort = new AbortController(), invocation = randomUUID();
    const stop = () => abort.abort(new Error('Acceptance interrupted; keep started-request and partial-response receipts'));
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
    const summaries: Record<string, unknown>[] = [], failures: { id: string; message: string }[] = [];
    const pending = cases.map((fixture, index) => ({ fixture, index }));
    try {
      const worker = async () => {
        for (;;) {
          const item = pending.shift(); if (!item) return;
          const { fixture, index } = item, folder = path.join(runtime, fixture.id);
          try {
            const input = validateAnimationAcceptanceInput(await read(ignoredAcceptancePath(fixture.inputFile)));
            const inputFingerprint = hash(input); await write(path.join(folder, 'immutable-input.json'), { inputFingerprint, input });
            // Dry compilation only captures the two actual production author
            // requests. It performs no provider/network call or browser check.
            const authorRequests = new Map<TeachingAnimationPolicy, { system: string; prompt: string }>();
            for (const policy of ['teaching-animation-v5', 'teaching-animation-v6'] as const) {
              await generateManuscriptVisualActions({ ...input, teachingAnimationPolicy: policy, ...candidateAuthoringOptions(policy, authoringVersion), skipLocalRepair: true,
                aiCall: async (system, prompt) => { authorRequests.set(policy, { system, prompt }); return JSON.stringify({ pageId: input.outline.id, cues: [], teachingAnimations: [] }); } });
            }
            const readonlyBaseline = candidateOnly && !measureOnly ? await readAnimationAcceptanceBaseline(baselineRuntime!, fixture.id, {
              inputFingerprint, modelIdentity, executionBudget, baselineAuthorRequest: hash(authorRequests.get('teaching-animation-v5')),
            }) : undefined;
            const pairOutputTokens = Math.max(readonlyBaseline?.pairIdentity.pairOutputTokens ?? 0, ...[...authorRequests.values()].map(request => {
              const reference = teachingAnimationFirstPassBudgetReference(request.system, request.prompt);
              return Math.max(outputBudget(request.system, request.prompt), outputBudget(reference.system, reference.prompt),
                ...(reference.additionalReferences ?? []).map(previous => outputBudget(previous.system, previous.prompt)));
            }));
            const pairIdentity = { inputFingerprint, modelIdentity, executionBudget, pairOutputTokens,
              ...candidateAuthoringIdentity(authoringVersion),
              ...(candidateOnly ? { candidateOnly: true, ...(measureOnly ? { measureOnly: true }
                : { baselineRuntime: readonlyBaseline!.sourceRuntime }) } : {}),
              authorRequests: Object.fromEntries([...authorRequests].map(([policy, request]) => [policy, hash(request)])) };
            const previousPair = await read(path.join(folder, 'pair-identity.json'));
            if (previousPair) expect(previousPair).toEqual(pairIdentity); else await write(path.join(folder, 'pair-identity.json'), pairIdentity);
            if (preflightOnly) {
              await write(path.join(folder, 'preflight.json'), { pairIdentity, priorAuthorAllowance: readonlyBaseline?.pairIdentity.pairOutputTokens,
                requests: [...authorRequests].map(([policy, request]) => {
                  const reference = teachingAnimationFirstPassBudgetReference(request.system, request.prompt);
                  return { policy, systemChars: request.system.length, promptChars: request.prompt.length,
                    estimatedOutputTokens: outputBudget(request.system, request.prompt), referenceOutputTokens: outputBudget(reference.system, reference.prompt),
                    precedingContractOutputTokens: reference.additionalReferences?.map(previous => outputBudget(previous.system, previous.prompt)) };
                }) });
              summaries.push({ id: fixture.id, preflightOnly: true, qualityPassed: false }); continue;
            }
            const results = new Map<string, ActionCompilationResult>();
            const measurements: Record<string, unknown> = {};
            if (readonlyBaseline?.adoptedFinal) {
              results.set('teaching-animation-v5', readonlyBaseline.adoptedFinal);
              measurements['teaching-animation-v5'] = { requests: 0, providerAttempts: 0, freshPerformanceEligible: false,
                readOnlySourceRuntime: readonlyBaseline.sourceRuntime, readOnlySourceMeasurement: readonlyBaseline.measurement };
            }
            // Alternate pair order to avoid assigning all warm/cold effects to
            // the same policy. Each case uses one fair teacher scheduling key.
            const order = candidateOnly ? ['teaching-animation-v6'] as const
              : index % 2 ? ['teaching-animation-v6', 'teaching-animation-v5'] as const : ['teaching-animation-v5', 'teaching-animation-v6'] as const;
            for (const policy of order) {
              const directory = path.join(folder, policy), startedAt = Date.now();
              let requests = 0, reusedRequests = 0, providerAttempts = 0, queueMs = 0, serviceMs = 0, browserMs = 0;
              const modelPhases: Array<{ fingerprint: string; purpose: string; durationMs: number;
                firstReasoningMs?: number; firstTextMs?: number; visibleOutputMs?: number }> = [];
              const requestFingerprints: string[] = [];
              const event = (value: unknown) => fs.appendFile(path.join(directory, 'events.jsonl'), JSON.stringify({ invocation, at: Date.now(), value }) + '\n');
              await fs.mkdir(directory, { recursive: true });
              const observed: AICallFn = async (system, prompt, images) => {
                const isRepair = system.includes('LOCAL_TEACHING_ANIMATION_REPAIR:');
                if (policy === 'teaching-animation-v6' && isRepair) throw new Error('The single-pass policy attempted an automatic model repair');
                requests++;
                const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
                const maxOutputTokens = Math.max(pairOutputTokens, outputBudget(system, prompt), outputBudget(reference.system, reference.prompt),
                  ...(reference.additionalReferences ?? []).map(previous => outputBudget(previous.system, previous.prompt)));
                const fingerprint = hash({ pairIdentity, policy, system, prompt, images, maxOutputTokens });
                requestFingerprints.push(fingerprint);
                const requestDirectory = path.join(directory, `request-${fingerprint}`);
                const requestIdentity = { fingerprint, inputFingerprint, modelIdentity, maxOutputTokens, isRepair, system, prompt };
                const savedRequest = await read(path.join(requestDirectory, 'request.json'));
                if (savedRequest) expect(savedRequest).toEqual(requestIdentity); else await write(path.join(requestDirectory, 'request.json'), requestIdentity);
                const saved = await read<CourseGenerationAuthoringResponse>(path.join(requestDirectory, 'response.json'));
                if (saved?.complete === true && typeof saved.text === 'string' && saved.system === system && saved.prompt === prompt) {
                  reusedRequests++; await event({ kind: 'response-reused', fingerprint }); return saved.text;
                }
                if ((await fs.readdir(requestDirectory)).some(name => /^attempt-\d+\.json$/.test(name)))
                  throw new Error('Saved provider attempt is started/unknown or incomplete; no duplicate request is allowed');
                if (replayOnly) throw new Error('Replay-only acceptance has no complete response for this exact request; no provider call was sent');
                let lastActivityAt = 0;
                let modelStartedAt: number | undefined, firstReasoningAt: number | undefined, firstTextAt: number | undefined;
                const call = createCourseGenerationAiCall({ model: resolved.model, modelContextWindow: resolved.modelInfo?.contextWindow,
                  vision: resolved.modelInfo?.capabilities?.vision === true, source: 'scene-actions', thinking,
                  signal: abort.signal, maxOutputTokens, timeoutMs: resolveLlmRequestTimeoutMs('long-generation'),
                  ...(candidateOnly ? { maxRetries: 0 } : {}),
                  streamResponse: true, responseFormat: 'json', executionBudget, requireResponsePersistence: true,
                  onResponse: response => write(path.join(requestDirectory, 'response.json'), response) });
                return withCourseGenerationAiCallContext(call, { requestFingerprint: fingerprint, pageId: input.outline.id, purpose: isRepair ? 'repair' : 'author',
                  onQueued: queued => event({ kind: 'queued', fingerprint, ...queued }),
                  onAttemptStarting: async attempt => {
                    await reserveAcceptanceProviderAttempt(runtime, requestDirectory, { fingerprint, attempt: attempt.totalAttempt }, maxProviderAttempts);
                    providerAttempts++; queueMs += attempt.queueMs; await event({ kind: 'attempt-reserved', fingerprint, ...attempt });
                  },
                  onStarted: started => { modelStartedAt = started.startedAt;
                    void event({ kind: 'started', fingerprint, ...started }).catch(() => undefined); },
                  onActivity: activity => {
                    if (activity.kind === 'reasoning' && firstReasoningAt === undefined) {
                      firstReasoningAt = activity.at;
                      void event({ kind: 'first-reasoning-output', fingerprint, at: activity.at }).catch(() => undefined);
                    }
                    if (activity.kind === 'text' && firstTextAt === undefined) {
                      firstTextAt = activity.at;
                      void event({ kind: 'first-visible-output', fingerprint, at: activity.at }).catch(() => undefined);
                    }
                    if (activity.at - lastActivityAt < 5000) return; lastActivityAt = activity.at;
                    void event({ type: 'activity', fingerprint, ...activity }).catch(() => undefined);
                  },
                  onSettled: async settled => {
                    serviceMs += settled.durationMs;
                    modelPhases.push({ fingerprint, purpose: isRepair ? 'repair' : 'author', durationMs: settled.durationMs,
                      ...(modelStartedAt !== undefined && firstReasoningAt !== undefined ? { firstReasoningMs: firstReasoningAt - modelStartedAt } : {}),
                      ...(modelStartedAt !== undefined && firstTextAt !== undefined ? { firstTextMs: firstTextAt - modelStartedAt,
                        visibleOutputMs: settled.durationMs - (firstTextAt - modelStartedAt) } : {}) });
                    await event({ kind: 'settled', fingerprint, ...settled });
                  },
                })(system, prompt, images);
              };
              const compiled = await runWithGenerationProviderQuotaObserver(
                receipt => fs.appendFile(path.join(directory, 'provider-quota-receipts.jsonl'), JSON.stringify({ invocation, at: Date.now(), ...receipt }) + '\n'),
                () => runWithCourseGenerationLlmContext(() => generateManuscriptVisualActions({ ...input,
                teachingAnimationPolicy: policy, ...candidateAuthoringOptions(policy, authoringVersion), aiCall: observed, repairAiCall: observed,
                onFirstDraft: draft => write(path.join(directory, 'first-draft.json'), draft),
                auditAnimation: async resource => {
                  const before = Date.now(); try { return await auditTeachingAnimationInBrowser(resource, { signal: abort.signal }); }
                  finally { browserMs += Date.now() - before; }
                },
              }), { teacherId: `acceptance-${hash(runtime).slice(0, 12)}-${fixture.id}`, courseId: `animation-pair-${fixture.id}`,
                onCallUsage: usage => fs.appendFile(path.join(directory, 'usage.jsonl'), JSON.stringify({ invocation, at: Date.now(), usage }) + '\n') }));
              await write(path.join(directory, 'adopted-final.json'), compiled); results.set(policy, compiled);
              const requiredResourcePresent = !fixture.animationRequired || Boolean(compiled.teachingAnimations?.length);
              const structuralPassed = requiredResourcePresent && compiled.issues.length === 0
                && (compiled.teachingAnimations ?? []).every(resource => compiled.teachingAnimationAudits?.some(audit => audit.resourceId === resource.id && audit.status === 'checked' && audit.framesChecked > 0 && audit.receipt?.complete === true));
              const measurement = { requests, reusedRequests, providerAttempts, queueMs, serviceMs, browserMs, modelPhases,
                elapsedMs: Date.now() - startedAt, serviceMsIncludesProviderCapacityWait: true, freshPerformanceEligible: reusedRequests === 0 && providerAttempts > 0,
                automaticRepairRequests: policy === 'teaching-animation-v6' ? 0 : requests - 1,
                structuralPassed, requestFingerprints, limiter: courseGenerationLlmConcurrencySnapshot() };
              measurements[policy] = measurement; await write(path.join(directory, `measurement-${invocation}.json`), measurement);
              if (policy === 'teaching-animation-v6') expect(requests).toBe(1);
              expect(compiled.actions.filter(action => action.type === 'speech')).toEqual(input.narration.segments.map(({ id, text }) => ({ id, type: 'speech', text })));
            }
            const baseline = results.get('teaching-animation-v5'), candidate = results.get('teaching-animation-v6')!;
            const qualityIdentity = { inputFingerprint, baselineFingerprint: baseline ? hash(baseline) : '', candidateFingerprint: hash(candidate) };
            const review = await read<AnimationPairQualityReview>(path.join(folder, 'quality-review.json'));
            const blindOrder = baseline ? index % 2 ? [candidate, baseline] : [baseline, candidate] : [candidate];
            for (const [blindIndex, compiled] of blindOrder.entries()) await write(path.join(folder, 'blind-review', `${blindIndex === 0 ? 'A' : 'B'}.json`), {
              input, comparisonAvailable: Boolean(baseline), result: { actions: compiled.actions, teachingAnimations: compiled.teachingAnimations, issues: compiled.issues },
            });
            const candidateStructuralPassed = (measurements['teaching-animation-v6'] as { structuralPassed: boolean }).structuralPassed;
            const summary = { id: fixture.id, kind: fixture.kind, ...qualityIdentity, measurements,
              qualityPassed: Boolean(baseline) && candidateStructuralPassed && animationPairQualityAccepted(review, qualityIdentity), qualityReviewRequired: !animationPairQualityAccepted(review, qualityIdentity),
              ...(candidateOnly ? { candidateOnly: true, ...(measureOnly ? { measureOnly: true }
                : { baselineRuntime: readonlyBaseline!.sourceRuntime }),
                baselineComparisonAvailable: Boolean(baseline), baselineMissingReason: measureOnly
                  ? 'Explicit unpaired profiling has no baseline and cannot establish quality noninferiority' : readonlyBaseline?.missingReason } : {}),
              fullCoursePerformanceValidated: false, teacherConcurrencyValidated: false };
            summaries.push(summary); await write(path.join(folder, 'comparison.json'), summary);
          } catch (error) {
            const failure = { id: fixture.id, message: error instanceof Error ? error.message : String(error) };
            failures.push(failure); await write(path.join(folder, 'failure.json'), { ...failure, invocation, at: Date.now() });
          }
          await write(path.join(runtime, 'progress.json'), { completed: summaries.length, failures, requested: cases.length });
        }
      };
      const concurrency = Math.max(1, Math.min(20, Math.floor(Number(process.env.OPENPBL_ANIMATION_ACCEPTANCE_CONCURRENCY) || 1)));
      await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
      const qualityPassed = summaries.length === cases.length && summaries.every(summary => summary.qualityPassed === true);
      await write(path.join(runtime, 'acceptance.json'), { invocation, scope: measureOnly ? 'unpaired-saved-manuscript-animation-profile' : 'paired-saved-manuscript-animation-pages',
        completed: summaries.length, requested: cases.length, qualityPassed, replayOnly, preflightOnly, candidateOnly, measureOnly, summaries, failures,
        singleTeacher45MinuteCourseP95Verified: false, twentyTeacherFullCourseVerified: false,
        reason: 'Page-level authoring comparison does not measure complete course resources or production queue persistence' });
      expect(failures).toEqual([]);
      // Complete execution alone remains a failed quality gate until review.
      if (process.env.OPENPBL_ANIMATION_REQUIRE_QUALITY_ACCEPTANCE === '1') expect(qualityPassed).toBe(true);
    } finally {
      stop(); process.off('SIGTERM', stop); process.off('SIGINT', stop);
      await closeTeachingAnimationAuditBrowser(); await catalogue.$disconnect();
    }
  }, 3 * 60 * 60_000,
);

/** Complete saved responses can be recompiled after a deterministic compiler
 * fix. The only AI-call-shaped function below returns the immutable local raw
 * text; no provider configuration, credentials, quota or transport is loaded. */
it.skipIf(process.env.OPENPBL_RUN_ANIMATION_SAVED_RESPONSE_REPLAY !== '1')(
  'recompiles exact saved author responses and runs the complete current browser audit with zero provider calls', async () => {
    const sourceRuntime = ignoredAcceptancePath(process.env.OPENPBL_ANIMATION_REPLAY_SOURCE_DIR ?? '');
    const outputRuntime = ignoredAcceptancePath(process.env.OPENPBL_ANIMATION_REPLAY_OUTPUT_DIR ?? '');
    if (sourceRuntime === outputRuntime) throw new Error('Saved compiler replay must not modify its original response/attempt ledger');
    const cases = process.env.OPENPBL_ANIMATION_ACCEPTANCE_CASES?.split(',').map(value => value.trim()).filter(Boolean);
    if (!cases?.length) throw new Error('Select explicit saved compiler replay case IDs');
    const { generateManuscriptVisualActions, TEACHING_SINGLE_PASS_ANIMATION_VISUAL_ACTION_VERSION } = await import('../../src/lib/openmaic/generation/manuscript-visual-actions');
    const { auditTeachingAnimationInBrowser, closeTeachingAnimationAuditBrowser } = await import('../../src/lib/openmaic/teaching-animation/browser-audit');
    const { TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } = await import('../../src/lib/openmaic/teaching-animation/layout-receipt');
    const summaries: Record<string, unknown>[] = [];
    try {
      for (const id of cases) {
        const saved = await readAnimationAcceptanceSavedAuthor(sourceRuntime, id);
        const folder = path.join(outputRuntime, id); let rawReuses = 0;
        const started = Date.now();
        const compiled = await generateManuscriptVisualActions({ ...saved.input, teachingAnimationPolicy: 'teaching-animation-v6',
          aiCall: async (_system, prompt) => {
            // Only the versioned authoring rules/revision may differ. Sources,
            // source/anchor identities, PPT, speech and plans remain exact.
            const previous = JSON.parse(saved.response.prompt), current = JSON.parse(prompt);
            delete previous.authoringContractRevision; delete current.authoringContractRevision;
            expect(current).toEqual(previous); rawReuses++; return saved.response.text;
          },
          repairAiCall: async () => { throw new Error('Saved compiler replay cannot buy or invent a model repair'); },
          onFirstDraft: draft => write(path.join(folder, 'compiled-first-draft.json'), draft),
          auditAnimation: resource => auditTeachingAnimationInBrowser(resource),
        });
        expect(rawReuses).toBe(1);
        expect(compiled.actions.filter(action => action.type === 'speech')).toEqual(saved.input.narration.segments.map(({ id, text }) => ({ id, type: 'speech', text })));
        const identity = { id, sourceRuntime, inputFingerprint: saved.inputFingerprint, requestFingerprint: saved.requestFingerprint,
          rawResponseFingerprint: saved.rawResponseFingerprint, compilerVersion: TEACHING_SINGLE_PASS_ANIMATION_VISUAL_ACTION_VERSION,
          rendererVersion: TEACHING_ANIMATION_AUDIT_RENDERER_VERSION };
        await write(path.join(folder, 'recompiled-final.json'), compiled);
        const technicalPassed = Boolean(compiled.teachingAnimations?.length) && compiled.issues.length === 0
          && compiled.teachingAnimations!.every(resource => compiled.teachingAnimationAudits?.some(audit => audit.resourceId === resource.id
            && audit.status === 'checked' && audit.receipt?.complete === true && audit.receipt.rendererVersion === TEACHING_ANIMATION_AUDIT_RENDERER_VERSION));
        const summary = { ...identity, providerCalls: 0, originalRawReuses: rawReuses, elapsedMs: Date.now() - started,
          resources: compiled.teachingAnimations?.length ?? 0, issues: compiled.issues, audits: compiled.teachingAnimationAudits,
          technicalPassed, qualityPassed: false, reason: 'Saved-response compilation/browser evidence is not a fresh authoring performance result or human pedagogical noninferiority review' };
        await write(path.join(folder, 'replay.json'), summary); summaries.push(summary);
      }
      await write(path.join(outputRuntime, 'replay.json'), { providerCalls: 0, summaries,
        qualityPassed: false, singleTeacher45MinuteCourseP95Verified: false, twentyTeacherFullCourseVerified: false });
    } finally { await closeTeachingAnimationAuditBrowser(); }
  }, 30 * 60_000,
);

it.each(['planned-first-pass-v1', 'planned-first-pass-v2', 'planned-first-pass-v3'])('pins %s only on captured v6 candidates and preserves the exact legacy v5 request', async requestedVersion => {
  const { generateManuscriptVisualActions } = await import('../../src/lib/openmaic/generation/manuscript-visual-actions');
  const input = validateAnimationAcceptanceInput({
    outline: { id: 'page', type: 'slide', title: '等式变换', description: '保持等式与必要条件', order: 0, keyPoints: [] },
    content: { elements: [] }, narration: { pageId: 'page', segments: [
      { id: 'speech', pageId: 'page', text: '两边同时除以同一非零数，等式仍然成立。', semanticIds: [] },
    ] }, teachingSourceContext: '等式两边同时除以同一非零数，等式仍然成立。',
  });
  const capture = async (policy: TeachingAnimationPolicy, version?: TeachingAnimationAuthoringVersion) => {
    let request: { system: string; prompt: string } | undefined;
    await generateManuscriptVisualActions({ ...input, teachingAnimationPolicy: policy,
      ...candidateAuthoringOptions(policy, version), skipLocalRepair: true,
      aiCall: async (system, prompt) => {
        expect(request).toBeUndefined(); request = { system, prompt };
        return JSON.stringify({ pageId: 'page', cues: [], teachingAnimations: [] });
      },
      repairAiCall: async () => { throw new Error('Author request capture cannot invoke a model repair'); },
    });
    expect(request).toBeDefined(); return request!;
  };
  const version = candidateAuthoringVersion(requestedVersion);
  const [legacyBaseline, versionedBaseline, legacyCandidate, versionedCandidate] = await Promise.all([
    capture('teaching-animation-v5'), capture('teaching-animation-v5', version),
    capture('teaching-animation-v6'), capture('teaching-animation-v6', version),
  ]);
  expect(versionedBaseline).toEqual(legacyBaseline);
  expect(hash(versionedBaseline)).toBe(hash(legacyBaseline));
  expect(versionedCandidate).not.toEqual(legacyCandidate);
  expect(JSON.parse(versionedCandidate.prompt)).toMatchObject({ authoringContractRevision: version });
  expect(JSON.parse(versionedCandidate.prompt).segments).toEqual(JSON.parse(legacyCandidate.prompt).segments);
  expect(candidateAuthoringOptions('teaching-animation-v5', version)).toEqual({});
});

it('rejects unknown authoring versions and keeps legacy run identities intact while isolating a newly pinned candidate', () => {
  expect(candidateAuthoringVersion(undefined)).toBeUndefined();
  expect(candidateAuthoringVersion('planned-first-pass-v1')).toBe(PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION);
  expect(candidateAuthoringVersion('planned-first-pass-v2')).toBe(STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION);
  expect(candidateAuthoringVersion('planned-first-pass-v3')).toBe(IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION);
  for (const value of ['', 'planned-first-pass-v4', 'teaching-animation-v6'])
    expect(() => candidateAuthoringVersion(value)).toThrow('must be planned-first-pass-v1, planned-first-pass-v2, planned-first-pass-v3 or unset');
  const existing = { inputFingerprint: 'exact-input', modelIdentity: 'same-model', executionBudget: 'same-budget',
    authorRequests: { 'teaching-animation-v5': 'saved-baseline', 'teaching-animation-v6': 'candidate' } };
  const legacy = { ...existing, ...candidateAuthoringIdentity(undefined) };
  const pinned = { ...existing, ...candidateAuthoringIdentity(PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION) };
  expect(legacy).toEqual(existing);
  expect(hash(legacy)).toBe(hash(existing));
  expect(hash(pinned)).not.toBe(hash(existing));
  expect(pinned.authorRequests['teaching-animation-v5']).toBe(existing.authorRequests['teaching-animation-v5']);
  expect(hash({ pairIdentity: pinned, policy: 'teaching-animation-v6', system: 'same', prompt: 'same' }))
    .not.toBe(hash({ pairIdentity: legacy, policy: 'teaching-animation-v6', system: 'same', prompt: 'same' }));
});
