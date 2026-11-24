import { createHash } from 'node:crypto';
import type { AuthClaims } from '@/lib/auth/session';
import { isTeacherRole } from '@/lib/auth/roles';
import { prisma } from '@/lib/db/client';
import { canAccessLegacyCourse, getPlatformUser, type PlatformDb } from '@/lib/platform/access';
import { decodePblTemplate } from '@/lib/platform/pbl-template';
import { PlatformError } from '@/lib/platform/repository';
import { findCourseGenerationPreviewCourseId, loadCourseGenerationPreviewClassroom } from '@/lib/course-generation/generation-preview';
import { isValidClassroomId, readClassroom } from '@openmaic/lib/server/classroom-storage';
import { selectStudentLearningScenes } from '@openmaic/lib/pbl/scene-routing';
import type { QuizQuestion, Scene } from '@openmaic/lib/types/stage';
import { lectureChatPageLocation, lectureChatPageText, type LectureChatContext } from './lecture-chat-context';
import type { LectureChatPage, LectureChatPosition } from './lecture-chat-types';
import { knowledgeTutorEvidence } from './knowledge-tutor-evidence';

/** Teacher previews use authored content and the teacher's own identity, never a learner's workspace. */
export async function loadTeacherPreviewPage(courseId: string, claims: AuthClaims, page: LectureChatPage, db: PlatformDb = prisma) {
  if (!isTeacherRole(claims.role) || !claims.sub) throw new PlatformError('FORBIDDEN', '需要教师身份', 403);
  if (!courseId || !isValidClassroomId(page.classroomId) || !page.sceneId.trim()) {
    throw new PlatformError('INVALID_REQUEST', '课堂或页面标识无效', 400);
  }
  const user = await getPlatformUser(claims, db);
  if (!user || user.sessionVersion !== claims.sv) throw new PlatformError('UNAUTHORIZED', '登录状态已变化，请重新登录。', 401);
  if (!await canAccessLegacyCourse(claims, courseId, 'read', db)) {
    throw new PlatformError('FORBIDDEN', '无权预览该课程', 403);
  }
  const template = await db.classroomTemplate.findUnique({ where: { id: courseId },
    select: { versions: { orderBy: { version: 'desc' }, take: 1, select: { id: true, snapshot: true } } } });
  const version = template?.versions[0] ?? (await db.classroomInstance.findUnique({ where: { id: courseId },
    select: { templateVersion: { select: { id: true, snapshot: true } } } }))?.templateVersion;
  const design = version && decodePblTemplate(version.snapshot);
  if (!version || !design) throw new PlatformError('COURSE_VERSION_UNAVAILABLE', '课程预览版本不可用', 409);
  const content = design.content;
  const classroomIds = new Set([
    design.aiLearningClassroomId, content._openmaicClassroomId,
    ...(content.adaptiveLearningPlan?.branches ?? []).flatMap(branch =>
      branch.enabled !== false && branch.status === 'teacher-confirmed' && branch.preparedResource?.status === 'ready'
        ? [branch.preparedResource.classroomId] : []),
    ...(content.designWorkspaceRevision?.candidateUpdates ?? []).map(candidate => candidate.classroomId),
  ].filter((id): id is string => Boolean(id)));
  const generationCourseId = await findCourseGenerationPreviewCourseId(page.classroomId);
  if (!classroomIds.has(page.classroomId) && generationCourseId !== courseId) {
    throw new PlatformError('FORBIDDEN_PAGE', '该页面不属于当前课程', 403);
  }
  const classroom = generationCourseId === courseId
    ? await loadCourseGenerationPreviewClassroom(page.classroomId) : await readClassroom(page.classroomId);
  const scenes = classroom ? selectStudentLearningScenes(classroom.scenes) : [];
  const scene = scenes.find(item => item.id === page.sceneId);
  if (!scene) throw new PlatformError('SCENE_NOT_FOUND', '该页面不属于当前课程', 404);
  return { content, scene, scenes, templateVersionId: version.id, sessionVersion: user.sessionVersion, teacherId: user.id };
}

function previewPageText(scene: Scene, selectedQuestion?: QuizQuestion): string {
  if (scene.content.type === 'quiz') return (selectedQuestion ? [selectedQuestion] : scene.content.questions).map(question => JSON.stringify({
    question: question.question, options: question.options, matchingPairs: question.matchingPairs,
    answer: question.answer, referenceAnswer: question.referenceAnswer, analysis: question.analysis,
  })).join('\n');
  return lectureChatPageText(scene);
}

export async function loadTeacherPreviewLectureChatContext(courseId: string, claims: AuthClaims,
  page: LectureChatPage & { teacherPreviewQuestionId?: string; message?: string }, position: LectureChatPosition, db: PlatformDb = prisma): Promise<LectureChatContext> {
  const { content, scene, scenes, templateVersionId, sessionVersion, teacherId } = await loadTeacherPreviewPage(courseId, claims, page, db);
  const actions = scene.actions ?? [];
  if (!Number.isSafeInteger(position.actionIndex) || position.actionIndex < 0 || position.actionIndex > actions.length
    || (position.mediaTimeMs !== undefined && (!Number.isSafeInteger(position.mediaTimeMs) || position.mediaTimeMs < 0))) {
    throw new PlatformError('INVALID_POSITION', '讲解位置已变化，请重新提问', 409);
  }
  if (!['slide', 'interactive', 'quiz'].includes(scene.content.type)) {
    throw new PlatformError('LECTURE_CHAT_UNAVAILABLE', '该页面暂不支持随课答疑', 409);
  }
  const question = page.teacherPreviewQuestionId && scene.content.type === 'quiz'
    ? scene.content.questions.find(item => item.id === page.teacherPreviewQuestionId) : undefined;
  if (page.teacherPreviewQuestionId && !question) {
    throw new PlatformError('QUESTION_CONTEXT_NOT_FOUND', '该题目不属于当前测验', 404);
  }
  const outline = content._openmaicSceneOutlines?.find(item => item.id === (scene.outlineId || scene.id));
  const knowledgePointIds = [...new Set(scene.knowledgePointIds ?? outline?.knowledgePointIds ?? [])];
  const teachingUnitIds = [...new Set(scene.teachingUnitIds ?? outline?.teachingUnitIds ?? [])];
  const knowledgePointNames = (content.knowledgePoints ?? []).filter(point => knowledgePointIds.includes(point.id)).map(point => point.name);
  // Draft versions are updated in place. Protect the adopted source as well as
  // the visible page when a response is retained or replayed after teacher edits.
  const sourceScope = { evidence: knowledgeTutorEvidence(content, knowledgePointIds, teachingUnitIds),
    selections: content.textbookSelections ?? content.courseEvidence?.selections ?? [], knowledgePointNames };
  const speeches = actions.flatMap((action, index) => action.type === 'speech' ? [{ index, text: action.text }] : []);
  const currentSpeech = speeches.find(item => item.index === position.actionIndex)
    ?? [...speeches].reverse().find(item => item.index < position.actionIndex);
  return { courseId, studentId: teacherId, participationId: null, offeringId: null, templateVersionId, sessionVersion,
    teacherPreview: true, classroomId: page.classroomId, sceneId: scene.id, pageTitle: scene.title, position: { ...position },
    pageLocation: lectureChatPageLocation(scenes, scene, position, page.message),
    sceneFingerprint: createHash('sha256').update(JSON.stringify({ templateVersionId, classroomId: page.classroomId, scene, sourceScope,
      ...(question ? { teacherPreviewQuestionId: question.id } : {}) })).digest('hex'),
    writable: true, blockedByQuiz: false, knowledgePointIds, teachingUnitIds,
    knowledgePointNames,
    pageText: previewPageText(scene, question || undefined), narration: speeches.map(item => item.text).join('\n'),
    currentSpeech: currentSpeech?.text ?? '', content, slideScene: scene };
}
