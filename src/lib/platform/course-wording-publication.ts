import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { SpeechAction } from '@openmaic/lib/types/action';
import { isWhiteboardAction } from '@openmaic/lib/types/action';
import { prisma } from '@/lib/db/client';
import { runMutationTransaction } from '@/lib/db/transaction-retry';
import { CLASSROOMS_DIR, isValidClassroomId, normalizePersistedClassroom, readClassroom, type PersistedClassroomData } from '@/lib/openmaic/server/classroom-storage';
import { resolveAlignedSpeechCueAnchor } from '@/lib/openmaic/generation/speech-cue-boundaries';
import { hasAuthenticCourseAudioPublication, hashJson } from '@/lib/course-quality-review/audio-publication';
import { hasAuthenticCourseWordingPublication, signCourseWordingPublication, wordingPublicationSnapshotFingerprint, type CourseWordingPatch } from '@/lib/course-quality-review/wording-publication';
import { isAuthenticTeacherReview } from '@/lib/course-quality-review/review-service';
import { computeCourseQualitySignature } from '@/lib/course-quality-review/signature';
import { resolveCourseMindMapBindings } from '@/lib/course-mind-map/bindings';
import { assertCompleteAudio, assertCurrentManuscript, type PublishCourseAudioInput } from './course-audio-publication';
import { createPblTemplateCourse, decodePblTemplate, type PblTemplateSnapshot } from './pbl-template';
import { isActiveAdministrator } from './access';
import { PlatformError } from './repository';

export type PublishCourseWordingInput = Omit<PublishCourseAudioInput, 'courseName' | 'mediaRefs'> & {
  /** The user's explicit, bounded correction request; not an assertion of a new full-course review. */
  authorization: string;
  sourceRevisionIds?: string[];
  patches: CourseWordingPatch[];
};

function fail(message: string): never { throw new PlatformError('WORDING_SCOPE_CHANGED', message, 409); }
function same(actual: unknown, expected: unknown, message: string): void {
  if (hashJson(actual) !== hashJson(expected)) fail(message);
}

function valueAt(root: unknown, parts: Array<string | number>): unknown {
  let value = root;
  for (const part of parts) {
    if ((typeof part !== 'string' && typeof part !== 'number')
      || ['__proto__', 'prototype', 'constructor'].includes(String(part))
      || !value || typeof value !== 'object' || !Object.hasOwn(value, part)) fail('措辞补丁只能修改已有的明确路径。');
    value = (value as Record<string | number, unknown>)[part];
  }
  return value;
}

function allowedClassroomPatch(root: PersistedClassroomData, parts: Array<string | number>): boolean {
  if (parts[0] !== 'scenes' || typeof parts[1] !== 'number') return false;
  const scene = root.scenes[parts[1]];
  if (!scene) return false;
  if (parts.length === 3 && parts[2] === 'title') return true;
  if (parts[2] === 'actions' && typeof parts[3] === 'number') {
    const action = scene.actions?.[parts[3]];
    if (!action) return false;
    if (action.type === 'speech') return parts.length === 5 && parts[4] === 'text';
    // Explicitly patched quotes may follow renamed words; target identities and all anchor indices remain fixed.
    return ['spotlight', 'laser'].includes(action.type) || isWhiteboardAction(action)
      ? /^(?:speechAnchor|endSpeechAnchor)\.quote$|^waypoints\.\d+\.speechAnchor\.quote$/.test(parts.slice(4).join('.')) : false;
  }
  if (scene.content.type === 'slide' && parts.slice(2, 5).join('.') === 'content.canvas.elements' && typeof parts[5] === 'number') {
    const element = scene.content.canvas.elements[parts[5]];
    if (!element) return false;
    const tail = parts.slice(6).join('.');
    if (element.type === 'text') return tail === 'content';
    if (element.type === 'table') return /^data\.\d+\.\d+\.text$/.test(tail);
    if (element.type === 'image' && tail === 'src') {
      const src = valueAt(root, parts);
      return typeof src === 'string' && src.startsWith('data:image/svg+xml');
    }
    return false;
  }
  if (scene.content.type === 'quiz' && parts.slice(2, 4).join('.') === 'content.questions' && typeof parts[4] === 'number') {
    const question = scene.content.questions[parts[4]];
    if (!question) return false;
    const tail = parts.slice(5).join('.');
    return tail === 'analysis' || (question.type === 'matching'
      && /^matchingPairs\.\d+\.(?:left|right)$/.test(tail));
  }
  return false;
}

function allowedSnapshotPatch(parts: Array<string | number>): boolean {
  const key = parts.join('.');
  if (/^design\.(?:learningObjectives|drivingQuestion|expectedOutcome|summary)(?:\.\d+)?$/.test(key)
    || key === 'design.learnerProfile.learningNeeds') return true;
  if (/^design\.content\.courseMindMap\.bindings\.\d+\.cues\.\d+\.anchor\.quote$/.test(key)) return true;
  if (/^design\.content\.(?:teachingBlueprint\.sections\.\d+|_openmaicSceneOutlines\.\d+\.teachingBrief)\.sharedContext\.conceptBoundaries\.\d+$/.test(key)) return true;
  if (/^design\.content\._openmaicSceneOutlines\.\d+\.visualIntent\.resourceRefs\.\d+\.reason$/.test(key)) return true;
  if (parts[0] !== 'design' || parts[1] !== 'content') return false;
  if (/^design\.content\.knowledgeGraph\.edges\.\d+\.rationale$/.test(key)) return true;
  if (/^design\.content\.(?:teachingBlueprint\.sections\.\d+\.pages\.\d+|_openmaicSceneOutlines\.\d+(?:\.teachingBrief)?)\.resourceNeeds\.\d+\.purpose$/.test(key)) return true;
  const root = parts[2];
  const allowedRoots = ['knowledgePoints', 'knowledgeGraph', 'knowledgeGroups', 'teachingOutline', 'lessonOutline', '_openmaicSceneOutlines',
    'teachingBlueprint', 'knowledgeLectureSections', 'courseMindMap'];
  if (!allowedRoots.includes(String(root))) return false;
  // Historical inputs, claimed evidence, identity, ownership, answers and diagnostics are immutable.
  if (parts.some((part) => /(?:^id$|Ids$|Id$|^source|^evidence|^claim|^quoteDuties$|^knowledgeAuthoring$|^provenance$|^bindings$|^diagnostics$|^qualityDiagnostics$|^reviewItems$|^answer|^correct|^score|^type$|^kind$|^role$|^order$|^fingerprint$|^inputFingerprint$|^assessmentPlan$|^reviewedQuizConfig$|^resourceNeeds$)/.test(String(part)))) return false;
  const leaf = typeof parts.at(-1) === 'number' ? parts.at(-2) : parts.at(-1);
  return ['title', 'name', 'description', 'content', 'text', 'label', 'summary', 'explanation', 'mechanism',
    'workedExample', 'learningOutcome', 'learningObjective', 'teachingObjective', 'keyPoints', 'conditions',
    'misconceptions', 'assessmentFocus', 'objectives', 'activities', 'teachingGoal', 'teacherRole', 'platformRole',
    'aiRole', 'studentActivity', 'notes', 'object', 'bridge', 'keyInfo', 'values', 'subjects', 'stableTerms',
    'takeaway', 'purpose', 'visibleContent', 'presentationContent', 'observationGoal'].includes(String(leaf));
}

/** Apply only checked string leaves; useful for preparing the exact candidate with the same contract. */
export function applyCourseWordingPatches<T extends PersistedClassroomData | PblTemplateSnapshot>(root: T, target: CourseWordingPatch['target'], patches: CourseWordingPatch[]): T {
  const copy = structuredClone(root);
  const seen = new Set<string>();
  for (const patch of patches.filter((entry) => entry.target === target)) {
    const key = JSON.stringify(patch.path);
    if (!patch.path.length || seen.has(key) || typeof patch.oldText !== 'string' || typeof patch.newText !== 'string'
      || !patch.newText.trim() || patch.oldText === patch.newText) fail('措辞补丁必须逐项记录不同的有效新旧文本，不能重复路径。');
    seen.add(key);
    if (!(target === 'classroom' ? allowedClassroomPatch(root as PersistedClassroomData, patch.path) : allowedSnapshotPatch(patch.path))) fail(`不允许通过措辞修订修改路径 ${key}。`);
    if (valueAt(copy, patch.path) !== patch.oldText) fail(`措辞补丁旧值已改变：${key}。`);
    if (patch.path.at(-1) === 'src' && !patch.newText.startsWith('data:image/svg+xml')) fail('内嵌 SVG 只能替换为明确列出的内嵌 SVG。');
    const parent = valueAt(copy, patch.path.slice(0, -1)) as Record<string | number, unknown>;
    parent[patch.path.at(-1)!] = patch.newText;
  }
  return copy;
}

function rehome(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') return value.replaceAll(`/api/openmaic/classroom-media/${from}/`, `/api/openmaic/classroom-media/${to}/`);
  if (Array.isArray(value)) return value.map((item) => rehome(item, from, to));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rehome(item, from, to)]));
  return value;
}

function classroomProjection(value: PersistedClassroomData, changedSpeechIds: Set<string>): unknown {
  const copy = structuredClone(value);
  delete (copy as Partial<PersistedClassroomData>).createdAt; delete copy.updatedAt; delete copy.revision; delete copy.assetGeneration;
  delete (copy.stage as Partial<typeof copy.stage>).updatedAt;
  for (const scene of copy.scenes) {
    delete scene.updatedAt; delete scene.narrationRevision; delete scene.visualActionRevision;
    for (const action of scene.actions ?? []) {
      if (action.type === 'speech' && changedSpeechIds.has(action.id)) {
        delete action.audioUrl; delete action.audioId; delete action.audioDurationSec; delete action.speechAlignment; delete action.audioInvalidated;
      }
      if (action.type !== 'speech' && 'speechId' in action && changedSpeechIds.has(String(action.speechId))) {
        delete action.speechOffsetMs;
        if ('endSpeechOffsetMs' in action && (action.type !== 'spotlight' || !action.endSpeechId
          || changedSpeechIds.has(action.endSpeechId))) delete action.endSpeechOffsetMs;
        if (action.type === 'laser') for (const waypoint of action.waypoints ?? []) delete waypoint.speechOffsetMs;
      }
      if (action.type === 'spotlight' && action.endSpeechId && changedSpeechIds.has(action.endSpeechId)) delete action.endSpeechOffsetMs;
    }
  }
  return copy;
}

function snapshotProjection(value: PblTemplateSnapshot): unknown {
  const copy = structuredClone(value);
  delete copy.design.content.teachingRevisionState;
  delete copy.design.content.teachingTimingAudit;
  return copy;
}

async function assertCopiedMedia(source: PersistedClassroomData, candidate: PersistedClassroomData, changed: Set<string>): Promise<void> {
  const check = async (previous: unknown, next: unknown): Promise<void> => {
    if (typeof previous === 'string' && previous.startsWith('/api/openmaic/classroom-media/')) {
      const prefix = `/api/openmaic/classroom-media/${source.id}/`;
      if (!previous.startsWith(prefix) || next !== previous.replace(prefix, `/api/openmaic/classroom-media/${candidate.id}/`)) fail('已有媒体必须完整复制至候选课堂，保留文件身份。');
      const suffix = previous.slice(prefix.length).split('/');
      if (suffix.length !== 2 || suffix.some((part) => !/^[a-zA-Z0-9_.:-]+$/.test(part) || part === '.' || part === '..')) fail('媒体文件路径不合法。');
      const [oldBytes, newBytes] = await Promise.all([readFile(path.join(CLASSROOMS_DIR, source.id, ...suffix)), readFile(path.join(CLASSROOMS_DIR, candidate.id, ...suffix))]);
      if (!oldBytes.length || !oldBytes.equals(newBytes)) fail('未修订的音频和其他媒体必须逐字节保留。');
    } else if (Array.isArray(previous)) {
      for (let index = 0; index < previous.length; index++) await check(previous[index], (next as unknown[])?.[index]);
    } else if (previous && typeof previous === 'object') {
      for (const [key, value] of Object.entries(previous)) await check(value, (next as Record<string, unknown>)?.[key]);
    }
  };
  const previous = structuredClone(source);
  const next = structuredClone(candidate);
  delete previous.assetGeneration; delete next.assetGeneration;
  for (const classroom of [previous, next]) for (const scene of classroom.scenes) for (const action of scene.actions ?? []) {
    if (action.type === 'speech' && changed.has(action.id)) delete action.audioUrl;
  }
  await check(previous, next);
}

/** Internal maintenance publication: exact text patches plus regenerated audio, retaining genuine original review evidence. */
export async function publishCourseWordingVersion(input: PublishCourseWordingInput, db: PrismaClient = prisma): Promise<{ version: number; versionId: string; classroomId: string; courseVersion: number }> {
  if (!input.authorization?.trim() || !input.patches.length || input.patches.some((patch) => !['classroom', 'snapshot'].includes(patch.target))) fail('措辞修订需要明确授权与精确补丁列表。');
  const sourceClassroom = normalizePersistedClassroom(input.sourceClassroom);
  const candidate = normalizePersistedClassroom(input.candidate);
  if (!isValidClassroomId(candidate.id) || !isValidClassroomId(sourceClassroom.id) || candidate.id === sourceClassroom.id
    || candidate.stage.id !== candidate.id || candidate.assetGeneration?.status !== 'completed') fail('措辞候选必须独立保存且全部资源已完成。');
  const expectedClassroom = applyCourseWordingPatches(sourceClassroom, 'classroom', input.patches);
  const changedSpeechIds = new Set<string>();
  const affectedSceneIds = new Set<string>();
  for (const patch of input.patches.filter((item) => item.target === 'classroom')) {
    const index = patch.path[1] as number;
    affectedSceneIds.add(sourceClassroom.scenes[index]!.id);
    if (patch.path[2] === 'actions' && patch.path[4] === 'text') changedSpeechIds.add(sourceClassroom.scenes[index]!.actions![patch.path[3] as number]!.id);
  }
  expectedClassroom.id = candidate.id; expectedClassroom.stage.id = candidate.id;
  expectedClassroom.scenes.forEach((scene) => { scene.stageId = candidate.id; });
  same(classroomProjection(candidate, changedSpeechIds),
    rehome(classroomProjection(expectedClassroom, changedSpeechIds), sourceClassroom.id, candidate.id),
    '措辞候选包含未授权的页面、动作、媒体、答案或其他变化。');
  await assertCompleteAudio(candidate);
  await assertCopiedMedia(sourceClassroom, candidate, changedSpeechIds);
  // The common validator covers visual cues; whiteboard cues also retain exact text anchors.
  for (const scene of candidate.scenes) for (const action of scene.actions ?? []) {
    if (!isWhiteboardAction(action) || !action.speechId || !changedSpeechIds.has(action.speechId)) continue;
    const speech = scene.actions?.find((item): item is SpeechAction => item.type === 'speech' && item.id === action.speechId);
    const anchor = speech?.speechAlignment?.status === 'aligned' && action.speechAnchor
      ? resolveAlignedSpeechCueAnchor(speech.text, speech.speechAlignment.spans, action.speechAnchor) : null;
    if (!anchor || action.speechOffsetMs !== anchor.startMs) fail('白板动作必须对齐修订讲稿的实际音频锚点。');
  }
  const publish = async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pbl-template:${input.courseId}`}, 0))`;
    await tx.$queryRaw`SELECT "id" FROM "ClassroomTemplate" WHERE "id" = ${input.courseId} FOR UPDATE`;
    for (const id of [sourceClassroom.id, candidate.id].sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`classroom-file:${id}`}, 0))`;
    const template = await tx.classroomTemplate.findUnique({ where: { id: input.courseId }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    if (!template || ['DELETED', 'ARCHIVED'].includes(template.status.toUpperCase())) throw new PlatformError('NOT_FOUND', '可修订课程不存在。', 404);
    const source = template.versions[0];
    if (!source || source.id !== input.sourceVersionId || source.status.toUpperCase() !== 'PUBLISHED'
      || template.updatedAt.getTime() !== Date.parse(input.expectedCourseUpdatedAt) || hashJson(source.snapshot) !== input.sourceSnapshotFingerprint) throw new PlatformError('VERSION_CONFLICT', '来源课程版本已改变。', 409);
    const design = decodePblTemplate(source.snapshot);
    if (!design || (design.aiLearningClassroomId || design.content._openmaicClassroomId) !== sourceClassroom.id) throw new PlatformError('VERSION_CONFLICT', '来源课堂绑定已改变。', 409);
    if (hashJson(await readClassroom(sourceClassroom.id)) !== hashJson(sourceClassroom)) throw new PlatformError('CLASSROOM_CONFLICT', '来源课堂已改变。', 409);
    if (hashJson(await readClassroom(candidate.id)) !== hashJson(candidate)) throw new PlatformError('CANDIDATE_CONFLICT', '候选课堂未完整保存或已改变。', 409);
    const expectedSnapshot = applyCourseWordingPatches(source.snapshot as unknown as PblTemplateSnapshot, 'snapshot', input.patches);
    expectedSnapshot.design.aiLearningClassroomId = candidate.id;
    expectedSnapshot.design.content._openmaicClassroomId = candidate.id;
    same(snapshotProjection(input.snapshot), rehome(snapshotProjection(expectedSnapshot), sourceClassroom.id, candidate.id), '课程快照存在精确补丁范围外的变化。');
    assertCurrentManuscript(input.snapshot, candidate);
    const originalCourse = createPblTemplateCourse(input.courseId, design);
    const review = originalCourse.content.teacherReview;
    if (!review || !isAuthenticTeacherReview(review)
      || (review.teacherId !== template.ownerId && !await isActiveAdministrator(review.teacherId, tx))
      || (computeCourseQualitySignature({ ...originalCourse, id: review.courseId }, sourceClassroom) !== review.signature
        && !hasAuthenticCourseAudioPublication(originalCourse, sourceClassroom, review.teacherId)
        && !hasAuthenticCourseWordingPublication(originalCourse, sourceClassroom, review.teacherId))) throw new PlatformError('TEACHER_REVIEW_REQUIRED', '来源缺少与当前版本对应的真实审核证据。', 409);
    const snapshot = structuredClone(input.snapshot);
    if (snapshot.design.content.courseMindMap) snapshot.design.content.courseMindMap = resolveCourseMindMapBindings(snapshot.design.content.courseMindMap, candidate.scenes);
    snapshot.design.content.teachingRevisionState = {
      schemaVersion: 1, baseClassroomRevision: sourceClassroom.revision ?? 1, classroomRevision: candidate.revision ?? 1,
      changeType: 'mixed', affectedSceneIds: [...affectedSceneIds], invalidated: [], updatedAt: new Date().toISOString(),
      ...(design.content.teachingRevisionState?.audioPublication ? { audioPublication: design.content.teachingRevisionState.audioPublication } : {}),
    };
    const nextCourse = createPblTemplateCourse(input.courseId, snapshot.design);
    snapshot.design.content.teachingRevisionState.wordingPublication = signCourseWordingPublication({
      schemaVersion: 1, kind: 'course-wording-publication', courseId: input.courseId, teacherId: review.teacherId, teacherReviewSeal: review.seal,
      sourceVersionId: source.id, sourceClassroomId: sourceClassroom.id, sourceSnapshotFingerprint: input.sourceSnapshotFingerprint,
      sourceClassroomFingerprint: hashJson(sourceClassroom), classroomId: candidate.id, classroomFingerprint: hashJson(candidate),
      snapshotFingerprint: wordingPublicationSnapshotFingerprint(nextCourse), signature: computeCourseQualitySignature({ ...nextCourse, id: review.courseId }, candidate),
      authorization: input.authorization.trim(), sourceRevisionIds: input.sourceRevisionIds ?? [], patches: structuredClone(input.patches),
      regeneratedSpeechIds: [...changedSpeechIds], publishedAt: new Date().toISOString(),
    });
    const version = source.version + 1;
    const created = await tx.classroomTemplateVersion.create({ data: { templateId: input.courseId, version, status: 'PUBLISHED',
      snapshot: snapshot as unknown as Prisma.InputJsonValue, ...(source.mediaRefs ? { mediaRefs: source.mediaRefs as Prisma.InputJsonValue } : {}) } });
    const updatedAt = new Date(Math.max(Date.now(), template.updatedAt.getTime() + 1));
    await tx.classroomTemplate.update({ where: { id: input.courseId }, data: { updatedAt } });
    return { version, versionId: created.id, classroomId: candidate.id, courseVersion: updatedAt.getTime() };
  };
  return db === prisma ? runMutationTransaction(publish) : db.$transaction(publish, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5000, timeout: 10_000 });
}
