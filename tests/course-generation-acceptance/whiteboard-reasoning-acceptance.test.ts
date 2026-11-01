/**
 * Opt-in provider acceptance. Only provider configuration is read; no course is saved.
 * OPENPBL_RUN_WHITEBOARD_ACCEPTANCE=1 pnpm exec vitest run --config tests/course-generation-acceptance/vitest.config.ts tests/course-generation-acceptance/whiteboard-reasoning-acceptance.test.ts
 * A saved OPENPBL_WHITEBOARD_ACCEPTANCE_RESUME_DIR plus OPENPBL_WHITEBOARD_ACCEPTANCE_REPLAY_ONLY=1 forbids provider calls.
 */
import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { ActionCompilationResult } from '@openmaic/lib/generation/action-bindings';
import type { AICallFn } from '@openmaic/lib/generation/pipeline-types';
import type { CourseGenerationAiCallContext } from '../../src/lib/openmaic/server/course-generation-ai-call';
import { auditWhiteboardLayout } from '../../src/lib/openmaic/whiteboard/layout';
import { findSpeechCueAnchorRange } from '../../src/lib/openmaic/generation/speech-cue-boundaries';
import { WHITEBOARD_REASONING_FIXTURES, whiteboardReasoningFixture } from './whiteboard-reasoning-fixtures';

it.skipIf(process.env.OPENPBL_RUN_WHITEBOARD_ACCEPTANCE !== '1')(
  'constructs six source-grounded board explanations and leaves agenda/summary on the PPT',
  async () => {
    const runtime = path.resolve(process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_DIR
      || `.openpbl-runtime/whiteboard-reasoning-acceptance/${Date.now()}`);
    if (!runtime.startsWith(`${path.resolve('.openpbl-runtime')}${path.sep}`)) {
      throw new Error('Write provider artifacts under the ignored .openpbl-runtime directory');
    }
    await fs.mkdir(runtime, { recursive: true });
    const write = (filename: string, value: unknown) => fs.writeFile(path.join(runtime, filename), JSON.stringify(value, null, 2));
    const dslRequire = createRequire(path.resolve('packages/@openmaic/dsl/package.json'));
    const Ajv = dslRequire('ajv');
    const validateAction = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(
      await fs.readFile(path.resolve('packages/@openmaic/dsl/dist/schema/action.schema.json'), 'utf8'),
    ));
    const secretDir = process.env.OPENPBL_SECRET_DIR || path.resolve('deploy/secrets');
    for (const [key, file] of [['DATABASE_URL', 'database_url.txt'], ['PROVIDER_ENCRYPTION_KEY', 'provider_encryption_key.txt']] as const) {
      if (!process.env[key]) process.env[key] = (await fs.readFile(path.join(secretDir, file), 'utf8')).trim();
    }
    const { initializeServerProviderConfig } = await import('../../src/lib/openmaic/server/provider-config');
    await initializeServerProviderConfig();
    const { resolveModel } = await import('../../src/lib/openmaic/server/resolve-model');
    const resolved = await resolveModel({ stage: 'scene-actions', modelString: process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_MODEL });
    const { createCourseGenerationAiCall, withCourseGenerationAiCallContext } = await import('../../src/lib/openmaic/server/course-generation-ai-call');
    const { createCourseOutputBudget } = await import('../../src/lib/openmaic/generation/course-output-budget');
    const { generateManuscriptVisualActions } = await import('../../src/lib/openmaic/generation/manuscript-visual-actions');
    const selected = process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_CASES?.split(',').map((item) => item.trim());
    const fixtures = WHITEBOARD_REASONING_FIXTURES.filter((fixture) => !selected || selected.includes(fixture.id));
    expect(fixtures.length).toBeGreaterThan(0);
    const resume = process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_RESUME_DIR
      ? path.resolve(process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_RESUME_DIR) : undefined;
    if (process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_REPLAY_ONLY === '1' && !resume) {
      throw new Error('Replay-only acceptance requires OPENPBL_WHITEBOARD_ACCEPTANCE_RESUME_DIR');
    }
    if (resume) {
      const prior = JSON.parse(await fs.readFile(path.join(resume, 'run.json'), 'utf8')) as { model: string; thinking: unknown };
      if (prior.model !== resolved.modelString || JSON.stringify(prior.thinking) !== JSON.stringify(resolved.thinkingConfig ?? 'provider-default')) {
        throw new Error('Resume model/thinking identity mismatch; preserve a comparable baseline');
      }
    }
    const comparisons: Array<Record<string, unknown>> = [];
    const failures: Array<{ fixture: string; message: string }> = [];
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 43 * 60_000);
    await write('run.json', { model: resolved.modelString, thinking: resolved.thinkingConfig ?? 'provider-default',
      isolatedOriginalFixtures: true, persistedCourses: false, fixtures: fixtures.map((fixture) => fixture.id), startedAt: new Date().toISOString() });
    try {
      const pending = [...fixtures];
      const worker = async () => {
        for (;;) {
          const fixture = pending.shift();
          if (!fixture) return;
          let input = whiteboardReasoningFixture(fixture);
          if (resume) {
            const previous = await fs.readFile(path.join(resume, `${fixture.id}-input.json`), 'utf8').catch(() => undefined);
            if (previous) {
              const { inputHash: previousHash, ...savedInput } = JSON.parse(previous) as { inputHash: string } & typeof input;
              const verifiedHash = createHash('sha256').update(JSON.stringify(savedInput)).digest('hex');
              if (previousHash !== verifiedHash || savedInput.outline.id !== input.outline.id
                || savedInput.teachingSourceContext !== input.teachingSourceContext
                || JSON.stringify(savedInput.narration) !== JSON.stringify(input.narration)) {
                throw new Error(`Resume immutable source/manuscript identity mismatch: ${fixture.id}`);
              }
              // Keep the exact prior slide input as well as the source/manuscript.
              // A renderer's new explicit default must not repeat a provider call.
              input = savedInput;
            }
          }
          const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
          await write(`${fixture.id}-input.json`, { inputHash, ...input });
          const results: Partial<Record<'legacy' | 'reasoning', ActionCompilationResult>> = {};
          for (const policy of ['legacy', 'reasoning'] as const) {
            let savedResponses: Array<{ text: string; complete?: boolean }> = [];
            if (resume) {
              const previousInput = await fs.readFile(path.join(resume, `${fixture.id}-input.json`), 'utf8').catch(() => undefined);
              const previousResponses = await fs.readFile(path.join(resume, `${fixture.id}-${policy}-responses.json`), 'utf8').catch(() => undefined);
              if (previousInput && previousResponses) {
                if (JSON.parse(previousInput).inputHash !== inputHash) throw new Error(`Resume input identity mismatch: ${fixture.id}`);
                savedResponses = JSON.parse(previousResponses) as typeof savedResponses;
                if (savedResponses.some((response) => response.complete === false)) throw new Error(`Cannot accept an incomplete saved provider response: ${fixture.id}/${policy}`);
              }
            }
            const responses: unknown[] = [...savedResponses];
            let savedResponsesConsumed = 0;
            const activity: unknown[] = [];
            let lastActivityWrite = 0;
            let requestCount = 0;
            const aiCall = createCourseGenerationAiCall({
              model: resolved.model, vision: false, source: 'scene-actions', signal: abort.signal,
              thinking: resolved.thinkingConfig,
              outputBudget: createCourseOutputBudget({ resource: 'actions', modelOutputWindow: resolved.modelInfo?.outputWindow,
                thinking: resolved.thinkingConfig }),
              timeoutMs: 5 * 60_000, streamResponse: true,
              executionBudget: { minTokensPerSecond: 10, startupAllowanceMs: 120_000, maxDurationMs: 20 * 60_000 },
              requireResponsePersistence: true,
              onResponse: async (response) => { responses.push(response); await write(`${fixture.id}-${policy}-responses.json`, responses); },
            });
            const observerContext: CourseGenerationAiCallContext = {
              onQueued: async (event) => {
                activity.push({ event: 'queued', ...event });
                await write(`${fixture.id}-${policy}-activity.json`, activity);
              },
              onStarted: (event) => {
                activity.push({ event: 'started', ...event });
                void write(`${fixture.id}-${policy}-activity.json`, activity).catch(() => undefined);
              },
              onActivity: (event) => {
                if (event.at - lastActivityWrite < 5_000) return;
                lastActivityWrite = event.at;
                activity.push({ event: 'activity', ...event });
                void write(`${fixture.id}-${policy}-activity.json`, activity).catch(() => undefined);
              },
              onSettled: async (event) => {
                activity.push({ event: 'settled', ...event });
                await write(`${fixture.id}-${policy}-activity.json`, activity);
              },
            };
            const observed: AICallFn = async (...args) => {
              if (savedResponsesConsumed < savedResponses.length) return savedResponses[savedResponsesConsumed++].text;
              if (savedResponses.length && (savedResponses.length >= 2 || !args[0].includes('LOCAL_WHITEBOARD_REPAIR'))) {
                throw new Error('Refusing to repeat a captured provider authoring or completed local repair');
              }
              if (process.env.OPENPBL_WHITEBOARD_ACCEPTANCE_REPLAY_ONLY === '1') {
                throw new Error('Replay-only acceptance needs another saved response; no provider request was made');
              }
              requestCount += 1;
              activity.push({ event: 'request', request: requestCount, at: new Date().toISOString() });
              await write(`${fixture.id}-${policy}-activity.json`, activity);
              console.info(`[whiteboard acceptance] ${fixture.id}: ${policy} request ${requestCount}`);
              // A local board repair owns a fresh request-attempt guard.
              return withCourseGenerationAiCallContext(aiCall, { ...observerContext })(...args);
            };
            try {
              results[policy] = await generateManuscriptVisualActions({ ...input, aiCall: observed, reasoningPolicy: policy === 'reasoning' });
              await write(`${fixture.id}-${policy}-compiled.json`, results[policy]);
              const schemaIssues = results[policy]!.actions.flatMap((action) => validateAction(action) ? [] : [{
                actionId: action.id, type: action.type, errors: structuredClone(validateAction.errors),
              }]);
              await write(`${fixture.id}-${policy}-action-schema.json`, { passed: !schemaIssues.length,
                actionCount: results[policy]!.actions.length, issues: schemaIssues });
              expect(schemaIssues).toEqual([]);
              if (savedResponses.length) {
                await write(`${fixture.id}-${policy}-responses.json`, responses);
                await write(`${fixture.id}-${policy}-resume.json`, { source: resume, inputHash, savedResponsesConsumed,
                  providerCalls: requestCount, sourceCurrentCompilation: true });
              }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              await write(`${fixture.id}-${policy}-failure.json`, { message });
              failures.push({ fixture: `${fixture.id}/${policy}`, message });
            }
          }
          const result = results.reasoning;
          if (result) {
            try {
              expect(input.narration).toEqual(whiteboardReasoningFixture(fixture).narration);
              expect(input.teachingSourceContext).toBe(fixture.source);
              expect(result.actions.filter((action) => action.type === 'speech')).toEqual(
                input.narration.segments.map(({ id, text }) => ({ id, type: 'speech', text })),
              );
              expect(auditWhiteboardLayout(result.actions)).toEqual([]);
              const boards = result.teachingToolPlan?.filter((plan) => plan.tool === 'whiteboard').map((plan) => plan.whiteboard) ?? [];
              const boardActions = result.actions.filter((action) => action.type.startsWith('wb_'));
              if (!fixture.representation) {
                expect(boards).toEqual([]);
                expect(boardActions).toEqual([]);
              } else {
                expect(boards.length).toBeGreaterThan(0);
                expect(result.issues).toEqual([]);
                expect(boards.some((board) => board?.teaching?.representation === fixture.representation)).toBe(true);
                for (const board of boards) {
                  expect(board?.teaching?.question.trim().length).toBeGreaterThan(0);
                  expect(board?.teaching?.reason.trim().length).toBeGreaterThan(0);
                  expect(board?.teaching?.sourceBasis.length).toBeGreaterThan(0);
                  for (const passage of board!.teaching!.sourceBasis) expect(fixture.source).toContain(passage);
                  expect(board!.steps.length).toBeGreaterThanOrEqual(2);
                  const seen = new Set<string>();
                  const objects = new Map(board!.reasoning?.objects.map((object) => [object.key, object]) ?? []);
                  let previous = -1;
                  for (const [index, step] of board!.steps.entries()) {
                    const segment = input.narration.segments.findIndex((item) => item.id === step.speechId);
                    expect(segment).toBeGreaterThanOrEqual(0);
                    const range = findSpeechCueAnchorRange(input.narration.segments[segment].text, step.speechAnchor);
                    expect(range).toBeTruthy();
                    const position = segment * 100_000 + range!.start;
                    expect(position).toBeGreaterThanOrEqual(previous);
                    previous = position;
                    for (const key of step.reveal ?? []) {
                      const object = objects.get(key);
                      if (object?.role === 'conclusion') expect(index).toBeGreaterThan(0);
                      for (const dependency of object?.dependsOn ?? []) expect(seen.has(dependency)).toBe(true);
                      seen.add(key);
                    }
                  }
                  const exitSegment = input.narration.segments.findIndex((item) => item.id === board!.exit.speechId);
                  const exitRange = findSpeechCueAnchorRange(input.narration.segments[exitSegment]?.text ?? '', board!.exit.speechAnchor);
                  expect(exitRange).toBeTruthy();
                  expect(exitSegment * 100_000 + exitRange!.start).toBeGreaterThan(previous);
                }
                expect(boardActions.some((action) => action.type === 'wb_open')).toBe(true);
                expect(boardActions.some((action) => action.type === 'wb_close')).toBe(true);
                for (const action of boardActions) {
                  if (action.type === 'wb_draw_text') expect(action.fontSize).toBeGreaterThanOrEqual(24);
                  if (action.type === 'wb_draw_code') expect(action.fontSize).toBeGreaterThanOrEqual(24);
                }
              }
            } catch (error) {
              failures.push({ fixture: fixture.id, message: error instanceof Error ? error.message : String(error) });
            }
          }
          comparisons.push({ fixture: fixture.id, inputHash, expectedRepresentation: fixture.representation ?? null,
            expectedSourceFactsForReview: fixture.requiredSourceFacts,
            legacy: { boardCount: results.legacy?.teachingToolPlan?.length ?? 0, issues: results.legacy?.issues },
            reasoning: { boardCount: result?.teachingToolPlan?.length ?? 0, issues: result?.issues },
            manualTeachingReviewRequired: Boolean(fixture.representation) });
          await write('comparisons.json', comparisons);
          await write('failures.json', failures);
        }
      };
      await Promise.all([worker(), worker()]);
      await write('acceptance.json', { structuralPassed: failures.length === 0, fixtures: fixtures.length,
        manualTeachingReviewRequired: true, mathematicalCorrectnessEstablishedByStructureChecks: false,
        browserPlaybackValidatedHere: false, failures, finishedAt: new Date().toISOString() });
      expect(failures).toEqual([]);
    } finally {
      clearTimeout(timeout);
    }
  },
  45 * 60_000,
);
