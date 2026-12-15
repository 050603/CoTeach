/** Exercise the production worker entry in a disposable deployment. The loopback
 * provider counts accepted requests independently of the child being killed. */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
import type { PersistedCourseGenerationRequest } from '../src/lib/course-generation/job-runner';
import type { SceneOutline } from '../src/lib/openmaic/types/generation';
import type { Scene, Stage } from '../src/lib/openmaic/types/stage';

const boundaries = ['before-send', 'provider-accepted', 'raw-saved', 'design-handed-off', 'classroom-linked'] as const;
type Boundary = typeof boundaries[number];
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
const model = 'deepseek:deepseek-chat';
const seed = { name: '比较两组测量值', subject: '数学', grade: '初中', hours: 1,
  learningObjectives: ['比较两组测量值', '描述比较依据', '指出误差来源'] };
const outline = { id: 'observe', type: 'slide', stageKey: 'ai-learning', audience: 'student', generationPurpose: 'knowledge-teaching',
  title: seed.name, description: seed.name, keyPoints: ['比较依据'], order: 0, targetDurationSec: 720 } satisfies SceneOutline;

async function main() {
  const url = process.env.OPENPBL_RECOVERY_ACCEPTANCE_DATABASE_URL;
  const workerFile = process.env.OPENPBL_CRASH_WORKER_FILE;
  const classroomRoot = process.env.CLASSROOM_DATA_DIR;
  assert.ok(url && workerFile && classroomRoot);
  const parsed = new URL(url);
  assert.equal(parsed.hostname, '127.0.0.1'); assert.equal(parsed.pathname, '/test_course_recovery');
  assert.equal(new URL(process.env.REDIS_URL!).hostname, '127.0.0.1');
  assert.equal(process.env.DATABASE_URL, undefined); assert.equal(process.env.PROVIDER_CONFIG_DATABASE_URL, undefined);
  assert.equal(path.dirname(workerFile), process.cwd()); assert.equal(path.dirname(classroomRoot), process.cwd());
  process.env.DATABASE_URL = process.env.PROVIDER_CONFIG_DATABASE_URL = url;
  const { prisma } = await import('../src/lib/db/client');
  const { contentGenerationJobs, designGenerationJobs } = await import('../src/lib/course-generation/job-storage');
  const { getCourse } = await import('../src/lib/session/server-store');
  const { createPblTemplateCourse, encodePblTemplate } = await import('../src/lib/platform/pbl-template');
  const { buildNewSystemTimingPlan } = await import('../src/lib/classroom/new-system-course');
  const { saveGenerationCheckpoint, loadGenerationCheckpoint } = await import('../src/lib/course-generation/checkpoint-storage');
  const { fingerprintCourseFinalizationRequest } = await import('../src/lib/course-generation/job-runner');
  const { persistClassroom, readClassroom } = await import('../src/lib/openmaic/server/classroom-storage');
  const { confirmCourseTeacherReview, loadCourseReviewContext } = await import('../src/lib/course-quality-review/review-service');
  let active: ChildProcess | undefined;
  let observed = '';
  let output = '';
  let phase: Boundary = 'before-send';
  let holdSeed = false;
  let courseUnderTest = '';
  const calls: Array<{ seed: boolean; fingerprint: string }> = [];
  const { fingerprintGenerationValue } = await import('../src/lib/course-generation/page-checkpoints');
  const server = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const isSeed = JSON.stringify(request.messages).includes('课程定位分析助手');
      calls.push({ seed: isSeed, fingerprint: fingerprintGenerationValue(request) });
      if (!isSeed || holdSeed) return; // Accepted and deliberately waiting when the child exits.
      const content = JSON.stringify(seed);
      if (request.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'fake-receipt', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } }));
      }
    } catch (error) { res.writeHead(400); res.end(String(error)); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/v1`;
  const teacherId = randomUUID();
  const stop = async () => {
    if (!active) return;
    const child = active; active = undefined;
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      assert.equal(child.kill('SIGKILL'), true);
      assert.equal((await exited)[1], 'SIGKILL');
    }
    server.closeAllConnections();
  };
  const start = (boundary?: Boundary) => {
    assert.equal(active, undefined);
    observed = ''; output = '';
    const child = fork(workerFile, [], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, OPENPBL_CRASH_BOUNDARY: boundary ?? '', OPENPBL_PROCESS_ROLE: 'course-generation-worker',
        OPENPBL_COURSE_READ_WORKERS: '0', COURSE_GENERATION_BACKGROUND_ENABLED: 'true', COURSE_GENERATION_ACTIVE_COURSES: '1',
        OPENPBL_LLM_ENDPOINT: endpoint, OPENPBL_LLM_API_KEY: 'acceptance', OPENPBL_LLM_MODEL: 'deepseek-chat',
        DEEPSEEK_BASE_URL: endpoint, DEEPSEEK_API_KEY: 'acceptance', DEEPSEEK_MODELS: 'deepseek-chat', DEFAULT_MODEL: model } });
    child.on('message', (value: { name: string }) => { observed = value.name; });
    const collect = (bytes: Buffer) => { output = (output + bytes.toString()).slice(-6000); };
    child.stdout!.on('data', collect); child.stderr!.on('data', collect);
    child.on('error', collectError => { output += String(collectError); }); active = child;
    return child.pid!;
  };
  const waitFor = async (label: string, predicate: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 30_000;
    while (!await predicate()) {
      if (!active || active.exitCode !== null || active.signalCode !== null || Date.now() >= deadline) {
        const tasks = await prisma.generationJob.findMany({ where: { targetId: courseUnderTest },
          select: { jobType: true, step: true, status: true, error: true, attempt: true } });
        throw new Error(`${phase} waiting for ${label}; ${calls.length} fixture requests; jobs=${JSON.stringify(tasks)}; worker log:\n${output}`);
      }
      await delay(30);
    }
  };
  try {
    await prisma.user.create({ data: { id: teacherId, username: 'crash-teacher', usernameKey: 'crash-teacher',
      role: 'TEACHER', displayName: 'Isolated course recovery', passwordHash: 'unused' } });
    for (const boundary of boundaries) {
      phase = boundary; calls.length = 0; holdSeed = boundary === 'provider-accepted';
      const courseId = randomUUID(), classroomId = randomUUID();
      courseUnderTest = courseId;
      const course = createPblTemplateCourse(courseId, { name: '隔离课堂', hours: 1, grade: '初中',
        subject: '数学', learningObjectives: seed.learningObjectives, coverImageUrl: '/fixture-cover.png' });
      course.content.moduleTimingPlan = buildNewSystemTimingPlan(15);
      course.content.knowledgePoints = [{ id: 'all-knowledge', name: seed.name, description: '比较可见测量值', level: 'core' }];
      course.content._openmaicSceneOutlines = [outline];
      await prisma.classroomTemplate.create({ data: { id: courseId, ownerId: teacherId, title: course.name,
        versions: { create: { version: 1, snapshot: json(encodePblTemplate(course)) } } } });
      const isMedia = boundary === 'classroom-linked';
      const storage = isMedia ? contentGenerationJobs : designGenerationJobs;
      const request = { courseId, teacherBrief: '比较两组测量值并说明依据', authoringRequestId: randomUUID(),
        generationModelString: model, systemMode: 'new' as const, ...(boundary === 'design-handed-off' ? {
          resumeFromOutlineReview: true, resumeReviewKind: 'outline', options: { enableImageGeneration: false, enableTTS: false, enableVideoGeneration: false },
        } : {}), ...(isMedia ? { requirement: seed.name, sceneOutlines: [outline], enableTTS: true,
          enableImageGeneration: false, enableVideoGeneration: false } : {}) };
      const job = await storage.create({ data: { courseId, requestedBy: teacherId, request: json(request) } });
      const healthy = { pageKey: 'saved-page', scene: { id: 'saved-page', text: '已保存的授课页和讲稿' } };
      await saveGenerationCheckpoint(job.id, 'page:saved-page', healthy);
      const mediaDir = path.join(classroomRoot, classroomId, 'media');
      await mkdir(mediaDir, { recursive: true });
      const asset = path.join(mediaDir, 'retained.svg');
      const assetUrl = `/api/openmaic/classroom-media/${classroomId}/media/retained.svg`;
      const assetBytes = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="5"/></svg>';
      await writeFile(asset, assetBytes);
      const saveFinalizedScenes = async (targetJobId: string, request: PersistedCourseGenerationRequest) => {
        const outlines = request.sceneOutlines!;
        const stage = { id: classroomId, name: seed.name } as Stage;
        const scenes = outlines.map((page, index) => ({ id: page.id, outlineId: page.id, stageId: classroomId,
          type: page.type, order: index, title: page.title, stageKey: 'ai-learning', audience: 'student', generationPurpose: 'knowledge-teaching',
          content: page.type === 'quiz' ? { type: 'quiz', questions: [] } : { type: 'slide', canvas: { id: 'canvas', elements: [
            { id: 'text', type: 'text', content: '<p>比较两组相同单位的测量值。</p>' },
            { id: 'retained-image', type: 'image', src: assetUrl, left: 100, top: 80, width: 100, height: 100 }] } },
          actions: [{ id: 'speech', type: 'speech', text: '比较两组相同单位的测量值。' }] } as Scene));
        const generated = { id: classroomId, stage, scenes, teacherReviewItems: [], teacherReviewSummary: '',
          assetContext: { outlines, enableTTS: request.enableTTS, enableImageGeneration: false, enableVideoGeneration: false,
            ttsTimingSelection: { providerId: 'fixture' } } };
        await persistClassroom({ id: classroomId, stage, scenes,
          assetGeneration: { status: 'running', requested: 1, completed: 0, failures: [], updatedAt: new Date().toISOString() } });
        await saveGenerationCheckpoint(targetJobId, 'course-finalization', { schemaVersion: 1,
          inputFingerprint: fingerprintCourseFinalizationRequest({ ...request, textbookImages: [] }), generated });
      };
      if (isMedia) await saveFinalizedScenes(job.id, request as PersistedCourseGenerationRequest);
      const initialPid = start(boundary);
      const seedCalls = () => calls.filter(c => c.seed).length;
      await waitFor('first boundary', () => boundary === 'provider-accepted' ? seedCalls() > 0 : observed === boundary);
      const initial = await storage.findUnique({ where: { id: job.id } }); assert.ok(initial?.executionId);
      const handoff = boundary === 'design-handed-off' ? await contentGenerationJobs.findUnique({ where: { courseId } }) : null;
      await stop();
      if (boundary === 'before-send') assert.equal(seedCalls(), 0);
      if (boundary === 'provider-accepted' || boundary === 'raw-saved') assert.equal(seedCalls(), 1);
      if (boundary === 'provider-accepted') assert.equal(await loadGenerationCheckpoint(job.id, 'design-authoring:courseSeed'), null);
      if (boundary === 'raw-saved') assert.equal((await loadGenerationCheckpoint(job.id, 'design-authoring:courseSeed') as { rawResponse: string }).rawResponse, JSON.stringify(seed));
      let consumerPid: number | undefined;
      if (boundary === 'design-handed-off') {
        assert.ok(handoff?.request);
        // The design owner is dead. A second worker can legitimately consume
        // its committed handoff before that design lease expires.
        await saveFinalizedScenes(handoff.id, handoff.request as unknown as PersistedCourseGenerationRequest);
        consumerPid = start('classroom-linked');
        await waitFor('downstream classroom linked before design reclaim', () => observed === 'classroom-linked');
        await stop();
        assert.equal((await getCourse(courseId))?.aiLearningClassroomId, classroomId);
      }
      if (isMedia) {
        const { signature } = await loadCourseReviewContext(courseId);
        await assert.rejects(confirmCourseTeacherReview(courseId, teacherId, signature, [], true, true), { code: 'ASSETS_RUNNING' });
      }
      // The real scheduler enforces a long lease. Move only the killed test
      // execution's deadline forward to exercise its natural reclaim condition.
      await storage.update({ where: { id: job.id, status: 'running', executionId: initial.executionId },
        data: { leaseExpiresAt: new Date(0) } });
      const restartedPid = start();
      assert.notEqual(initialPid, restartedPid);
      if (boundary === 'before-send' || boundary === 'raw-saved') {
        await waitFor('committed course seed', async () => (await getCourse(courseId))?.name === seed.name);
        assert.equal(seedCalls(), 1);
      } else if (boundary === 'provider-accepted') {
        await waitFor('unknown request classified', async () => (await storage.findUnique({ where: { id: job.id } }))?.status === 'failed');
        const failure = await loadGenerationCheckpoint(job.id, 'failure:current') as { code: string };
        assert.equal(failure.code, 'LLM_RETRY_BUDGET_EXHAUSTED');
        assert.equal(seedCalls(), 1);
      } else if (boundary === 'design-handed-off') {
        await waitFor('design completion', async () => (await storage.findUnique({ where: { id: job.id } }))?.status === 'completed');
        const next = await contentGenerationJobs.findUnique({ where: { courseId } });
        assert.equal(next?.id, handoff!.id);
        assert.equal((next!.request as { designHandoffId: string }).designHandoffId, (handoff!.request as { designHandoffId: string }).designHandoffId);
        assert.equal(await prisma.generationJob.count({ where: { targetId: courseId, jobType: 'COURSE_CONTENT' } }), 1);
        const afterDesignReclaim = await getCourse(courseId);
        assert.equal(afterDesignReclaim?.aiLearningClassroomId, classroomId, 'Design reclaim detached the already adopted classroom');
        assert.ok(afterDesignReclaim.content.classroomGenerationRun?.generatedOutlineIds.includes(outline.id));
        assert.equal(calls.length, 0);
      } else {
        await waitFor('missing required audio reported', async () => (await storage.findUnique({ where: { id: job.id } }))?.status === 'failed');
        assert.equal((await getCourse(courseId))?.aiLearningClassroomId, classroomId);
        const classroom = await readClassroom(classroomId);
        assert.equal(classroom?.assetGeneration?.status, 'partial-failure');
        assert.ok(classroom?.assetGeneration?.failures.some(failure => failure.type === 'tts' && /TTS|语音|音频/u.test(failure.error)));
        const scene = classroom.scenes[0];
        assert.equal(scene?.actions?.[0]?.id, 'speech');
        assert.ok(scene?.content.type === 'slide' && scene.content.canvas.elements.some(element =>
          element.type === 'image' && element.id === 'retained-image' && element.src === assetUrl));
        const { signature } = await loadCourseReviewContext(courseId);
        await assert.rejects(confirmCourseTeacherReview(courseId, teacherId, signature, [], true, true),
          (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error
            && ['COURSE_NOT_READY', 'RESOURCES_NOT_READY'].includes(String(error.code))));
        assert.equal(calls.length, 0);
      }
      await assert.rejects(saveGenerationCheckpoint(job.id, 'stale-owner-write', {}, { executionId: initial.executionId }), /GENERATION_JOB_EXECUTION_LOST/);
      assert.deepEqual(await loadGenerationCheckpoint(job.id, 'page:saved-page'), healthy);
      assert.equal(await readFile(asset, 'utf8'), assetBytes);
      await stop();
      await prisma.generationJob.deleteMany({ where: { targetId: courseId } });
      console.log(JSON.stringify({ boundary, hardKill: true, initialPid, consumerPid, restartedPid, originalSeedRequests: seedCalls(),
        providerRequests: calls.map(call => ({ kind: call.seed ? 'course-seed' : 'downstream', fingerprint: call.fingerprint })),
        healthyArtifactsRetained: true }));
    }
  } finally { await stop(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await prisma.$disconnect(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
