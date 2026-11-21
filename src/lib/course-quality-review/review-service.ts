import { createHmac, timingSafeEqual } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import type { Course } from '@/lib/session/types';
import { getCourse, updateCourse } from '@/lib/session/server-store';
import { isValidClassroomId, readClassroom, type PersistedClassroomData } from '@/lib/openmaic/server/classroom-storage';
import { getNewSystemCourseReadiness } from '@/lib/classroom/new-system-course';
import { auditCourseGeneratedResources, type CourseResourceIssue } from '@/lib/course-generation/resource-audit-server';
import { computeCourseQualitySignature } from './signature';
import { hasAuthenticCourseAudioPublication } from './audio-publication';
import { hasAuthenticCourseWordingPublication } from './wording-publication';
import { collectCourseStructureIssues } from './semantic-review';
import { COURSE_QUALITY_REVIEW_POLICY_VERSION, type CourseQualityIssue, type CourseQualityReport } from './types';
import { COURSE_RENDER_REVIEW_POLICY_VERSION, hasFirstPassCourseDelivery, isAdvisoryCourseReadinessCheck, isTechnicalCourseResourceIssue, unresolvedHardIssues, type CourseRenderPageReview, type CourseRenderReview, type CourseTeacherReview, type FirstPassCourseDelivery } from './teacher-review';
import { activeCourseResourcePackage } from '@/lib/course-design/preparation-source';
import { resourcePackageDraftIssues } from '@/lib/resource-package/types';
import { isActiveAdministrator } from '@/lib/platform/access';

export class CourseReviewError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 409) { super(message); }
}

export function requiresCourseTeacherReview(course: Pick<Course, 'content' | 'aiLearningClassroomId'>): boolean {
  if (hasFirstPassCourseDelivery(course)) return false;
  if (course.content.stagePlan?.stageMode === 'explicit'
    && !course.content.stagePlan.stages.some((stage) => stage.key === 'ai-learning')) return false;
  return course.content.qualityReviewRequired === true
    || Number(activeCourseResourcePackage(course)?.schemaVersion ?? 0) >= 2
    || Number(course.content.stagePlan?.schemaVersion ?? 0) >= 2;
}

function firstPassDeliverySeal(delivery: Omit<FirstPassCourseDelivery, 'seal'>): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseReviewError('DELIVERY_SIGNING_UNAVAILABLE', '首稿交付暂不可用，请检查服务认证配置。', 503);
  return createHmac('sha256', secret).update(JSON.stringify(['course-first-pass-delivery-v1',
    delivery.courseId, delivery.classroomId, delivery.signature])).digest('hex');
}

export function signFirstPassCourseDelivery(course: Course, classroom: PersistedClassroomData): FirstPassCourseDelivery {
  const delivery = { courseId: course.id, classroomId: classroom.id, signature: computeCourseQualitySignature(course, classroom) };
  return { ...delivery, seal: firstPassDeliverySeal(delivery) };
}

function confirmationSeal(review: Omit<CourseTeacherReview, 'seal'>): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new CourseReviewError('REVIEW_SIGNING_UNAVAILABLE', '教师确认暂时无法保存，请检查服务认证配置。', 503);
  return createHmac('sha256', secret).update(JSON.stringify(['course-teacher-review-v1', review.courseId, review.classroomId, review.signature, review.teacherId, review.confirmedAt, [...review.acceptedIssueIds].sort(), Boolean(review.manualContentReview)])).digest('hex');
}

export function isAuthenticTeacherReview(review: CourseTeacherReview): boolean {
  if (typeof review.seal !== 'string' || !/^[a-f0-9]{64}$/.test(review.seal) || !Array.isArray(review.acceptedIssueIds)) return false;
  try { return timingSafeEqual(Buffer.from(review.seal, 'hex'), Buffer.from(confirmationSeal(review), 'hex')); }
  catch { return false; }
}

export async function loadCourseReviewContext(courseId: string) {
  const course = await getCourse(courseId);
  if (!course) throw new CourseReviewError('NOT_FOUND', '课程不存在。', 404);
  const classroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  if (!classroomId || !isValidClassroomId(classroomId)) throw new CourseReviewError('CLASSROOM_NOT_READY', '课堂草稿尚未生成。');
  const classroom = await readClassroom(classroomId);
  if (!classroom || !classroom.scenes.length) throw new CourseReviewError('CLASSROOM_NOT_READY', '课堂草稿不存在或没有已生成页面。');
  return { course, classroom, signature: computeCourseQualitySignature(course, classroom) };
}

export function renderableSceneIds(classroom: PersistedClassroomData): string[] {
  return classroom.scenes.filter((scene) => scene.type === 'slide' && scene.content.type === 'slide').map((scene) => scene.id);
}

export function freshQualityReport(course: Course, signature: string): CourseQualityReport | undefined {
  const report = course.content.qualityReview;
  const generationRun = course.content.classroomGenerationRun;
  const scopeKind = generationRun?.scope === 'test-lesson' ? 'test-lesson' : 'full-course';
  const checkedOutlineIds = generationRun?.testLesson?.sceneOutlineIds ?? generationRun?.generatedOutlineIds ?? [];
  return report?.signature === signature
    && report.reviewPolicyVersion === COURSE_QUALITY_REVIEW_POLICY_VERSION
    && Boolean(report.runId)
    && report.reviewScope?.kind === scopeKind
    && (scopeKind !== 'test-lesson' || report.reviewScope?.checkedSectionId === generationRun?.testLesson?.sectionId)
    && (scopeKind !== 'test-lesson' || JSON.stringify(report.reviewScope?.checkedOutlineIds) === JSON.stringify(checkedOutlineIds))
    ? report
    : undefined;
}

export function freshRenderReview(course: Course, signature: string): CourseRenderReview | undefined {
  const report = course.content.renderReview;
  return report?.signature === signature && report.reviewPolicyVersion === COURSE_RENDER_REVIEW_POLICY_VERSION && Boolean(report.runId)
    ? report : undefined;
}

export async function startCourseRenderReview(courseId: string, signature: string, mode: 'check' | 'retry' = 'check'): Promise<CourseRenderReview> {
  const context = await loadCourseReviewContext(courseId);
  if (context.signature !== signature) throw new CourseReviewError('REVIEW_STALE', '课程已经修改，请按最新版本重新检查。');
  const ids = renderableSceneIds(context.classroom);
  let report: CourseRenderReview | undefined;
  await updateCourse(courseId, (current) => {
    if (computeCourseQualitySignature(current, context.classroom) !== signature) throw new CourseReviewError('REVIEW_STALE', '课程已经修改，请重新检查。');
    const previous = mode === 'retry' ? freshRenderReview(current, signature) : undefined;
    const pages = previous?.pages.filter((page) => ids.includes(page.sceneId) && page.status === 'completed') ?? [];
    report = { schemaVersion: 1, reviewPolicyVersion: COURSE_RENDER_REVIEW_POLICY_VERSION, runId: randomUUID(), signature,
      classroomId: context.classroom.id, status: ids.every((id) => pages.some((page) => page.sceneId === id)) ? 'completed' : 'pending',
      pages, updatedAt: new Date().toISOString() };
    return { ...current, content: { ...current.content, renderReview: report } };
  });
  return report!;
}

export async function saveCourseRenderPage(courseId: string, signature: string, runId: string, page: CourseRenderPageReview) {
  const context = await loadCourseReviewContext(courseId);
  if (context.signature !== signature) throw new CourseReviewError('REVIEW_STALE', '课程已经修改，请按最新版本重新检查。');
  const ids = renderableSceneIds(context.classroom);
  if (!ids.includes(page.sceneId)) throw new CourseReviewError('INVALID_SCENE', '页面不属于当前课堂。', 400);
  await updateCourse(courseId, (current) => {
    if (computeCourseQualitySignature(current, context.classroom) !== signature) throw new CourseReviewError('REVIEW_STALE', '课程已经修改，请重新检查。');
    const active = freshRenderReview(current, signature);
    if (!active || active.runId !== runId) throw new CourseReviewError('RENDER_BATCH_STALE', '页面检查已开始新一轮，请按当前批次重新检查。');
    const previous = active.pages;
    const pages = [...previous.filter((item) => item.sceneId !== page.sceneId && ids.includes(item.sceneId)), page];
    return { ...current, content: { ...current.content,
      renderReview: { ...active,
        status: ids.every((id) => pages.some((item) => item.sceneId === id && item.status === 'completed')) ? 'completed' : 'running',
        pages, updatedAt: new Date().toISOString() } } };
  });
}

export async function confirmCourseTeacherReview(courseId: string, teacherId: string, signature: string, acceptedIssueIds: string[], acknowledgeFailedCheck = false, publish = false) {
  const { course, classroom, signature: actual } = await loadCourseReviewContext(courseId);
  if (actual !== signature) throw new CourseReviewError('REVIEW_STALE', '课程已经修改，请重新核对后确认。');
  if (course.content.classroomGenerationRun?.scope === 'test-lesson') {
    throw new CourseReviewError('TEST_LESSON_NOT_PUBLISHABLE', '当前是正式链路生成的单节测试样本，请生成完整课程后再终审发布。');
  }
  if (classroom.assetGeneration?.status === 'running') throw new CourseReviewError('ASSETS_RUNNING', '课堂资源仍在生成，请完成后再确认。');
  const readiness = getNewSystemCourseReadiness(course).filter((check) => check.id !== 'teacher-review' && !check.ok);
  const technicalReadiness = readiness.filter((check) => !isAdvisoryCourseReadinessCheck(check.id));
  if (technicalReadiness.length) throw new CourseReviewError('COURSE_NOT_READY', technicalReadiness.map((check) => check.message).join('\n'));
  const diagnostics: CourseQualityIssue[] = readiness.filter((check) => !technicalReadiness.includes(check))
    .map((check) => ({ id: `readiness:${check.id}`, origin: 'structure', severity: 'error', blocking: false,
      title: check.label, evidence: check.message, suggestion: '按实际课程内容核对；诊断保留，不中断教师确认。' }));
  if (publish) {
    const resources = await auditCourseGeneratedResources(courseId, { course, classroom });
    if (resources.issues.some(isTechnicalCourseResourceIssue)) throw new CourseReviewError('RESOURCES_NOT_READY', '部分教学资源尚未就绪，请在预览页补齐后发布。');
    diagnostics.push(...resources.issues.map(resourceQualityDiagnostic));
  }
  const quality = freshQualityReport(course, signature);
  const structure = collectCourseStructureIssues(course, classroom.scenes, { includePresentation: false });
  const hard = unresolvedHardIssues(structure.filter(isTechnicalStructureIssue));
  if (hard.length) throw new CourseReviewError('COURSE_HARD_ERRORS', hard.map((issue) => issue.title).join('；'));
  diagnostics.push(...structure.filter((issue) => !isTechnicalStructureIssue(issue))
    .map((issue) => ({ ...issue, blocking: false })));
  const render = freshRenderReview(course, signature);
  const issues = [...(quality?.issues ?? []), ...(render?.pages.flatMap((page) => page.issues) ?? []), ...diagnostics];
  const accepted = new Set(acceptedIssueIds);
  const unsigned: Omit<CourseTeacherReview, 'seal'> = { schemaVersion: 1, courseId, classroomId: classroom.id,
    signature, teacherId, manualContentReview: quality?.status !== 'completed' || acknowledgeFailedCheck, confirmedAt: new Date().toISOString(), acceptedIssueIds: [...accepted].filter((id) => issues.some((issue) => issue.id === id)).sort() };
  const teacherReview = { ...unsigned, seal: confirmationSeal(unsigned) };
  await updateCourse(courseId, (current) => {
    if (computeCourseQualitySignature(current, classroom) !== signature) throw new CourseReviewError('REVIEW_STALE', '课程已经修改，请重新核对后确认。');
    return { ...current, ...(publish ? { status: 'ready' as const } : {}), content: { ...current.content, teacherReview,
      ...(diagnostics.length ? { qualityReview: confirmationDiagnosticReport(current, classroom, signature, diagnostics) } : {}),
    } };
  });
  return teacherReview;
}

/** Used by publication AND new session creation; old courses do not acquire a new gate. */
export async function assertCourseTeacherReview(course: Course, teacherId?: string): Promise<void> {
  if (course.content.stagePlan?.stageMode === 'explicit'
    && !course.content.stagePlan.stages.some((stage) => stage.key === 'ai-learning')) {
    const resourcePackage = activeCourseResourcePackage(course);
    if (resourcePackage && (!resourcePackage.confirmedAt || !Number.isFinite(Date.parse(resourcePackage.confirmedAt))
      || resourcePackageDraftIssues(resourcePackage.draft).length)) {
      throw new CourseReviewError('COURSE_NOT_READY', '请先确认有效的资源包教学安排。');
    }
    const readiness = getNewSystemCourseReadiness(course).filter((check) => !check.ok);
    if (readiness.length) throw new CourseReviewError('COURSE_NOT_READY', readiness.map((check) => check.message).join('\n'));
    return;
  }
  if (hasFirstPassCourseDelivery(course)) {
    const delivery = course.content.classroomGenerationRun!.firstPassDelivery!;
    if (!timingSafeEqual(Buffer.from(delivery.seal, 'hex'), Buffer.from(firstPassDeliverySeal(delivery), 'hex'))) {
      throw new CourseReviewError('COURSE_NOT_READY', '课程首稿交付记录无法验证。');
    }
    const classroom = await readClassroom(delivery.classroomId);
    if (!classroom?.scenes.length || classroom.assetGeneration?.status === 'running'
      || computeCourseQualitySignature({ ...course, id: delivery.courseId }, classroom) !== delivery.signature) {
      throw new CourseReviewError('COURSE_NOT_READY', '已交付的课程或课堂资源发生变更。');
    }
    return;
  }
  if (course.content.classroomGenerationRun?.scope === 'test-lesson') {
    throw new CourseReviewError('TEST_LESSON_NOT_PUBLISHABLE', '单节测试样本不能用于正式授课，请先生成完整课程。');
  }
  if (!requiresCourseTeacherReview(course)) return;
  const review = course.content.teacherReview;
  if (!review || !isAuthenticTeacherReview(review) || (teacherId && review.teacherId !== teacherId
    && !await isActiveAdministrator(review.teacherId) && !await isActiveAdministrator(teacherId))) throw new CourseReviewError('TEACHER_REVIEW_REQUIRED', '请先在预览发布页面完成教师终审。');
  const classroomId = course.aiLearningClassroomId || course.content._openmaicClassroomId;
  if (!classroomId || !isValidClassroomId(classroomId)) throw new CourseReviewError('REVIEW_STALE', '课堂资源已变更，请重新进行教师终审。');
  const classroom = await readClassroom(classroomId);
  // A copied template may retain a valid review of exactly the same teaching
  // content. Its stamp keeps the original authoring course id in the hash.
  if (!classroom || !classroom.scenes.length) throw new CourseReviewError('REVIEW_STALE', '课程内容已变更，请重新进行教师终审。');
  const unchangedReview = classroomId === review.classroomId
    && computeCourseQualitySignature({ ...course, id: review.courseId }, classroom) === review.signature;
  if (!unchangedReview && !hasAuthenticCourseAudioPublication(course, classroom, review.teacherId)
    && !hasAuthenticCourseWordingPublication(course, classroom, review.teacherId)) {
    throw new CourseReviewError('REVIEW_STALE', '课程内容已变更，请重新进行教师终审。');
  }
  const hard = unresolvedHardIssues(collectCourseStructureIssues(course, classroom.scenes, { includePresentation: false })
    .filter(isTechnicalStructureIssue));
  if (hard.length) throw new CourseReviewError('COURSE_HARD_ERRORS', hard.map((issue) => issue.title).join('；'));
  const resources = await auditCourseGeneratedResources(course.id, { course, classroom });
  if (resources.issues.some(isTechnicalCourseResourceIssue)) {
    throw new CourseReviewError('RESOURCES_NOT_READY', '部分教学资源尚未就绪，请在预览页补齐后发布。');
  }
}

export function isTechnicalStructureIssue(issue: CourseQualityIssue): boolean {
  return ['课堂页面未生成', '讲授页面缺少实际讲稿'].includes(issue.title);
}

function resourceQualityDiagnostic(issue: CourseResourceIssue): CourseQualityIssue {
  return { id: issue.id, origin: 'structure', severity: 'error', blocking: false,
    title: issue.title, evidence: issue.detail, suggestion: '核对实际课程与资源要求；已生成内容保留，教师可以继续确认。' };
}

function confirmationDiagnosticReport(course: Course, classroom: PersistedClassroomData, signature: string,
  diagnostics: CourseQualityIssue[]): CourseQualityReport {
  const previous = freshQualityReport(course, signature);
  const issues = new Map((previous?.issues ?? []).map((issue) => [issue.id, issue]));
  for (const issue of diagnostics) issues.set(issue.id, issue);
  return { ...(previous ?? {
    schemaVersion: 1, reviewPolicyVersion: COURSE_QUALITY_REVIEW_POLICY_VERSION, runId: randomUUID(), signature,
    courseId: course.id, classroomId: classroom.id, classroomRevision: classroom.revision ?? 1,
    status: 'pending', reviewScope: { kind: 'full-course',
      checkedOutlineIds: course.content.classroomGenerationRun?.generatedOutlineIds ?? [], uncheckedOutlineCount: 0 },
  }), issues: [...issues.values()] };
}
