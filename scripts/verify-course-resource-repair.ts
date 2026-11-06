/** No provider I/O. Uses only the disposable DB supplied by
 * run-course-recovery.mjs --resource-repair. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
async function main() {
  const url = process.env.OPENPBL_WORKER_ACCEPTANCE_DATABASE_URL;
  assert.ok(url && /^postgres(?:ql)?:$/u.test(new URL(url).protocol) && /test_course_recovery/u.test(new URL(url).pathname));
  assert.equal(process.env.DATABASE_URL, undefined); assert.equal(process.env.PROVIDER_CONFIG_DATABASE_URL, undefined);
  process.env.DATABASE_URL = url; process.env.PROVIDER_CONFIG_DATABASE_URL = url;
  process.env.COURSE_GENERATION_WORKER_MODE = 'external'; process.env.COURSE_GENERATION_READ_WORKERS = '0';
  let forbiddenHttpCalls = 0;
  globalThis.fetch = async () => { forbiddenHttpCalls += 1; throw new Error('Provider I/O is forbidden'); };
  const { prisma } = await import('../src/lib/db/client');
  const { persistClassroom, readClassroom, updatePersistedClassroomForEditing } = await import('../src/lib/openmaic/server/classroom-storage');
  const { queueCourseResourceRepair, readCourseResourceRepairStatus, claimCourseResourceRepair, runCourseResourceRepairJob, cancelCourseResourceRepair } = await import('../src/lib/course-generation/resource-repair-queue');
  const { resourceRepairJobs, speechSyncRepairJobs, contentGenerationJobs } = await import('../src/lib/course-generation/job-storage');
  const { createPblTemplateCourse, encodePblTemplate } = await import('../src/lib/platform/pbl-template');
  const { getCourse, updateCourse } = await import('../src/lib/session/server-store');
  const { runWithGenerationExecution } = await import('../src/lib/course-generation/execution-context');
  const { durableAdaptiveResource } = await import('../src/lib/course-generation/adaptive-resource-checkpoints');
  const { closeEventBus } = await import('../src/lib/realtime/event-bus');
  const { closeRedisClient } = await import('../src/lib/redis/client');
  try {
    if (process.argv[2] === 'editor') {
      const [classroomId, revision, stateFile] = process.argv.slice(3); const original = await readClassroom(classroomId!); assert.ok(original);
      await writeFile(stateFile!, 'ready');
      await updatePersistedClassroomForEditing(classroomId!, { stage: { ...original.stage, name: 'actual other process edit' }, scenes: original.scenes }, Number(revision));
      await writeFile(stateFile!, 'done'); return;
    }
    assert.ok(process.env.CLASSROOM_DATA_DIR && path.resolve(process.env.CLASSROOM_DATA_DIR).includes('.cache'));
    const teacherId = randomUUID(), courseId = randomUUID(), classroomId = 'resource-acceptance-' + randomUUID();
    await prisma.user.create({ data: { id: teacherId, username: teacherId, usernameKey: teacherId, displayName: 'Isolated teacher', role: 'TEACHER', passwordHash: 'unusable-test-password' } });
    const course = createPblTemplateCourse(courseId, { name: 'Resource repair persistence acceptance' });
    course.aiLearningClassroomId = classroomId; course.content._openmaicClassroomId = classroomId; course.content._openmaicSceneOutlines = [];
    await prisma.classroomTemplate.create({ data: { id: courseId, ownerId: teacherId, title: course.name,
      versions: { create: { version: 1, snapshot: json(encodePblTemplate(course)) } } } });
    const classroom = await persistClassroom({ id: classroomId, stage: { id: classroomId, name: 'Preserved classroom', createdAt: 0, updatedAt: 0 }, scenes: [] });
    const current = (await getCourse(courseId))!; assert.ok(current);
    const command = { actorId: teacherId, baseUrl: '', mode: 'missing-resources' as const, requestId: 'resource-command-' + randomUUID(), retryUnknownMediaRequestId: 'media-authorization-' + randomUUID() };
    const clicks = await Promise.all(Array.from({ length: 3 }, () => queueCourseResourceRepair(current, command)));
    assert.equal(new Set(clicks.map(value => value.status.requestId)).size, 1);
    assert.equal(await prisma.generationJob.count({ where: { targetId: courseId, jobType: 'COURSE_RESOURCE_REPAIR' } }), 1);
    let job = await claimCourseResourceRepair('missing-resources'); assert.ok(job);
    assert.equal(await claimCourseResourceRepair('missing-resources'), null);
    const originalExecution = job.executionId;
    await resourceRepairJobs.updateMany({ where: { id: job.id }, data: { leaseExpiresAt: new Date(0) } });
    const replacement = await claimCourseResourceRepair('missing-resources'); assert.ok(replacement); assert.notEqual(replacement.executionId, originalExecution);
    await runCourseResourceRepairJob(job); // stale owner has no provider or mutation permission
    assert.equal((await resourceRepairJobs.findUnique({ where: { id: job.id } }))!.executionId, replacement.executionId);
    await runCourseResourceRepairJob(replacement);
    assert.equal((await readCourseResourceRepairStatus(courseId)).status, 'completed');
    assert.equal((await readClassroom(classroomId))!.revision, classroom.revision);
    assert.equal((await resourceRepairJobs.findUnique({ where: { id: job.id } }))!.request && ((await resourceRepairJobs.findUnique({ where: { id: job.id } }))!.request as unknown as { retryUnknownMediaRequestId: string }).retryUnknownMediaRequestId, command.retryUnknownMediaRequestId);
    await assert.rejects(queueCourseResourceRepair((await getCourse(courseId))!, { ...command, requestId: 'stale-command-' + randomUUID(), expectedVersion: 0 }), { code: 'RESOURCE_REPAIR_SOURCE_CHANGED' });
    await queueCourseResourceRepair((await getCourse(courseId))!, { ...command, mode: 'speech-sync', requestId: 'sync-command-' + randomUUID(), retryUnknownMediaRequestId: undefined });
    const sync = await claimCourseResourceRepair('speech-sync'); assert.ok(sync); await runCourseResourceRepairJob(sync);
    assert.equal((await readCourseResourceRepairStatus(courseId, 'speech-sync')).status, 'completed');
    // A teacher edit queued after capture must win; recovery is inspectable and cannot overwrite it.
    await queueCourseResourceRepair((await getCourse(courseId))!, { ...command, requestId: 'edited-command-' + randomUUID() });
    const editable = (await readClassroom(classroomId))!;
    await updatePersistedClassroomForEditing(classroomId, { stage: { ...editable.stage, name: 'Teacher edit wins' }, scenes: editable.scenes }, editable.revision!);
    job = await claimCourseResourceRepair('missing-resources'); assert.ok(job); await runCourseResourceRepairJob(job);
    assert.equal((await readCourseResourceRepairStatus(courseId)).status, 'failed');
    assert.equal((await readClassroom(classroomId))!.stage.name, 'Teacher edit wins');
    await queueCourseResourceRepair((await getCourse(courseId))!, { ...command, requestId: 'cancel-command-' + randomUUID() });
    await cancelCourseResourceRepair(courseId); assert.equal((await resourceRepairJobs.findUnique({ where: { courseId } }))!.status, 'cancelled');
    // Main generation callers use the identical adaptive stage bridge.
    const branch = { id: 'adaptive', kind: 'application', title: 'A branch', objective: 'Preserve facts', keyPoints: ['source fact'], anchorKnowledgePointIds: ['k'],
      prerequisiteKnowledgePointIds: [], mainCourseOverlapSceneIds: [], noveltyStatement: 'Known source', targetDurationSec: 60, enabled: true, status: 'teacher-confirmed' };
    await updateCourse(courseId, before => ({ ...before, content: { ...before.content,
      knowledgePoints: [{ id: 'k', name: 'Original concept', description: 'The exact necessary condition' }],
      adaptiveLearningPlan: { schemaVersion: 1, enabled: true, status: 'teacher-confirmed', branches: [branch] } as never } }));
    const content = await contentGenerationJobs.create({ data: { courseId, requestedBy: teacherId, status: 'running', executionId: 'adaptive-execution', request: { generationModelString: 'isolated/no-provider' } } });
    const withAdaptive = (await getCourse(courseId))!; const adaptiveBranch = withAdaptive.content.adaptiveLearningPlan!.branches[0]!;
    await runWithGenerationExecution({ jobId: content.id, courseId, executionId: 'adaptive-execution' }, async () => {
      const bridge = (await durableAdaptiveResource(withAdaptive, adaptiveBranch))!;
      const outline = { id: 'adaptive-page', title: 'Exact fact', type: 'slide' as const, keyPoints: ['source fact'], description: 'source', order: 0 };
      await bridge.options.onSceneStageAttempt!(outline, 'content', 1, 'model', 'input');
      await assert.rejects(bridge.options.onSceneStageAttempt!(outline, 'content', 1, 'model', 'input'), { code: 'ADAPTIVE_RESOURCE_RESULT_UNKNOWN' });
      await bridge.options.onStageAuthoringResponse!({ outline, stage: 'content', modelFingerprint: 'model', inputFingerprint: 'raw-input', source: 'scene-content', system: 'original contract', prompt: 'original source', text: '{"fact":"original"}', complete: true });
    });
    await contentGenerationJobs.updateMany({ where: { id: content.id }, data: { executionId: 'adaptive-restarted' } });
    await runWithGenerationExecution({ jobId: content.id, courseId, executionId: 'adaptive-restarted' }, async () => {
      const bridge = (await durableAdaptiveResource(withAdaptive, adaptiveBranch))!;
      const outline = { id: 'adaptive-page', title: 'Exact fact', type: 'slide' as const, keyPoints: ['source fact'], description: 'source', order: 0 };
      assert.deepEqual(await bridge.options.loadStageAuthoringResponse!(outline, 'content', 'model', 'raw-input'), { text: '{"fact":"original"}', complete: true });
    });
    // Switching from the main course task to a resource task keeps one paid
    // stage ledger. A completed main job is not borrowed as an execution lease.
    await contentGenerationJobs.updateMany({ where: { id: content.id }, data: { status: 'failed', executionId: null } });
    await queueCourseResourceRepair((await getCourse(courseId))!, { ...command, requestId: 'adaptive-resource-command-' + randomUUID() });
    const resourceExecution = await claimCourseResourceRepair('missing-resources'); assert.ok(resourceExecution);
    await runWithGenerationExecution({ jobId: resourceExecution.id, courseId, executionId: resourceExecution.executionId! }, async () => {
      const bridge = (await durableAdaptiveResource(withAdaptive, adaptiveBranch))!;
      const outline = { id: 'adaptive-page', title: 'Exact fact', type: 'slide' as const, keyPoints: ['source fact'], description: 'source', order: 0 };
      assert.deepEqual(await bridge.options.loadStageAuthoringResponse!(outline, 'content', 'model', 'raw-input'), { text: '{"fact":"original"}', complete: true });
      await bridge.options.onStageAuthoringValidated!({ outline, stage: 'content', modelFingerprint: 'model', inputFingerprint: 'raw-input', accepted: true });
    });
    assert.equal(await prisma.generationCheckpoint.count({ where: { jobId: resourceExecution.id, step: { startsWith: 'adaptive-resource:' } } }), 0);
    assert.ok(await prisma.generationCheckpoint.count({ where: { jobId: content.id, step: { startsWith: 'adaptive-resource:' } } }) >= 4);
    await cancelCourseResourceRepair(courseId);
    // The Web editor really takes the worker's same PG file lock in another process.
    const markerDir = await mkdtemp(path.join(process.env.CLASSROOM_DATA_DIR!, 'lock-proof-')), marker = path.join(markerDir, 'state');
    let child: ReturnType<typeof spawn> | undefined; let completion: Promise<void> | undefined;
    const beforeEdit = (await readClassroom(classroomId))!;
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`classroom-file:${classroomId}`}, 0))`;
      const env = { ...process.env }; delete env.DATABASE_URL; delete env.PROVIDER_CONFIG_DATABASE_URL;
      child = spawn(process.execPath, [process.argv[1]!, 'editor', classroomId, String(beforeEdit.revision), marker], { env, stdio: 'inherit' });
      completion = new Promise<void>((resolve, reject) => { child!.once('error', reject); child!.once('exit', code => code === 0 ? resolve() : reject(new Error(`Editor proof exited ${code}`))); });
      const deadline = Date.now() + 30_000;
      while (await readFile(marker, 'utf8').catch(() => '') !== 'ready') { assert.ok(Date.now() < deadline); await delay(100); }
      await delay(150); assert.equal(await readFile(marker, 'utf8'), 'ready', 'other process must wait on the shared lock');
    }, { timeout: 40_000 });
    await completion; assert.equal(await readFile(marker, 'utf8'), 'done');
    assert.equal((await readClassroom(classroomId))!.stage.name, 'actual other process edit'); await rm(markerDir, { recursive: true, force: true });
    assert.equal(await prisma.generationJob.count({ where: { targetId: courseId, jobType: 'COURSE_RESOURCE_PACKAGE' } }), 0);
    assert.equal((await speechSyncRepairJobs.findUnique({ where: { courseId } }))!.status, 'completed');
    assert.equal(forbiddenHttpCalls, 0);
    console.log(JSON.stringify({ database: 'disposable PostgreSQL', providerCalls: 0, productionQueueModules: true, duplicateCAS: true,
      durableUnknownMediaAuthorization: true, staleOwnerFenced: true, leaseReclaim: true, bothModesPersistent: true,
      teacherEditPreserved: true, durableCancellation: true, adaptiveStagesAndRawReused: true, sameLedgerAcrossMainAndRepairJobs: true, crossProcessClassroomLock: true,
      resourcePackageJobUntouched: true }, null, 2));
  } finally { await Promise.allSettled([closeEventBus(), closeRedisClient()]); await prisma.$disconnect(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
