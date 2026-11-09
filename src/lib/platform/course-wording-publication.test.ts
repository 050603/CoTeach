import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpeechAction } from '@openmaic/lib/types/action';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import type { PersistedClassroomData } from '@/lib/openmaic/server/classroom-storage';
import { summarizeTeachingTimingAudit } from '@/lib/openmaic/server/classroom-asset-generation';
import { computeCourseQualitySignature } from '@/lib/course-quality-review/signature';
import { audioPublicationSnapshotFingerprint, hashJson, signCourseAudioPublication } from '@/lib/course-quality-review/audio-publication';
import { hasAuthenticCourseWordingPublication, type CourseWordingPatch } from '@/lib/course-quality-review/wording-publication';
import { createPblTemplateCourse, encodePblTemplate, type PblTemplateSnapshot } from './pbl-template';

const mocks = vi.hoisted(() => ({ root: '', read: vi.fn(), template: vi.fn(), create: vi.fn(), update: vi.fn(), transaction: vi.fn(), instance: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('./access', () => ({ isActiveAdministrator: vi.fn().mockResolvedValue(false) }));
vi.mock('@/lib/openmaic/server/classroom-storage', async (original) => ({
  ...await original<typeof import('@/lib/openmaic/server/classroom-storage')>(),
  get CLASSROOMS_DIR() { return mocks.root; }, readClassroom: mocks.read,
}));
import { applyCourseWordingPatches, publishCourseWordingVersion, type PublishCourseWordingInput } from './course-wording-publication';

const secret = 'wording-publication-test-secret-more-than-thirty-two';
const now = new Date('2026-11-09T00:00:00.000Z');
let source: PersistedClassroomData;
let candidate: PersistedClassroomData;
let snapshot: PblTemplateSnapshot;
let input: PublishCourseWordingInput;

function wav(): Buffer {
  const bytes = Buffer.alloc(16044);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(16000, 40); return bytes;
}
async function bind(classroom: PersistedClassroomData, speech: SpeechAction) {
  const bytes = wav();
  await mkdir(path.join(mocks.root, classroom.id, 'audio'), { recursive: true });
  await writeFile(path.join(mocks.root, classroom.id, 'audio', `${speech.id}.wav`), bytes);
  speech.audioUrl = `/api/openmaic/classroom-media/${classroom.id}/audio/${speech.id}.wav`;
  speech.audioDurationSec = 1;
  speech.speechAlignment = { version: 'v1', status: 'aligned', textHash: createHash('sha256').update(speech.text).digest('hex'),
    audioHash: createHash('sha256').update(bytes).digest('hex'), spans: [{ text: speech.text, startChar: 0, endChar: speech.text.length, startMs: 0, endMs: 1000 }] };
}
function speeches(classroom: PersistedClassroomData): SpeechAction[] { return classroom.scenes[0]!.actions!.filter((item): item is SpeechAction => item.type === 'speech'); }

beforeEach(async () => {
  vi.clearAllMocks(); vi.stubEnv('JWT_SECRET', secret);
  mocks.root = await mkdtemp(path.join(os.tmpdir(), 'course-wording-'));
  source = { id: 'source-classroom', revision: 3, createdAt: now.toISOString(), stage: { id: 'source-classroom', name: '课程', createdAt: 1, updatedAt: 1 }, scenes: [
    { id: 'page', stageId: 'source-classroom', type: 'slide', title: '理解与执行', order: 0,
      content: { type: 'slide', canvas: { id: 'canvas', elements: [{ id: 'term', type: 'text', content: '理解与执行', left: 0, top: 0, width: 100, height: 100 }] } },
      actions: [{ id: 'speech', type: 'speech', text: '理解，然后执行。' }, { id: 'untouched', type: 'speech', text: '保留这段讲解。' }] },
  ] } as PersistedClassroomData;
  for (const speech of speeches(source)) await bind(source, speech);
  const course = createPblTemplateCourse('course', { name: '课程', aiLearningClassroomId: source.id,
    content: { ...createPblTemplateCourse('empty').content, qualityReviewRequired: true, _openmaicClassroomId: source.id,
      _openmaicSceneOutlines: [{ id: 'page', title: '理解与执行' }],
      teachingBlueprint: { schemaVersion: 3, sections: [{ id: 'section', units: [{ id: 'unit', explanationNodes: [
        { id: 'speech', content: '理解，然后执行。', sourceBindings: [{ source: 'old-textbook' }] },
      ] }] }] } as never,
      qualityReview: { signature: 'original-quality', status: 'completed' } as never,
    } });
  const review = { schemaVersion: 1 as const, courseId: 'course', classroomId: source.id, signature: computeCourseQualitySignature(course, source),
    teacherId: 'teacher', confirmedAt: now.toISOString(), acceptedIssueIds: [], manualContentReview: true };
  course.content.teacherReview = { ...review, seal: createHmac('sha256', secret).update(JSON.stringify([
    'course-teacher-review-v1', review.courseId, review.classroomId, review.signature, review.teacherId, review.confirmedAt, [], true,
  ])).digest('hex') };
  snapshot = encodePblTemplate(course);
  const patches: CourseWordingPatch[] = [
    { target: 'classroom', path: ['scenes', 0, 'title'], oldText: '理解与执行', newText: '推理与交互' },
    { target: 'classroom', path: ['scenes', 0, 'content', 'canvas', 'elements', 0, 'content'], oldText: '理解与执行', newText: '推理与交互' },
    { target: 'classroom', path: ['scenes', 0, 'actions', 0, 'text'], oldText: '理解，然后执行。', newText: '推理，然后交互。' },
    { target: 'snapshot', path: ['design', 'content', 'teachingBlueprint', 'sections', 0, 'units', 0, 'explanationNodes', 0, 'content'], oldText: '理解，然后执行。', newText: '推理，然后交互。' },
  ];
  candidate = applyCourseWordingPatches(source, 'classroom', patches);
  candidate.id = 'candidate-classroom'; candidate.stage.id = candidate.id; candidate.revision = 1;
  candidate.scenes[0]!.stageId = candidate.id;
  candidate.assetGeneration = { status: 'completed', completed: 2, requested: 2, failures: [], updatedAt: now.toISOString() };
  for (const speech of speeches(candidate)) await bind(candidate, speech);
  const next = applyCourseWordingPatches(snapshot, 'snapshot', patches);
  next.design.aiLearningClassroomId = candidate.id; next.design.content._openmaicClassroomId = candidate.id;
  next.design.content.teachingTimingAudit = summarizeTeachingTimingAudit({ outlines: next.design.content._openmaicSceneOutlines as SceneOutline[], studentScenes: candidate.scenes, enableTTS: true });
  input = { courseId: 'course', sourceVersionId: 'v1', sourceSnapshotFingerprint: hashJson(snapshot), expectedCourseUpdatedAt: now.toISOString(),
    sourceClassroom: source, candidate, snapshot: next, patches, authorization: '将理解、执行改为推理、交互，原课程局部修订。', sourceRevisionIds: ['new-textbook-revision'] };
  mocks.template.mockResolvedValue({ ownerId: 'teacher', status: 'ACTIVE', updatedAt: now, versions: [{ id: 'v1', version: 1, status: 'PUBLISHED', snapshot }] });
  mocks.read.mockImplementation(async (id: string) => id === source.id ? source : candidate);
  mocks.create.mockResolvedValue({ id: 'v2' });
  mocks.transaction.mockImplementation(async (fn) => fn({ $executeRaw: vi.fn(), $queryRaw: vi.fn(),
    classroomTemplate: { findUnique: mocks.template, update: mocks.update }, classroomTemplateVersion: { create: mocks.create }, classroomInstance: { update: mocks.instance } }));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(mocks.root, { recursive: true, force: true }); });

describe('bounded wording publication', () => {
  it('publishes exact corrections with a scoped signed receipt, preserving original review and stale quality reports', async () => {
    await expect(publishCourseWordingVersion(input)).resolves.toMatchObject({ version: 2, classroomId: candidate.id });
    const saved = mocks.create.mock.calls[0]![0].data.snapshot as PblTemplateSnapshot;
    const course = createPblTemplateCourse('course', saved.design);
    expect(course.content.teacherReview).toEqual(snapshot.design.content.teacherReview);
    expect(course.content.qualityReview).toEqual(snapshot.design.content.qualityReview);
    expect(course.content.teachingRevisionState!.wordingPublication).toMatchObject({ regeneratedSpeechIds: ['speech'], patches: input.patches, sourceRevisionIds: ['new-textbook-revision'] });
    expect(hasAuthenticCourseWordingPublication(course, candidate, 'teacher')).toBe(true);
    expect(mocks.instance).not.toHaveBeenCalled();
    course.content.teachingRevisionState!.wordingPublication!.patches[0]!.newText = '篡改';
    expect(hasAuthenticCourseWordingPublication(course, candidate, 'teacher')).toBe(false);
  });
  it('continues a genuinely reviewed course after an audio publication without replacing either historical receipt', async () => {
    const review = snapshot.design.content.teacherReview!;
    review.signature = 'older-original-manual-review-signature';
    review.seal = createHmac('sha256', secret).update(JSON.stringify([
      'course-teacher-review-v1', review.courseId, review.classroomId, review.signature, review.teacherId, review.confirmedAt, [], true,
    ])).digest('hex');
    snapshot.design.content.teachingRevisionState = { schemaVersion: 1, baseClassroomRevision: 2, classroomRevision: 3,
      changeType: 'narration', affectedSceneIds: ['page'], invalidated: [], updatedAt: now.toISOString() };
    const previous = createPblTemplateCourse('course', snapshot.design);
    const audioReceipt = signCourseAudioPublication({ schemaVersion: 1, kind: 'course-audio-publication', courseId: 'course',
      teacherId: review.teacherId, teacherReviewSeal: review.seal, sourceVersionId: 'earlier-version', sourceClassroomId: 'earlier-classroom',
      sourceSnapshotFingerprint: 'earlier-snapshot', sourceClassroomFingerprint: 'earlier-classroom-hash',
      classroomId: source.id, classroomFingerprint: hashJson(source), snapshotFingerprint: audioPublicationSnapshotFingerprint(previous),
      signature: computeCourseQualitySignature(previous, source), publishedAt: now.toISOString() });
    snapshot.design.content.teachingRevisionState.audioPublication = audioReceipt;
    input.sourceSnapshotFingerprint = hashJson(snapshot);
    input.snapshot.design.content.teacherReview = structuredClone(review);
    await publishCourseWordingVersion(input);
    const saved = mocks.create.mock.calls[0]![0].data.snapshot as PblTemplateSnapshot;
    expect(saved.design.content.teacherReview).toEqual(review);
    expect(saved.design.content.teachingRevisionState!.audioPublication).toEqual(audioReceipt);
    expect(hasAuthenticCourseWordingPublication(createPblTemplateCourse('course', saved.design), candidate, 'teacher')).toBe(true);
  });
  it.each(['ppt', 'identity', 'order', 'snapshot', 'source', 'review'] as const)('rejects out-of-scope %s mutations', async (kind) => {
    if (kind === 'ppt' && candidate.scenes[0]!.content.type === 'slide') candidate.scenes[0]!.content.canvas.elements[0]!.width++;
    if (kind === 'identity') candidate.scenes[0]!.actions![0]!.id = 'other-speech';
    if (kind === 'order') candidate.scenes[0]!.actions!.reverse();
    if (kind === 'snapshot') input.snapshot.design.content.knowledgePoints.push({ id: 'new', name: '新增知识', description: '越界' });
    if (kind === 'source') input.snapshot.design.content.teachingBlueprint!.sections[0]!.units[0]!.explanationNodes![0]!.sourceBindings = [];
    if (kind === 'review') input.snapshot.design.content.teacherReview!.manualContentReview = false;
    await expect(publishCourseWordingVersion(input)).rejects.toMatchObject({ code: 'WORDING_SCOPE_CHANGED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(['version', 'classroom', 'candidate'] as const)('rejects stale %s input', async (kind) => {
    if (kind === 'version') input.sourceSnapshotFingerprint = 'stale';
    else mocks.read.mockImplementation(async (id: string) => id === source.id ? kind === 'classroom' ? { ...source, revision: 7 } : source : { ...candidate, revision: 7 });
    await expect(publishCourseWordingVersion(input)).rejects.toMatchObject({ code: kind === 'version' ? 'VERSION_CONFLICT' : kind === 'classroom' ? 'CLASSROOM_CONFLICT' : 'CANDIDATE_CONFLICT' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('rejects wrong old text and identity paths even if explicitly supplied', () => {
    expect(() => applyCourseWordingPatches(source, 'classroom', [{ ...input.patches[0]!, oldText: '过时' }])).toThrow('旧值已改变');
    expect(() => applyCourseWordingPatches(snapshot, 'snapshot', [{ target: 'snapshot', path: ['design', 'content', 'teachingBlueprint', 'sections', 0, 'id'], oldText: 'section', newText: 'new' }])).toThrow('不允许');
  });
  it('permits shared teaching boundary wording only in blueprint sections and executable-outline teaching briefs', () => {
    const oldText = '决策功能输出做什么的指令，执行功能负责把指令实现出来。';
    const newText = '决策功能选择行动，交互功能落实行动并接收响应。';
    Object.assign(snapshot.design.content.teachingBlueprint!.sections[0]!, { sharedContext: { conceptBoundaries: [oldText] } });
    Object.assign(snapshot.design.content._openmaicSceneOutlines![0]!, { teachingBrief: { sharedContext: { conceptBoundaries: [oldText] } } });
    const paths: Array<Array<string | number>> = [
      ['design', 'content', 'teachingBlueprint', 'sections', 0, 'sharedContext', 'conceptBoundaries', 0],
      ['design', 'content', '_openmaicSceneOutlines', 0, 'teachingBrief', 'sharedContext', 'conceptBoundaries', 0],
    ];
    const patches = paths.map((patchPath): CourseWordingPatch => ({ target: 'snapshot', path: patchPath, oldText, newText }));
    const updated = applyCourseWordingPatches(snapshot, 'snapshot', patches);
    expect(updated.design.content.teachingBlueprint!.sections[0]!.sharedContext.conceptBoundaries).toEqual([newText]);
    expect(snapshot.design.content.teachingBlueprint!.sections[0]!.sharedContext.conceptBoundaries).toEqual([oldText]);
    expect(() => applyCourseWordingPatches(snapshot, 'snapshot', [{ ...patches[0]!, path: ['design', 'content', 'courseEvidence', 'sharedContext', 'conceptBoundaries', 0] }])).toThrow('不允许');
  });
  it('permits a visual resource teaching reason while keeping the referenced source identity fixed', () => {
    Object.assign(snapshot.design.content._openmaicSceneOutlines![0]!, { visualIntent: { resourceRefs: [{ sourceId: 'original-image', reason: '辨析执行反馈' }] } });
    const resourcePath = ['design', 'content', '_openmaicSceneOutlines', 0, 'visualIntent', 'resourceRefs', 0];
    expect(() => applyCourseWordingPatches(snapshot, 'snapshot', [{ target: 'snapshot', path: [...resourcePath, 'reason'], oldText: '辨析执行反馈', newText: '辨析交互反馈' }])).not.toThrow();
    expect(() => applyCourseWordingPatches(snapshot, 'snapshot', [{ target: 'snapshot', path: [...resourcePath, 'sourceId'], oldText: 'original-image', newText: 'other-image' }])).toThrow('不允许');
  });
  it('requires unchanged audio bytes and current alignment for changed speech', async () => {
    const filename = path.join(mocks.root, candidate.id, 'audio', 'untouched.wav');
    const bytes = await readFile(filename); bytes[100] = 1; await writeFile(filename, bytes);
    speeches(candidate)[1]!.speechAlignment!.audioHash = createHash('sha256').update(bytes).digest('hex');
    speeches(source)[1]!.speechAlignment!.audioHash = speeches(candidate)[1]!.speechAlignment!.audioHash;
    await expect(publishCourseWordingVersion(input)).rejects.toMatchObject({ code: 'WORDING_SCOPE_CHANGED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
