import type { Course, Student } from "@/lib/session/types";

export type EarlyProjectAccess = NonNullable<Course["earlyProjectAccess"]>;
export type EarlyProjectEntry = NonNullable<Student["earlyProjectEntry"]>;
export type EarlyProjectScene = { id: string; outlineId?: string; type?: string };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function timestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
export function normalizeEarlyProjectAccess(value: unknown, fallbackWindowId = ""): EarlyProjectAccess {
  const access = record(value);
  return { enabled: access.enabled === true,
    windowId: typeof access.windowId === "string" && access.windowId ? access.windowId : fallbackWindowId,
    ...(timestamp(access.lockedAt) ? { lockedAt: access.lockedAt } : {}) };
}
export function normalizeEarlyProjectEntry(value: unknown): EarlyProjectEntry | undefined {
  const entry = record(value);
  return typeof entry.windowId === "string" && entry.windowId && typeof entry.classroomId === "string"
    && entry.classroomId && timestamp(entry.enteredAt)
    ? { windowId: entry.windowId, classroomId: entry.classroomId, enteredAt: entry.enteredAt } : undefined;
}
export function getEarlyProjectAccess(course: Pick<Course, "id" | "earlyProjectAccess">): EarlyProjectAccess {
  return normalizeEarlyProjectAccess(course.earlyProjectAccess, `${course.id}:initial`);
}
export function earlyProjectClassroomId(course: Pick<Course, "aiLearningClassroomId" | "content">): string | undefined {
  return course.aiLearningClassroomId || course.content?._openmaicClassroomId;
}
export function isEarlyProjectWindow(course: Pick<Course, "status" | "stages" | "currentStageIndex">): boolean {
  return course.status === "teaching" && course.stages[course.currentStageIndex]?.key === "ai-learning"
    && course.stages[course.currentStageIndex + 1]?.key === "make";
}
export function getStudentEarlyProjectEntry(course: Course, studentId: string): EarlyProjectEntry | undefined {
  const access = getEarlyProjectAccess(course);
  const entry = normalizeEarlyProjectEntry(course.students?.find(student => student.id === studentId)?.earlyProjectEntry);
  return isEarlyProjectWindow(course) && access.enabled && entry?.windowId === access.windowId
    && entry.classroomId === earlyProjectClassroomId(course) ? entry : undefined;
}
/** The classroom's index remains the authority for projection and formal timing. */
export function getStudentStageIndex(course: Course, studentId: string): number {
  return getStudentEarlyProjectEntry(course, studentId) ? course.currentStageIndex + 1 : course.currentStageIndex;
}
export function canStudentAccessStage(course: Course, studentId: string, stageKey: string): boolean {
  return course.stages[getStudentStageIndex(course, studentId)]?.key === stageKey;
}
/** A UI-only projection for existing practice panels; never persist this object. */
export function getStudentPracticeCourse(course: Course, studentId: string): Course {
  const index = getStudentStageIndex(course, studentId);
  return index === course.currentStageIndex ? course : { ...course, currentStageIndex: index };
}

/** UI can use saved totals; admission always supplies the actual main-classroom scenes. */
export function getEarlyProjectEligibility(course: Course, studentId: string, scenes?: readonly EarlyProjectScene[]): { eligible: boolean; reason?: string } {
  const denied = (reason: string) => ({ eligible: false, reason });
  if (!isEarlyProjectWindow(course)) return denied("当前阶段不支持提前进入项目实践");
  if (!course.students.some(student => student.id === studentId)) return denied("尚未加入当前课堂");
  const classroomId = earlyProjectClassroomId(course);
  const progress = course.aiLearningProgress?.[studentId];
  if (!classroomId || !progress || progress.classroomId !== classroomId || progress.studentId !== studentId
    || progress.completionModelVersion !== 2) return denied("请先完成全部知识学习并保存学习进度");
  const completed = new Set(progress.completedScenes);
  const allCompleted = scenes ? scenes.length > 0 && scenes.every(scene => completed.has(scene.id))
    : Number.isSafeInteger(progress.totalScenes) && progress.totalScenes > 0 && completed.size === progress.totalScenes;
  if (!allCompleted) return denied("请先完成全部知识学习并保存学习进度");
  const attempts = progress.knowledgeLectureAttempts ?? [];
  const submitted = (outlineId: string, sectionId?: string, sceneId?: string) => attempts.some(attempt =>
    timestamp(attempt.submittedAt) && attempt.quizOutlineId === outlineId
    && (!sectionId || attempt.sectionId === sectionId) && (!sceneId || attempt.runtimeSceneId === sceneId));
  if ((course.content.knowledgeLectureSections ?? []).some(section => section.quizOutlineId && !submitted(section.quizOutlineId, section.id))
    || scenes?.some(scene => scene.type === "quiz" && !submitted(scene.outlineId?.trim() || scene.id, undefined, scene.id))) {
    return denied("请先提交并保存每节小测，无需等待批阅或达到分数要求");
  }
  return { eligible: true };
}
