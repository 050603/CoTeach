/** Real teacher API regression against disposable PostgreSQL and an isolated
 * current-source Next server. No caller .env, database or provider is reused.
 * pnpm exec tsx scripts/verify-teacher-generation-database.ts [--keep] [--browser]
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient, type Prisma } from '@prisma/client';
import { hash } from '@node-rs/argon2';
import { createPblTemplateCourse, encodePblTemplate } from '../src/lib/platform/pbl-template';
import { preparationIdentity } from '../src/lib/course-design/preparation-source';
import type { PreparationPlan } from '../src/lib/collaborative-preparation/types';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Public HTTP JSON is checked through behavioral assertions below.
type ApiResponse = Record<string, any>;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function command(bin: string, args: string[], options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
} = {}) {
    const result = spawnSync(bin, args, { cwd: root, encoding: 'utf8', timeout: 120000, ...options });
    if (result.error)
        throw result.error;
    if (result.status !== 0)
        throw new Error(`${bin} failed: ${result.stdout}\n${result.stderr}`);
    return result.stdout.trim();
}
function preparationPlan(): PreparationPlan {
    return { courseName: '一元一次方程', subject: '数学', grade: '七年级', totalMinutes: 45, learnerContext: '已理解等号', learningObjectives: ['解释等式性质并解2x+3=7'], knowledgePoints: [{ id: 'equation', name: '等式基本性质', depth: '保持等式两边相等', teachingApproach: '逐步演示相同运算' }], teachingApproach: '逐步推导', teacherRequirements: ['保留运算依据'], stagePlan: { schemaVersion: 2, source: 'collaborative-preparation', drivingQuestion: '怎样保持等式成立？', projectTask: '解释方程求解', totalMinutes: 45, lessonCount: 1, minutesPerLesson: 45, stages: (['launch', 'ai-learning', 'make', 'showcase', 'reflection'] as const).map((key, index) => ({ key, title: ['项目启动', '知识讲授', '项目实践', '成果展示', '反思评价'][index], durationMin: [5, 15, 15, 5, 5][index], requirements: '解释每步变形依据', outputs: '有依据的求解步骤', teacherActions: '核对依据', aiActions: '帮助比较步骤' })), evaluationCriteria: '每步保持等式相等', reflectionQuestions: ['为什么两边进行相同运算？'], finalDeliverables: [{ id: 'solution', name: '求解步骤', format: '文字', requirements: '包含依据', required: true }] } };
}
function savedAuthoringFixture() {
    return { historical: { outline: { id: 'equation-page', type: 'slide', title: '用等式性质解2x+3=7', description: '逐步演示等式变形依据', keyPoints: ['等式性质'], estimatedDuration: 60, order: 0, audience: 'student', stageKey: 'ai-learning' }, content: { elements: [{ id: 'equation', type: 'text', left: 80, top: 100, width: 840, height: 160, rotate: 0, content: '<p style="font-size:36px">2x+3=7 → 2x=4 → x=2</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#1f2933' }] }, teachingSourceContext: '等式两边同时加、减同一个数，或同时乘、除同一个非零数，等式仍成立。' }, compiled: { actions: [{ id: 'speech-1', type: 'speech', text: '等式两边同时减去3，得到2x=4；再同时除以2，得到x=2。' }], teachingAnimations: [] } };
}
async function reservePort() {
    const listener = net.createServer();
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
    return port;
}
async function verify(environment: {
    env: NodeJS.ProcessEnv;
    base: string;
    app: string;
    teacherId: string;
    outsiderId: string;
    password: string;
    origin: string;
    output: string;
}) {
    const { origin, output } = environment;
    const manifest = { ...environment } as typeof environment & {
        courseId?: string;
        cookie?: string;
        outsider?: string;
        classroomId?: string;
        offeringId?: string;
        instanceId?: string;
        activityId?: string;
        finished?: boolean;
    };
    const db = new PrismaClient({ datasourceUrl: environment.env.DATABASE_URL });
    let cookie = '', outsider = '';
    // Dynamic JSON is the public API contract under test; each behavioral field
    // is asserted below before it is used in a dependent operation.
    const results: Array<Record<string, unknown>> = [];
    try {
        const report = { mode: 'real-http-disposable-postgres-source-dev', apiInterception: false, paidProvidersConfigured: false, sourceFixtures: 'Minimal synthetic saved authoring and preparation checkpoints; generation provider never called', results, limitations: ['No new full-course model generation', 'No claim of semantic teaching-quality acceptance', 'Worker held external to avoid paid requests'] };
        function save() { fs.writeFileSync(path.join(output, 'backend-report.json'), JSON.stringify(report, null, 2)); }
        async function api(url: string, method = 'GET', body?: unknown, expected = 200, auth = cookie) { const headers: Record<string, string> = { Origin: origin, ...(auth ? { Cookie: auth } : {}) }; if (body !== undefined && !(body instanceof FormData))
            headers['Content-Type'] = 'application/json'; const response = await fetch(origin + url, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(180000) }); const text = await response.text(); let value: ApiResponse; try {
            value = JSON.parse(text);
        }
        catch {
            value = { text: text.slice(0, 300) };
        } assert.equal(response.status, expected, `${method} ${url}: ${JSON.stringify(value).slice(0, 1500)}`); results.push({ method, url, status: response.status }); save(); return { value, response }; }
        async function state(id: string) { return (await api(`/api/courses/${id}/state`)).value.course; }
        async function action(id: string, type: string, payload: unknown, expected = 200, requestId = randomUUID()) { const before = await state(id); return api(`/api/courses/${id}/actions`, 'POST', { requestId, expectedVersion: before.version, action: { type, payload } }, expected); }
        async function verifyCandidateGuards(courseId: string, classroomId: string, studentCookie: string) {
            const base = JSON.parse(fs.readFileSync(path.join(manifest.base, 'classrooms', `${classroomId}.json`), 'utf8'));
            const candidateClassroomId = `candidate-${randomUUID()}`;
            const candidate = { ...base, id: candidateClassroomId, stage: { ...base.stage, id: candidateClassroomId },
                scenes: base.scenes.map((scene: { stageId: string }) => ({ ...scene, stageId: candidateClassroomId })) };
            fs.writeFileSync(path.join(manifest.base, 'classrooms', `${candidateClassroomId}.json`), JSON.stringify(candidate));
            const latest = await db.classroomTemplateVersion.findFirstOrThrow({ where: { templateId: courseId }, orderBy: { version: 'desc' } });
            const snapshot = JSON.parse(JSON.stringify(latest.snapshot));
            snapshot.design.content.designWorkspaceRevision = { schemaVersion: 1, revision: 0, updatedAt: new Date().toISOString(),
                sections: {}, pendingUpdates: [], candidateUpdates: [{ id: 'candidate-1', target: 'classroom', classroomId: candidateClassroomId,
                    baseClassroomId: classroomId, baseClassroomRevision: (base.revision ?? 0) + 10, baseRevision: 0,
                    affectedSectionIds: [], affectedOutlineIds: base.scenes.map((scene: { outlineId?: string; id: string }) => scene.outlineId ?? scene.id), generatedAt: new Date().toISOString() }] };
            // A new fixture draft leaves the already-published classroom immutable.
            await db.classroomTemplateVersion.create({ data: { templateId: courseId, version: latest.version + 1, status: 'DRAFT', snapshot } });
            await db.classroomTemplate.update({ where: { id: courseId }, data: { updatedAt: new Date() } });
            await api(`/api/openmaic/classroom?id=${candidateClassroomId}`);
            await api(`/api/openmaic/classroom?id=${candidateClassroomId}`, 'GET', undefined, 403, outsider);
            await api(`/api/openmaic/classroom?id=${candidateClassroomId}`, 'GET', undefined, 403, studentCookie);
            const current = await state(courseId);
            const rejected = await api(`/api/courses/${courseId}/design-workspace`, 'PATCH', { action: 'adopt-classroom-candidate', candidateId: 'candidate-1', expectedVersion: current.version }, 409);
            assert.equal(rejected.value.error, 'CANDIDATE_STALE');
            assert.equal((await api(`/api/courses/${courseId}/classroom-resource`)).value.classroom.id, classroomId);
        }
        async function main() {
            await api('/api/auth/me', 'GET', undefined, 401, '');
            await api('/api/platform/auth/teacher-login', 'POST', { username: 'teacher-launch-check', password: 'wrong-password' }, 401, '');
            let login = await api('/api/platform/auth/teacher-login', 'POST', { username: 'teacher-launch-check', password: manifest.password }, 200, '');
            cookie = login.response.headers.get('set-cookie')!.split(';')[0];
            assert.equal((await api('/api/auth/me')).value.user.sub, manifest.teacherId);
            login = await api('/api/platform/auth/teacher-login', 'POST', { username: 'teacher-outsider-check', password: manifest.password }, 200, '');
            outsider = login.response.headers.get('set-cookie')!.split(';')[0];
            const removable = (await api('/api/platform/templates/pbl', 'POST', { name: '生成中归档验收', subject: '数学', grade: '七年级', hours: 0.75 }, 201)).value.templateId;
            const savedPage = { name: '已持久化页面' };
            const running = await db.generationJob.create({ data: { targetType: 'CLASSROOM_TEMPLATE', targetId: removable,
                jobType: 'COURSE_CONTENT', status: 'RUNNING', trace: { state: { executionId: 'http-fixture', version: 5 } },
                checkpoints: { create: { step: 'page:one', state: savedPage } } } });
            await api(`/api/platform/templates/${removable}/versions`, 'DELETE', undefined, 404, outsider);
            assert.equal((await db.generationJob.findUniqueOrThrow({ where: { id: running.id } })).status, 'RUNNING');
            await api(`/api/platform/templates/${removable}/versions`, 'DELETE');
            assert.equal((await db.generationJob.findUniqueOrThrow({ where: { id: running.id } })).status, 'CANCELLED');
            await api(`/api/platform/templates/${removable}`, 'PATCH', { action: 'restore' });
            assert.equal((await db.generationJob.findUniqueOrThrow({ where: { id: running.id } })).status, 'CANCELLED');
            assert.deepEqual((await db.generationCheckpoint.findFirstOrThrow({ where: { jobId: running.id, step: 'page:one' } })).state, savedPage);
            await api('/api/platform/templates/batch', 'POST', { templateIds: [removable], action: 'archive' });
            await api(`/api/platform/templates/${removable}`, 'DELETE');
            assert.equal((await db.classroomTemplate.findUniqueOrThrow({ where: { id: removable } })).status, 'DELETED');

            const created = (await api('/api/platform/templates/pbl', 'POST', { name: '隔离教师验收：一元一次方程', subject: '数学', grade: '七年级', hours: 0.75 }, 201)).value;
            const courseId = created.templateId;
            manifest.courseId = courseId;
            manifest.cookie = cookie;
            manifest.outsider = outsider;

            await api(`/api/courses/${courseId}/design-generation`, 'GET', undefined, 403, outsider);
            const form = new FormData();
            form.set('file', new File(['等式两边同时加或减同一个数，等式仍然成立。解方程2x+3=7时，先两边同时减去3，再两边同时除以2。'], '方程原始资料.txt', { type: 'text/plain' }));
            form.set('purpose', 'generation-reference');
            form.set('courseId', courseId);
            const uploaded = (await api('/api/uploads', 'POST', form, 201)).value;
            const uploadId = uploaded.upload?.id ?? uploaded.file?.id ?? uploaded.id;
            assert.ok(uploadId, JSON.stringify(uploaded));
            await api(`/api/uploads/${uploadId}`);
            const plan = preparationPlan();
            plan.courseName = '一元一次方程';
            plan.subject = '数学';
            plan.grade = '七年级';
            plan.learningObjectives = ['解释等式变形的依据并求解2x+3=7'];
            plan.knowledgePoints = [{ id: 'equation', name: '等式基本性质', depth: '依据等式两边进行相同运算保持相等', teachingApproach: '逐步展示方程求解' }];
            plan.learnerContext = '已理解等号';
            plan.teacherRequirements = ['保留每步运算依据'];
            await db.coursePreparationSession.create({ data: { templateId: courseId, ownerId: manifest.teacherId, revision: 1, status: 'READY', state: { currentQuestion: null, plan, fieldOrigins: { courseName: 'teacher-stated' }, readyToConfirm: true, suggestions: [], referenceIds: [uploadId], referenceMaterials: [], textbookSelections: [] }, turns: { create: { requestId: 'historical-seed-turn', revision: 1, action: 'discuss', status: 'COMPLETED', userMessage: '验证已保存方案确认', request: { revision: 0, requestId: 'historical-seed-turn', message: '验证已保存方案确认' }, result: { response: { message: '已保存方案供教师确认', question: null, plan, readyToConfirm: true, fieldOrigins: {}, suggestions: [] } } } } } });
            assert.equal((await api(`/api/courses/${courseId}/collaborative-preparation`)).value.session.status, 'ready');
            await api(`/api/courses/${courseId}/collaborative-preparation`, 'PATCH', { action: 'confirm', revision: 0, requestId: 'stale-confirm' }, 409);
            const confirmed = (await api(`/api/courses/${courseId}/collaborative-preparation`, 'PATCH', { action: 'confirm', revision: 1, requestId: 'real-confirm' })).value.session.confirmed;
            assert.equal(confirmed.confirmedBy, manifest.teacherId);
            await api(`/api/courses/${courseId}/collaborative-preparation`, 'PATCH', { action: 'confirm', revision: 1, requestId: 'real-confirm' });
            const designJob = await db.generationJob.create({ data: { targetType: 'CLASSROOM_TEMPLATE', targetId: courseId, jobType: 'COURSE_DESIGN',
                status: 'FAILED', step: 'knowledgePoints', error: 'JSON compilation failed', request: { teacherBrief: '原资料等式性质', confirmedPreparation: confirmed },
                trace: { schemaVersion: 1, entries: [], state: { requestedBy: manifest.teacherId, version: 4, stepIndex: 3 } },
                checkpoints: { create: [{ step: 'course-design:knowledge-structure', state: { status: 'response-complete', complete: true, rawResponse: '{"knowledgePoints":[{"id":"equation","name":"等式性质"}]}' } }] } } });
            const designBefore = (await api(`/api/courses/${courseId}/design-generation`)).value.job;
            assert.equal(designBefore.recovery.strategy, 'recompile');
            const designCommand = { action: 'recover', requestId: 'real-recovery-design-001', expectedVersion: designBefore.version };
            const designQueued = (await api(`/api/courses/${courseId}/design-generation`, 'PATCH', designCommand, 202)).value.job;
            assert.equal(designQueued.status, 'queued');
            assert.equal((await api(`/api/courses/${courseId}/design-generation`, 'PATCH', designCommand, 202)).value.job.version, designQueued.version);
            assert.equal(await db.generationCheckpoint.count({ where: { jobId: designJob.id, step: 'course-design:knowledge-structure' } }), 1);
            await db.generationJob.update({ where: { id: designJob.id }, data: { status: 'COMPLETED', error: null } });
            const { historical, compiled } = savedAuthoringFixture();
            const classroomId = 'isolated-teacher-' + randomUUID();
            const now = Date.now();
            const scene = { id: historical.outline.id, outlineId: historical.outline.id, stageId: classroomId, order: 0, title: historical.outline.title, type: 'slide', ttsPolicy: 'none', audience: 'student', stageKey: 'ai-learning', actions: compiled.actions, teachingAnimations: compiled.teachingAnimations, content: { type: 'slide', schemaVersion: 1, canvas: { id: 'fixture-canvas', viewportSize: 1000, viewportRatio: 0.5625, theme: { backgroundColor: '#ffffff', themeColors: ['#344A6A'], fontColor: '#1f2933', fontName: 'Noto Sans SC' }, ...historical.content } }, createdAt: now, updatedAt: now };
            const classroom = { id: classroomId, revision: 0, stage: { id: classroomId, name: '已保存历史生成资源', createdAt: now, updatedAt: now }, scenes: [scene], createdAt: new Date().toISOString() };
            fs.mkdirSync(path.join(manifest.base, 'classrooms', classroomId), { recursive: true });
            fs.writeFileSync(path.join(manifest.base, 'classrooms', classroomId + '.json'), JSON.stringify(classroom));
            // Seed the same durable snapshot shape as generation. All operations below use genuine HTTP routes.
            const original = created.course;
            const course = createPblTemplateCourse(courseId, { ...original, learningObjectives: plan.learningObjectives, aiLearningClassroomId: classroomId, content: { ...original.content, preparationSource: 'collaborative-preparation', confirmedPreparation: confirmed, qualityReviewRequired: true, stagePlan: { ...plan.stagePlan, stageMode: 'default' }, _openmaicClassroomId: classroomId, _openmaicScenesCount: 1, _openmaicSceneOutlines: [historical.outline] } });
            await db.classroomTemplateVersion.updateMany({ where: { templateId: courseId, status: 'DRAFT' }, data: { snapshot: JSON.parse(JSON.stringify(encodePblTemplate(course))) } });
            await db.classroomTemplate.update({ where: { id: courseId }, data: { status: 'ACTIVE', updatedAt: new Date() } });
            manifest.classroomId = classroomId;
            const contentRequest = { courseId, requirement: historical.teachingSourceContext, courseTitle: course.name, enableImageGeneration: false, enableVideoGeneration: false, enableTTS: false, teachingAnimationPolicy: 'teaching-animation-v5', sceneOutlines: [historical.outline], preparationIdentity: preparationIdentity(confirmed) };
            const job = await db.generationJob.create({ data: { targetType: 'CLASSROOM_TEMPLATE', targetId: courseId, jobType: 'COURSE_CONTENT', status: 'FAILED', step: 'generating_scenes', error: 'invalid content: saved action response compilation failed', request: contentRequest, trace: { schemaVersion: 1, entries: [], state: { requestedBy: manifest.teacherId, version: 8, scenesGenerated: 1, totalScenes: 2, stageProgress: [], activePages: [], message: 'fixture failure', tokenUsage: 0, tokenUsageCalls: 0 } }, checkpoints: { create: [{ step: 'page:' + scene.id, state: { pageKey: scene.id, scene } }, { step: 'stage-attempt:failed-page:actions', state: { pageKey: 'failed-page', stage: 'actions', attemptsStarted: 1, inputFingerprint: 'fixture-input' } }, { step: 'authoring-response:failed-page:actions', state: { pageKey: 'failed-page', stage: 'actions', inputFingerprint: 'fixture-input', complete: true, text: JSON.stringify({ actions: compiled.actions, teachingAnimations: compiled.teachingAnimations }) } }] } } });
            let jobView = (await api(`/api/courses/${courseId}/generation`)).value.job;
            assert.equal(jobView.recovery.strategy, 'recompile');
            assert.equal(jobView.recovery.requestState, 'complete');
            await api(`/api/courses/${courseId}/generation`, 'PATCH', { action: 'recover', requestId: 'real-recovery-stale', expectedVersion: 7 }, 409);
            const request = { action: 'recover', requestId: 'real-recovery-content-001', expectedVersion: 8 };
            let recovered = (await api(`/api/courses/${courseId}/generation`, 'PATCH', request, 202)).value.job;
            assert.equal(recovered.status, 'queued');
            const version = recovered.version;
            recovered = (await api(`/api/courses/${courseId}/generation`, 'PATCH', request, 202)).value.job;
            assert.equal(recovered.version, version);
            assert.equal(await db.generationCheckpoint.count({ where: { jobId: job.id, step: 'page:' + scene.id } }), 1);
            assert.equal(await db.generationCheckpoint.count({ where: { jobId: job.id, step: 'authoring-response:failed-page:actions' } }), 1);
            // Worker remains external; mark only this fixture task failed again, then verify distinct bounded methods persist across API calls.
            async function failAgain() { const row = await db.generationJob.findUniqueOrThrow({ where: { id: job.id } }); const trace = row.trace as {schemaVersion:number;entries:Prisma.InputJsonValue[];state:{version:number}}; await db.generationJob.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'invalid content remains', trace: { ...trace, state: { ...trace.state, version: trace.state.version + 1 } } } }); }
            await failAgain();
            jobView = (await api(`/api/courses/${courseId}/generation`)).value.job;
            assert.equal(jobView.recovery.strategy, 'targeted-repair');
            await api(`/api/courses/${courseId}/generation`, 'PATCH', { action: 'recover', requestId: 'real-recovery-content-002', expectedVersion: jobView.version }, 202);
            await failAgain();
            jobView = (await api(`/api/courses/${courseId}/generation`)).value.job;
            assert.equal(jobView.recovery.strategy, 'alternate-generation');
            await api(`/api/courses/${courseId}/generation`, 'PATCH', { action: 'recover', requestId: 'real-recovery-content-003', expectedVersion: jobView.version }, 202);
            await failAgain();
            jobView = (await api(`/api/courses/${courseId}/generation`)).value.job;
            assert.equal(jobView.recovery.available, false);
            assert.equal(jobView.recovery.remainingContentCalls, 0);
            await api(`/api/courses/${courseId}/generation`, 'PATCH', { action: 'recover', requestId: 'real-recovery-content-004', expectedVersion: jobView.version }, 409);
            await db.generationJob.update({ where: { id: job.id }, data: { status: 'COMPLETED', error: null, result: { id: classroomId }, qualityReport: { ok: false, diagnostics: ['fixture needs review preserved'] } } });
            const preview = (await api(`/api/courses/${courseId}/classroom-resource`)).value.classroom;
            assert.equal(preview.scenes.length, 1);
            preview.scenes[0].title += '（教师已校订）';
            const editBody = { classroomId, revision: preview.revision ?? 0, stage: preview.stage, scenes: preview.scenes };
            await api(`/api/courses/${courseId}/classroom-resource`, 'PATCH', editBody);
            await api(`/api/courses/${courseId}/classroom-resource`, 'PATCH', editBody, 409);
            assert.match((await api(`/api/courses/${courseId}/classroom-resource`)).value.classroom.scenes[0].title, /教师已校订/);
            const review = (await api(`/api/courses/${courseId}/quality-review`)).value;
            assert.deepEqual(review.blockingIssues, []);
            await api(`/api/courses/${courseId}/quality-review`, 'POST', { action: 'confirm', signature: review.signature, acceptedIssueIds: review.qualityDiagnostics.map((x: { id: string }) => x.id), acknowledgeFailedCheck: true, publish: true });
            const courseNow = await state(courseId);
            assert.ok(courseNow.content.teacherReview.seal);
            const snap = (await db.classroomTemplateVersion.findFirstOrThrow({ where: { templateId: courseId }, orderBy: { version: 'desc' } })).snapshot;
            const published = (await api(`/api/platform/templates/${courseId}/versions`, 'POST', { snapshot: snap }, 201)).value.version;
            assert.equal(published.status, 'PUBLISHED');
            const offering = (await api('/api/platform/offerings', 'POST', { name: '教师正式流程隔离验收班' }, 201)).value.offering;
            await api(`/api/platform/offerings/${offering.id}`, 'PATCH', { status: 'open', version: offering.version });
            const chapter = (await api(`/api/platform/offerings/${offering.id}/chapters`, 'POST', { title: '方程求解' }, 201)).value.chapter;
            await api(`/api/platform/chapters/${chapter.id}`, 'PATCH', { isOpen: true, version: chapter.version });
            const activity = (await api(`/api/platform/offerings/${offering.id}/chapters/${chapter.id}/activities`, 'POST', { type: 'Classroom', title: '方程求解课堂', templateVersionId: published.id }, 201)).value.activity;
            await api(`/api/platform/activities/${activity.id}`, 'PATCH', { isOpen: true, version: activity.version });
            const instance = await db.classroomInstance.findFirstOrThrow({ where: { activityId: activity.id } });
            await api(`/api/platform/classroom-instances/${instance.id}/start`, 'POST', {});
            const invitation = (await api(`/api/platform/offerings/${offering.id}/invitation`, 'POST', {})).value.invitation;
            const registered = await api('/api/platform/auth/register', 'POST', { invitationCode: invitation.code, username: 'student-' + randomUUID().slice(0, 8), displayName: '隔离验收学生', password: manifest.password, confirmPassword: manifest.password }, 201, '');
            const studentCookie = registered.response.headers.get('set-cookie')!.split(';')[0];
            const enrollmentId = registered.value.enrollment.id;
            const entered = (await api(`/api/platform/classroom-instances/${instance.id}/enter`, 'POST', {}, 200, studentCookie)).value;
            const participationId = entered.participation.id;
            for (let index = 1; index < 5; index++) {
                await action(instance.id, 'SET_STAGE', { id: instance.id, index });
                assert.equal((await state(instance.id)).currentStageIndex, index);
            }
            const evaluation = (await api(`/api/platform/classroom-instances/${instance.id}/evaluation`)).value;
            assert.ok(evaluation);
            const answers = { dimensionScores: Object.fromEntries(evaluation.config.rubric.map((d: { id: string }) => [d.id, 85])), comment: '隔离验收：能解释变形依据', evidence: '已提交实验作品', strengths: '', improvements: '', learning: '', plan: '', finalScore: 85, overrideReason: '' };
            const evaluationCommand = { action: 'submit', source: 'teacher', participationId, version: 0, answers, idempotencyKey: randomUUID() };
            const graded = (await api(`/api/platform/classroom-instances/${instance.id}/evaluation`, 'POST', evaluationCommand)).value;
            assert.equal(graded.completion.teacherSubmitted, 1);
            await api(`/api/platform/classroom-instances/${instance.id}/evaluation`, 'POST', evaluationCommand);
            const publishedEval = (await api(`/api/platform/classroom-instances/${instance.id}/evaluation`, 'POST', { action: 'publish', participationIds: [participationId], includeTeacher: true, includeProcess: false, idempotencyKey: randomUUID() })).value;
            assert.equal(publishedEval.completion.published, 1);
            const csv = (await api(`/api/platform/offerings/${offering.id}/students/export`, 'POST', { format: 'csv', enrollmentIds: [enrollmentId], sections: ['summary_csv'] })).value;
            assert.match(csv.text, /隔离验收学生/);
            for (const type of ['events', 'outcomes', 'submissions', 'domain'])
                await api(`/api/platform/offerings/${offering.id}/research-export?type=${type}`);
            await verifyCandidateGuards(courseId, classroomId, studentCookie);
            await api(`/api/platform/classroom-instances/${instance.id}/finish`, 'POST', {});
            assert.equal((await db.classroomInstance.findUniqueOrThrow({ where: { id: instance.id } })).status, 'FINISHED');
            manifest.offeringId = offering.id;
            manifest.instanceId = instance.id;
            manifest.activityId = activity.id;
            manifest.finished = true;

            report.results.push({ assertions: 'real auth, ownership, upload/source confirmation, durable method-changing recovery and two-method bound, unchanged draft/response preservation, edit CAS, sealed review, publication, offering/classroom start/student registration and entry/stages/teacher evaluation submit and publication/CSV and research exports/finish', passed: true });
            save();
            console.log(`PASS real teacher backend chain (${results.length} HTTP checks)`);
        }
        await main();
        return manifest;
    }
    finally {
        await db.$disconnect();
    }
}
async function disposableRun() {
    const container = `openpbl-teacher-generation-check-${randomUUID()}`;
    const base = fs.mkdtempSync(path.join(tmpdir(), 'openpbl-teacher-generation-'));
    const app = path.join(base, 'app');
    const output = path.join(root, '.openpbl-runtime/teacher-generation-database', container);
    fs.mkdirSync(output, { recursive: true });
    let started = false, passed = false, server: ChildProcess | undefined;
    try {
        command('docker', ['run', '--detach', '--rm', '--name', container, '--label', 'openpbl.verification=teacher-generation', '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'pgvector/pgvector:0.8.6-pg16']);
        started = true;
        let ready = false;
        for (let i = 0; i < 60; i++) {
            if (spawnSync('docker', ['exec', container, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore', timeout: 5000 }).status === 0) {
                ready = true;
                break;
            }
            await delay(500);
        }
        assert.ok(ready, 'Disposable database did not become ready');
        const binding = command('docker', ['port', container, '5432/tcp']);
        assert.match(binding, /^127\.0\.0\.1:\d+$/);
        const databaseUrl = `postgresql://postgres@${binding}/postgres?schema=public&connection_limit=12&pool_timeout=20`;
        const port = await reservePort(), origin = `http://127.0.0.1:${port}`;
        // Start from a small OS environment: never import provider keys or production
        // database/read-worker URLs from the caller, checkout .env or service files.
        const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, NODE_ENV: 'development', DATABASE_URL: databaseUrl, PROVIDER_CONFIG_DATABASE_URL: databaseUrl, OPENPBL_COURSE_READ_DATABASE_URL: '', REDIS_URL: '', JWT_SECRET: randomBytes(48).toString('base64url'), PROVIDER_ENCRYPTION_KEY: randomBytes(32).toString('base64'), COURSE_GENERATION_BACKGROUND_ENABLED: 'true', COURSE_GENERATION_WORKER_MODE: 'external', KNOWLEDGE_EXPLANATION_WARMUP_ENABLED: 'false', NEXT_PUBLIC_OPENPBL_SYSTEM_MODE: 'new', ENABLE_WEBSOCKET: 'false', ENABLE_TLDRAW_SYNC: 'false', NEXT_TELEMETRY_DISABLED: '1', NEXT_DIST_DIR: '.next', UPLOAD_DIR: path.join(base, 'uploads'), TTS_CACHE_DIR: path.join(base, 'tts'), CLASSROOM_DATA_DIR: path.join(base, 'classrooms'), WHITEBOARD_DATA_DIR: path.join(base, 'whiteboards'), AI_AUDIT_OUTBOX_DIR: path.join(base, 'audit-outbox'), PUBLIC_BASE_URL: origin, PRISMA_CLIENT_ENGINE_TYPE: 'library' };
        fs.cpSync(path.join(root, 'prisma'), path.join(base, 'prisma'), { recursive: true });
        command(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(base, 'prisma/schema.prisma')], { cwd: base, env });
        fs.mkdirSync(app);
        // Next's webpack route watcher does not discover a symlinked src tree.
        fs.cpSync(path.join(root, 'src'), path.join(app, 'src'), { recursive: true });
        for (const name of ['packages', 'node_modules', 'public', 'workers', 'scripts'])
            fs.symlinkSync(path.join(root, name), path.join(app, name), 'dir');
        for (const name of ['package.json', 'postcss.config.mjs', 'next-env.d.ts'])
            if (fs.existsSync(path.join(root, name)))
                fs.copyFileSync(path.join(root, name), path.join(app, name));
        // A concurrent workspace build replaces dist directories. Snapshot
        // those entries so an unrelated rebuild cannot invalidate this server.
        const aliases: Record<string, string> = {};
        for (const name of ['generation', 'dsl', 'renderer', 'importer']) {
            const source = path.join(root, 'packages', '@openmaic', name, 'dist');
            assert.ok(fs.existsSync(path.join(source, 'index.js')), `Build @openmaic/${name} before running the database gate`);
            const target = path.join(app, 'verification-packages', name, 'dist');
            fs.cpSync(source, target, { recursive: true }); aliases[`@openmaic/${name}$`] = path.join(target, 'index.js');
        }
        fs.copyFileSync(path.join(root, 'next.config.ts'), path.join(app, 'verification-base.config.ts'));
        fs.writeFileSync(path.join(app, 'next.config.ts'), `import type { NextConfig } from 'next';\nimport base from './verification-base.config';\nconst config: NextConfig = {...base, webpack(config, context) { const next = base.webpack?.(config, context) ?? config; next.resolve.alias = {...next.resolve.alias, ...${JSON.stringify(aliases)}}; return next; }};\nexport default config;\n`);
        const config = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
        config.include = ['next-env.d.ts', 'src/**/*.ts', 'src/**/*.tsx', '.next/types/**/*.ts', '.next/dev/types/**/*.ts'];
        fs.writeFileSync(path.join(app, 'tsconfig.json'), JSON.stringify(config, null, 2));
        const db = new PrismaClient({ datasourceUrl: databaseUrl }), password = randomBytes(18).toString('base64url');
        let teacherId: string, outsiderId: string;
        try {
            const passwordHash = await hash(password);
            const users = await Promise.all(['teacher-launch-check', 'teacher-outsider-check'].map(username => db.user.create({ data: { username, usernameKey: username, displayName: '隔离验收教师', role: 'TEACHER', status: 'ACTIVE', passwordHash } })));
            [teacherId, outsiderId] = users.map(user => user.id);
        }
        finally {
            await db.$disconnect();
        }
        const log = fs.openSync(path.join(output, 'server.log'), 'a');
        server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: app, env, stdio: ['ignore', log, log], detached: true });
        fs.closeSync(log);
        let healthy = false;
        for (let i = 0; i < 90; i++) {
            assert.equal(server.exitCode, null, 'Isolated source server exited; see server.log');
            try {
                const response = await fetch(`${origin}/api/health/live`, { signal: AbortSignal.timeout(2000) });
                if (response.ok) {
                    healthy = true;
                    break;
                }
            }
            catch { /* compiling */ }
            await delay(500);
        }
        assert.ok(healthy, 'Isolated source server did not become healthy');
        const manifest = await verify({ env, base, app, teacherId, outsiderId, password, origin, output });
        if (process.argv.includes('--browser'))
            await verifyBrowser(manifest);
        passed = true;
        if (process.argv.includes('--keep')) {
            fs.writeFileSync(path.join(output, 'environment.json'), JSON.stringify({ ...manifest, container, serverPid: server.pid }), { mode: 0o600 });
            server.unref();
            console.log(`Retained disposable fixture: ${path.join(output, 'environment.json')}`);
        }
        console.log(`Evidence: ${output}`);
    }
    finally {
        if (!(passed && process.argv.includes('--keep'))) {
            if (server?.pid) {
                try {
                    process.kill(-server.pid, 'SIGTERM');
                }
                catch { /* already exited */ }
                await delay(500);
                try {
                    process.kill(-server.pid, 'SIGKILL');
                }
                catch { /* exited */ }
            }
            if (started)
                command('docker', ['rm', '--force', container]);
            fs.rmSync(base, { recursive: true, force: true });
        }
    }
}
async function verifyBrowser(environment: Awaited<ReturnType<typeof verify>>) {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    const errors: string[] = [];
    try {
        // Compile source-dev routes before the browser starts its bounded
        // product fetches. Compilation time is not a classroom API latency test.
        for (const route of ['/teacher/login', '/teacher/templates', `/teacher/prepare/${environment.courseId}/preview`,
            `/api/courses?courseId=${environment.courseId}`, '/api/platform/templates',
            ...['resource-repair', 'design-workspace', 'quality-review'].map(name => `/api/courses/${environment.courseId}/${name}`)]) {
            const response = await fetch(`${environment.origin}${route}`, { headers: { Cookie: environment.cookie ?? '' }, signal: AbortSignal.timeout(180000) });
            assert.ok(response.ok, `Browser warmup failed: ${route}`); await response.arrayBuffer();
        }
        const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${environment.origin}/teacher/login?redirect=/teacher/templates`, { waitUntil: 'domcontentloaded', timeout: 180000 });
        await page.waitForFunction(() => { const form = document.querySelector('form'); return form && Object.keys(form).some(key => key.startsWith('__reactProps$') && typeof (form as unknown as Record<string, {onSubmit?: unknown}>)[key]?.onSubmit === 'function'); }); await page.locator('input[name=username]').fill('teacher-launch-check');
        await page.locator('input[name=password]').fill(environment.password);
        const loginResponse = page.waitForResponse(response => response.request().method() === 'POST'
            && new URL(response.url()).pathname === '/api/platform/auth/teacher-login');
        await page.locator('button[type=submit]').click();
        assert.equal((await loginResponse).status(), 200, 'Real browser teacher login must be accepted');
        // A glob ending in /teacher/templates also matches that path inside
        // the login query string. Wait for the actual committed pathname.
        await page.waitForURL(url => url.pathname === '/teacher/templates', { timeout: 180000 });
        for (const size of [{ width: 1366, height: 768 }, { width: 1024, height: 576 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(size);
            await page.goto(`${environment.origin}/teacher/prepare/${environment.courseId}/preview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
            await page.getByRole('heading', { name: /一元一次方程/ }).first().waitFor({ timeout: 90000 });
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
            await page.screenshot({ path: path.join(environment.output, `preview-${size.width}x${size.height}.png`), fullPage: true });
        }
        assert.deepEqual(errors, []);
        fs.writeFileSync(path.join(environment.output, 'browser.json'), JSON.stringify({ mode: 'real-browser-real-disposable-backend', apiInterception: false, passed: true, errors }));
        console.log('PASS real browser teacher login and three-size saved preview');
        const queueDb = new PrismaClient({ datasourceUrl: environment.env.DATABASE_URL });
        try {
            const waiting = await queueDb.generationJob.create({ data: { targetType: 'CLASSROOM_TEMPLATE', targetId: 'isolated-queue-ahead',
                jobType: 'COURSE_CONTENT', status: 'QUEUED', queueTicket: { create: {} } } });
            const design = await queueDb.generationJob.findFirstOrThrow({ where: { targetId: environment.courseId, jobType: 'COURSE_DESIGN' } });
            await queueDb.generationJob.update({ where: { id: design.id }, data: { status: 'QUEUED', step: 'queued', retryAt: null,
                startedAt: null, completedAt: null, queueTicket: { create: {} } } });
            await page.goto(`${environment.origin}/teacher/prepare/${environment.courseId}/verify`, { waitUntil: 'domcontentloaded' });
            const position = page.getByText('当前排第 2 位', { exact: true });
            await position.waitFor();
            for (const width of [390, 1280]) {
                await page.setViewportSize({ width, height: 844 });
                assert.ok(await position.isVisible());
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
            }
            await queueDb.generationJob.update({ where: { id: waiting.id }, data: { status: 'CANCELLED' } });
            await page.getByText('当前排第 1 位', { exact: true }).waitFor();
            await page.reload();
            await page.getByText('当前排第 1 位', { exact: true }).waitFor();
            assert.deepEqual(errors, []);
            console.log('PASS actual teacher admission rank and live advance after cancellation and refresh at 390 and 1280 px');
        } finally { await queueDb.$disconnect(); }

    }
    finally {
        await browser.close();
    }
}
void disposableRun().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
