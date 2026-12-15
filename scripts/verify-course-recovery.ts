/** Real PostgreSQL recovery acceptance with no provider calls. Invoke through
 * run-course-recovery.mjs, which supplies a disposable database and clean cwd. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import type { Prisma } from '@prisma/client';
import type { CourseGenerationJob } from '../src/lib/course-generation/job-storage';
import type { GenerateClassroomInput } from '../src/lib/openmaic/server/classroom-generation';
import type { GenerationRecoveryState } from '../src/lib/course-generation/recovery-policy';

type Receipt = { courseId: string; jobId: string; teacherId: string; requestId: string; expectedVersion: number;
  executionId: string; cycleId: string; sourceFingerprint: string; reservation: number };
const target = 'acceptance-page-a';
const unrelated = 'acceptance-page-b';
const raw = '{"retained":"original incomplete paid page draft"';
const unrelatedRaw = '{"retained":"unrelated unknown request"';
const originalDiagram = { topology: 'graph' as const,
  nodes: [{ id: 'start', label: '输入' }, { id: 'end', label: '输出' }],
  edges: [{ from: 'start', to: 'typo' }] };
const correctedDiagram = { ...originalDiagram, edges: [{ from: 'start', to: 'end' }] };
const outlines = [{ id: target, type: 'slide' as const, title: '输入与输出', description: '输入生成输出', keyPoints: ['保留必要关系'], order: 0,
  visualIntent: { representation: 'native-diagram' as const, observationGoal: '观察真实步骤', diagram: originalDiagram } },
{ id: unrelated, type: 'slide' as const, title: '独立页面', description: '保留未知请求', keyPoints: ['独立内容'], order: 1 }];
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

async function main() {
  const url = process.env.OPENPBL_RECOVERY_ACCEPTANCE_DATABASE_URL;
  const stateFile = process.env.OPENPBL_RECOVERY_ACCEPTANCE_STATE_FILE;
  assert.ok(url && stateFile, 'Use scripts/run-course-recovery.mjs to supply disposable acceptance inputs');
  const parsed = new URL(url);
  assert.ok(['postgresql:', 'postgres:'].includes(parsed.protocol) && parsed.hostname === '127.0.0.1'
    && parsed.pathname === '/test_course_recovery', 'Acceptance requires its dedicated local test database');
  assert.equal(process.env.DATABASE_URL, undefined, 'Runner must not inherit a live database');
  assert.equal(process.env.PROVIDER_CONFIG_DATABASE_URL, undefined, 'Runner must not inherit provider storage');
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CONFIG_DATABASE_URL = url;
  let forbiddenHttpCalls = 0;
  globalThis.fetch = async () => { forbiddenHttpCalls += 1; throw new Error('Acceptance forbids provider/HTTP calls'); };
  // Import after binding the production singleton to this exact isolated DB.
  const { PrismaClient } = await import('@prisma/client');
  const guarded = new PrismaClient({ datasourceUrl: url }).$extends({ query: { $allModels: { $allOperations({ model, args, query }) {
    assert.notEqual(model, 'ProviderCredential', 'Acceptance must not read provider credentials');
    return query(args);
  } } } });
  globalThis.__openPblPrisma = guarded as unknown as InstanceType<typeof PrismaClient>;
  const { prisma } = await import('../src/lib/db/client');
  const { contentGenerationJobs } = await import('../src/lib/course-generation/job-storage');
  const { courseGenerationRecoveryCapability, recoverCourseGeneration } = await import('../src/lib/course-generation/recovery');
  const { runWithGenerationExecution } = await import('../src/lib/course-generation/execution-context');
  const { reserveRecoveryContentCall } = await import('../src/lib/course-generation/recovery-call-budget');
  const { generationRecoveryState, generationRecoverySourceFingerprint, interruptedPageRecoveries, planGenerationRecovery,
    spokenRecoveryResponseStep } = await import('../src/lib/course-generation/recovery-policy');
  const { loadGenerationCheckpoints, loadGenerationRecoveryCheckpoints, saveGenerationCheckpoint } = await import('../src/lib/course-generation/checkpoint-storage');
  const { repairInvalidSourceDiagrams } = await import('../src/lib/course-generation/source-diagram-recovery');
  const { createPblTemplateCourse, encodePblTemplate } = await import('../src/lib/platform/pbl-template');
  const { getCourse, updateCourse } = await import('../src/lib/session/server-store');
  const { fingerprintSceneOutline, fingerprintGenerationValue } = await import('../src/lib/course-generation/page-checkpoints');
  const reservation = (job: CourseGenerationJob, current: NonNullable<GenerationRecoveryState['current']>, index: number, executionId = job.executionId!, transportAttempt = 1) =>
    runWithGenerationExecution({ jobId: job.id, courseId: job.courseId, executionId, recovery: current }, () =>
      reserveRecoveryContentCall('scene-content', { pageId: target, purpose: `acceptance-${index}`, requestFingerprint: `request-${index}` },
        'complete original system', 'complete adopted source', transportAttempt, `physical-${index}-${transportAttempt}`));
  try {
    if (process.argv[2] === 'restart') {
      const receipt = JSON.parse(await readFile(stateFile, 'utf8')) as Receipt;
      const job = await contentGenerationJobs.findUnique({ where: { id: receipt.jobId } }); assert.ok(job);
      assert.equal(job.status, 'running');
      assert.equal(generationRecoverySourceFingerprint(job.request), receipt.sourceFingerprint);
      const current = generationRecoveryState(job.request).current!;
      const same = await recoverCourseGeneration('content', receipt.courseId,
        { requestId: receipt.requestId, expectedVersion: receipt.expectedVersion }, receipt.teacherId);
      assert.equal(same?.version, job.version, 'Lost acknowledgement must return the same persisted operation');
      assert.equal(await prisma.generationCheckpoint.count({ where: { jobId: job.id, step: { startsWith: 'recovery-call:v1:' + receipt.cycleId + ':' } } }), 2);
      await assert.rejects(reservation(job, current, receipt.reservation), { code: 'LLM_RETRY_BUDGET_EXHAUSTED' });
      await assert.rejects(reservation(job, current, 20), { code: 'GENERATION_RECOVERY_BUDGET_EXHAUSTED' });
      await assert.rejects(saveGenerationCheckpoint(job.id, 'acceptance:stale-write', { shouldNotSave: true }, { executionId: 'old-execution' }),
        /GENERATION_JOB_EXECUTION_LOST/);
      const saved = await loadGenerationCheckpoints(job.id);
      assert.ok(saved.authoringHistory.some((entry) => entry.request));
      const originalDraft = await prisma.generationCheckpoint.findUniqueOrThrow({ where: { jobId_step: {
        jobId: job.id, step: `authoring-history:v${receipt.expectedVersion}:authoring-response:${target}:content` } } });
      assert.equal((originalDraft.state as { text: string }).text, raw);
      assert.ok(await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: `stage-attempt:${unrelated}:content` } } }));
      assert.equal(forbiddenHttpCalls, 0);
      console.log(JSON.stringify({ database: 'disposable PostgreSQL', productionModules: true, freshProcessReread: true,
        commandReceiptAfterAcknowledgementLoss: true, concurrentTwoCallLimit: true, unknownRequestNotResent: true,
        staleExecutionRejected: true, sourceBudgetPreservedAfterGraphRepair: true, unrelatedAttemptPreserved: true,
        sourceGraphAdoptionAtomic: true, changedSourceRejectedBeforeProvider: true, rawDraftHistoryPreserved: true, providerCalls: 0 }, null, 2));
      return;
    }
    assert.equal(process.argv[2], 'exercise');
    // Compare decisions, including the additional interrupted-page options, to
    // the original full-row reader on the same committed PostgreSQL snapshot.
    const projectionJob = await prisma.generationJob.create({ data: { targetType: 'ACCEPTANCE', targetId: randomUUID(), jobType: 'COURSE_CONTENT' } });
    const jobForProjection = { id: projectionJob.id, status: 'failed', stepIndex: 2, request: { sceneOutlines: outlines },
      error: 'LLM_STREAM_INCOMPLETE' } as unknown as CourseGenerationJob;
    const originalBody = 'only-in-original-body'.repeat(5000);
    const compare = async (kind: 'design' | 'content', error: string) => {
      const fixture = { ...jobForProjection, error };
      const full = await loadGenerationCheckpoints(fixture.id);
      const expected = planGenerationRecovery(kind, fixture, full);
      const additional = kind === 'content' ? interruptedPageRecoveries(fixture, full, expected) : [];
      if (additional.length) expected.interruptedPages = additional.map(p => ({
        artifactId: p.artifactId!, stage: p.stage!, cycleId: p.cycleId!, remainingContentCalls: p.remainingContentCalls,
      }));
      assert.deepEqual(await courseGenerationRecoveryCapability(kind, fixture), expected);
      const narrow = await loadGenerationRecoveryCheckpoints(fixture.id, kind,
        kind === 'design' ? saved => spokenRecoveryResponseStep(fixture, saved) : undefined);
      assert.ok(!JSON.stringify(narrow).includes(originalBody), 'Unrelated original document was transferred');
      if (kind === 'design') {
        const targetStep = spokenRecoveryResponseStep(fixture, full);
        const actual = narrow.spokenSections.filter(row => row.state && typeof row.state === 'object'
          && !Array.isArray(row.state) && typeof row.state.rawResponse === 'string').map(row => row.step);
        assert.deepEqual(actual, targetStep ? [targetStep] : [], 'Only the exceptional target spoken document can be fetched');
      }
      return expected;
    };
    const writeProjection = (step: string, state: unknown) => saveGenerationCheckpoint(projectionJob.id, step, state);
    const identity = (id: string) => ({ schemaVersion: 1, pageKey: id, stage: 'content', inputFingerprint: id,
      modelFingerprint: 'model', outlineFingerprint: fingerprintSceneOutline(outlines.find(page => page.id === id)!), attemptsStarted: 1 });
    await writeProjection('prepared-outlines', outlines);
    await writeProjection('authoring-history:v4:usage-summary', { request: originalBody });
    await writeProjection('course-finalization', { generated: { scenes: [{ large: originalBody }] } });
    await writeProjection('failure:current', { artifactId: target, stage: 'content', code: 'LLM_STREAM_INCOMPLETE' });
    for (const id of [target, unrelated]) {
      await writeProjection(`stage-attempt:${id}:content`, identity(id));
      await writeProjection(`authoring-response:${id}:content`, { ...identity(id), complete: false, text: '', prompt: originalBody });
    }
    assert.equal((await compare('content', 'LLM_STREAM_INCOMPLETE')).interruptedPages?.length, 2);
    await writeProjection(`stage:${unrelated}:content`, { ...identity(unrelated), payload: { content: originalBody } });
    for (const response of [
      { complete: true, text: originalBody }, { complete: false, text: '{partial' },
      { complete: true, text: '' }, { complete: null, text: originalBody },
      { complete: true, rawResponse: originalBody }, { complete: true, inputFingerprint: 'changed-input', text: originalBody },
    ]) {
      await writeProjection(`authoring-response:${target}:content`, { ...identity(target), ...response });
      await compare('content', 'LLM_STREAM_INCOMPLETE');
    }
    await writeProjection('failure:current', { code: 'COURSE_REQUIRED_RESOURCES_INCOMPLETE' });
    assert.equal((await compare('content', 'missing required audio')).stage, 'resources');
    const shapeError = '小节口播无法编译: 小节创作需要 JSON 对象';
    await writeProjection('design-authoring:spoken-section:0', { complete: true, rawResponse: originalBody });
    await writeProjection('course-design:spoken-section:0', { status: 'validated' });
    await writeProjection('course-design-attempt:spoken-section:1', { attemptsStarted: 1 });
    await writeProjection('failure:current', {});
    for (const rawResponse of ['[]', 'not json', '{"pages":[]}']) {
      await writeProjection('design-authoring:spoken-section:1', { complete: true, rawResponse });
      await compare('design', shapeError);
      await writeProjection('failure:current', { code: 'INVALID_GENERATED_SPOKEN_SECTION_STRUCTURE', artifactId: 'spoken-section:1',
        responseFingerprint: fingerprintGenerationValue(rawResponse) });
      await compare('design', 'invalid content');
      await writeProjection('failure:current', {});
    }
    console.log('PASS recovery metadata projection matches full evidence for page identities, empty and partial bodies, finalized media, and historical spoken sources');
    const teacherId = randomUUID(), courseId = randomUUID();
    await prisma.user.create({ data: { id: teacherId, username: 'recovery-acceptance', usernameKey: 'recovery-acceptance',
      displayName: 'Isolated acceptance teacher', passwordHash: 'test-only-unusable-password', role: 'TEACHER' } });
    const course = createPblTemplateCourse(courseId, { name: 'Recovery acceptance' });
    course.content._openmaicSceneOutlines = outlines;
    await prisma.classroomTemplate.create({ data: { id: courseId, ownerId: teacherId, title: course.name,
      versions: { create: { version: 1, snapshot: json(encodePblTemplate(course)) } } } });
    const job = await contentGenerationJobs.create({ data: { courseId, requestedBy: teacherId, status: 'failed', version: 8,
      request: { courseId, requirement: 'Original accepted teaching source', sceneOutlines: outlines }, error: 'diagram-edge-endpoint' } });
    const attempt = (id: string) => ({ schemaVersion: 1, pageKey: id, stage: 'content', outlineFingerprint: fingerprintSceneOutline(outlines.find(page => page.id === id)!),
      modelFingerprint: 'acceptance-model', inputFingerprint: `input-${id}`, attemptsStarted: 1, status: 'started' });
    for (const [id, text] of [[target, raw], [unrelated, unrelatedRaw]]) {
      await saveGenerationCheckpoint(job.id, `stage-attempt:${id}:content`, attempt(id));
      await saveGenerationCheckpoint(job.id, `authoring-response:${id}:content`, { ...attempt(id), text, complete: false, source: 'scene-content' });
    }
    await saveGenerationCheckpoint(job.id, 'prepared-outlines', outlines);
    await saveGenerationCheckpoint(job.id, 'failure:current', { code: 'diagram-edge-endpoint', artifactId: target, stage: 'diagram' });
    await saveGenerationCheckpoint(job.id, 'source-diagram-repair:retained-fixture', { schemaVersion: 1, artifactId: target,
      rawResponse: 'retained original graph response', status: 'response', complete: true });
    const requestId = `teacher:${randomUUID()}`;
    const commands = await Promise.allSettled(Array.from({ length: 3 }, () => recoverCourseGeneration('content', courseId,
      { requestId, expectedVersion: job.version }, teacherId)));
    assert.ok(commands.every((result) => result.status === 'fulfilled'), `Concurrent duplicate command must return a durable receipt: ${commands
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => String(result.reason)).join('; ')}`);
    const queued = await contentGenerationJobs.findUnique({ where: { id: job.id } }); assert.ok(queued);
    assert.equal(queued.status, 'queued'); assert.equal(queued.version, job.version + 1);
    await assert.rejects(recoverCourseGeneration('content', courseId, { requestId: `different:${randomUUID()}`, expectedVersion: job.version }, teacherId),
      { code: 'GENERATION_JOB_CONFLICT', status: 409 });
    const recovery = generationRecoveryState(queued.request); assert.equal(Object.values(recovery.cycles).flatMap(cycle => cycle.attempts).length, 1);
    const retained = await prisma.generationCheckpoint.findUniqueOrThrow({ where: { jobId_step: { jobId: job.id,
      step: `authoring-response:${unrelated}:content` } } });
    assert.equal((retained.state as { text: string }).text, unrelatedRaw);
    assert.equal(await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: `stage-attempt:${target}:content` } } }), null);
    const history = await prisma.generationCheckpoint.findUniqueOrThrow({ where: { jobId_step: { jobId: job.id,
      step: `authoring-history:v${job.version}:authoring-response:${target}:content` } } });
    assert.equal((history.state as { text: string }).text, raw);
    assert.ok(await prisma.generationCheckpoint.findUnique({ where: { jobId_step: { jobId: job.id, step: 'source-diagram-repair:retained-fixture' } } }));
    const executionId = randomUUID();
    await contentGenerationJobs.update({ where: { id: job.id, status: 'queued', version: queued.version },
      data: { status: 'running', executionId, executionOwner: 'isolated-acceptance', version: { increment: 1 } } });
    const running = await contentGenerationJobs.findUnique({ where: { id: job.id } }); assert.ok(running);
    const current = generationRecoveryState(running.request).current!;
    const calls = await Promise.allSettled([0, 1, 2].map(index => reservation(running, current, index)));
    assert.equal(calls.filter(call => call.status === 'fulfilled').length, 2);
    assert.ok(calls.some(call => call.status === 'rejected' && call.reason.code === 'GENERATION_RECOVERY_BUDGET_EXHAUSTED'));
    const permittedIndex = calls.findIndex(call => call.status === 'fulfilled');
    await reservation(running, current, permittedIndex, executionId, 2);
    await reservation(running, current, permittedIndex, executionId, 2);
    const budgetReceipts = await prisma.generationCheckpoint.findMany({ where: { jobId: job.id, step: { startsWith: 'recovery-call:v1:' } } });
    assert.equal(budgetReceipts.length, 2);
    assert.ok(budgetReceipts.some(row => {
      const state = row.state as { providerCallId?: string; transportCallIds?: string[] };
      return state.providerCallId === `physical-${permittedIndex}-1` && state.transportCallIds?.length === 1
        && state.transportCallIds[0] === `physical-${permittedIndex}-2`;
    }));
    await assert.rejects(reservation(running, current, 3, 'old-execution'), /GENERATION_JOB_EXECUTION_LOST/);
    const sourceFingerprint = generationRecoverySourceFingerprint(running.request);
    // Simulate an already-paid complete source response. The production
    // helper must replay it and atomically update every authoritative copy.
    const repairFingerprint = fingerprintGenerationValue({ policy: 'source-diagram-repair-v1', cycle: current.cycleId,
      strategy: current.strategy, outline: outlines[0], model: undefined, sourceContext: undefined,
      referenceMaterials: undefined, preparationIdentity: undefined });
    const repairStep = `source-diagram-repair:${current.cycleId}:${current.strategy}:${fingerprintGenerationValue(target).slice(0, 16)}`;
    await saveGenerationCheckpoint(job.id, repairStep, { schemaVersion: 1, artifactId: target, fingerprint: repairFingerprint,
      originalDiagramFingerprint: fingerprintGenerationValue(originalDiagram), status: 'response',
      rawResponse: JSON.stringify({ diagram: correctedDiagram }), complete: true }, { executionId });
    const graphInput: GenerateClassroomInput = { requirement: 'Original accepted teaching source', sceneOutlines: outlines };
    await runWithGenerationExecution({ jobId: job.id, courseId, executionId, recovery: current }, () =>
      repairInvalidSourceDiagrams(running, graphInput, new AbortController().signal));
    assert.deepEqual(graphInput.sceneOutlines?.[0]?.visualIntent?.diagram, correctedDiagram);
    assert.deepEqual((await getCourse(courseId))?.content._openmaicSceneOutlines?.[0]?.visualIntent?.diagram, correctedDiagram);
    const preparedAfterRepair = await prisma.generationCheckpoint.findUniqueOrThrow({ where: { jobId_step: { jobId: job.id, step: 'prepared-outlines' } } });
    assert.deepEqual((preparedAfterRepair.state as unknown as typeof outlines)[0]?.visualIntent?.diagram, correctedDiagram);
    const afterGraph = await contentGenerationJobs.findUnique({ where: { id: job.id } }); assert.ok(afterGraph);
    assert.equal(generationRecoverySourceFingerprint(afterGraph.request), sourceFingerprint);
    await runWithGenerationExecution({ jobId: job.id, courseId, executionId, recovery: current }, () => updateCourse(courseId,
      value => ({ ...value, content: { ...value.content, _openmaicSceneOutlines: [{ ...outlines[0]!, visualIntent: {
        ...outlines[0]!.visualIntent!, diagram: { ...originalDiagram, annotation: 'Teacher changed the adopted source' } } }, outlines[1]!] } })));
    const changedCourse = await getCourse(courseId); assert.ok(changedCourse);
    assert.ok(changedCourse.content._openmaicSceneOutlines?.[0]?.visualIntent?.diagram?.annotation);
    await saveGenerationCheckpoint(job.id, 'prepared-outlines', outlines, { executionId });
    await assert.rejects(runWithGenerationExecution({ jobId: job.id, courseId, executionId, recovery: current }, () =>
      repairInvalidSourceDiagrams(afterGraph, { requirement: 'Original accepted teaching source', sceneOutlines: outlines } as GenerateClassroomInput,
        new AbortController().signal)), { code: 'SOURCE_CHANGED' });
    const rolledBack = await prisma.generationCheckpoint.findUniqueOrThrow({ where: { jobId_step: { jobId: job.id, step: 'prepared-outlines' } } });
    assert.deepEqual((rolledBack.state as unknown as typeof outlines)[0]?.visualIntent?.diagram, originalDiagram,
      'Source conflict must roll back an earlier prepared-outline write in the same transaction');
    assert.deepEqual((await contentGenerationJobs.findUnique({ where: { id: job.id } }))?.request, afterGraph.request);
    const snapshots = await loadGenerationCheckpoints(job.id);
    const stopped = planGenerationRecovery('content', { ...afterGraph, status: 'failed', error: 'diagram-edge-endpoint' }, snapshots);
    assert.equal(stopped.available, false, 'Two real durable reservations must survive rereads and exhaust this cycle');
    assert.equal(forbiddenHttpCalls, 0);
    const receipt: Receipt = { courseId, jobId: job.id, teacherId, requestId, expectedVersion: job.version, executionId,
      cycleId: current.cycleId, sourceFingerprint, reservation: calls.findIndex(call => call.status === 'fulfilled') };
    await writeFile(stateFile, JSON.stringify(receipt), { mode: 0o600 });
  } finally { await prisma.$disconnect(); }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
