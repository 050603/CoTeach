import { isTeacherRole } from "@/lib/auth/roles";
import { reusedCourseContent, withoutPrivatePackageContent } from "@/lib/resource-package/privacy";
import type { AuthClaims } from "@/lib/auth/session";
import type { Course } from "@/lib/session/types";
import { isStudentVisibleAiInteractionEvent } from "@/lib/ai-collaboration/interaction-transcript";

export function scopeCourseForClaims(course: Course, claims: AuthClaims): Course {
  const stages = (course.stages ?? []).map((stage) =>
    stage.key === "ai-learning" && stage.label !== "知识讲授"
      ? { ...stage, label: "知识讲授" }
      : stage.key === "showcase" && stage.label === "成果汇报与评价" ? { ...stage, label: "成果汇报" } : stage,
  );
  const sharedContent = course.platformContext?.libraryReuse ? reusedCourseContent(course.content) : null;
  if (isTeacherRole(claims.role)) return { ...course, stages, ...(sharedContent ? { content: sharedContent } : {}) };
  const studentId = claims.sub ?? "";
  const groupIds = new Set(
    (course.groups ?? [])
      .filter((group) => group.members.some((member) => member.studentId === studentId))
      .map((group) => group.id),
  );
  const inScope = (student: string | undefined, group: string | undefined) =>
    student === studentId || (!!group && groupIds.has(group));

  return {
    ...course,
    experimentPosttestSummary: course.experimentPosttestSummary ? { ...course.experimentPosttestSummary, studentRows: course.experimentPosttestSummary.studentRows.filter((row) => row.studentId === studentId) } : undefined,
    content: sharedContent ?? withoutPrivatePackageContent(course.content),
    stages,
    aiLearningTimingByStudent: studentId && course.aiLearningTimingByStudent?.[studentId]
      ? { [studentId]: course.aiLearningTimingByStudent[studentId] }
      : {},
    aiLearningProgress: studentId && course.aiLearningProgress?.[studentId]
      ? { [studentId]: course.aiLearningProgress[studentId] }
      : {},
    students: course.students
      .filter((student) => student.id === studentId)
      .map((student) => ({ ...student })),
    submissions: (course.submissions ?? []).filter((item) =>
      inScope(item.studentId, item.groupId),
    ),
    projectDocumentVersions: (course.projectDocumentVersions ?? []).filter((item) =>
      item.studentId === studentId,
    ),
    projectPdfVersions: (course.projectPdfVersions ?? []).filter((item) =>
      item.studentId === studentId,
    ),
    showcasePresentations: (course.showcasePresentations ?? []).filter((item) =>
      (item.status === "active" && course.status === "teaching" && stages[course.currentStageIndex]?.key === "showcase") || item.studentId === studentId,
    ).map((item) => ({ ...item, reviewedBy: undefined, evaluationNote: undefined, evaluatedBy: undefined, evaluatedAt: undefined, rejectionReason: undefined })),
    aiInteractionEvents: (course.aiInteractionEvents ?? []).filter((item) =>
      item.studentId === studentId && isStudentVisibleAiInteractionEvent(item),
    ),
    feedback: (course.feedback ?? []).filter((item) =>
      item.targetType === "course" ||
      item.targetId === studentId ||
      groupIds.has(item.targetId),
    ),
    rubricScores: (course.rubricScores ?? []).filter((item) =>
      item.groupId ? groupIds.has(item.groupId) : false,
    ),
    reflections: (course.reflections ?? []).filter((item) => item.studentId === studentId),
    activityLog: [],
    groupAnnouncements: (course.groupAnnouncements ?? []).filter((item) =>
      groupIds.has(item.groupId),
    ),
    workPlan: (course.workPlan ?? []).filter((item) => groupIds.has(item.groupId)),
    whiteboard: (course.whiteboard ?? []).filter((item) => groupIds.has(item.groupId)),
    boards: (course.boards ?? []).filter((item) => groupIds.has(item.groupId)),
    uploads: (course.uploads ?? []).filter((item) => inScope(item.studentId, item.groupId)),
    teamContributions: (course.teamContributions ?? []).filter((item) =>
      groupIds.has(item.groupId),
    ),
    aiSupports: (course.aiSupports ?? []).filter((item) =>
      inScope(item.studentId, item.groupId),
    ),
    teacherInterventions: (course.teacherInterventions ?? []).filter((item) =>
      item.scope === "course" ||
      item.targetIds.includes(studentId) ||
      item.targetIds.some((id) => groupIds.has(id)),
    ),
    learningEvents: (course.learningEvents ?? []).filter((item) => item.studentId === studentId),
    companionThreads: (course.companionThreads ?? []).filter(
      (item) => item.studentId === studentId,
    ),
    companionTasks: (course.companionTasks ?? []).filter(
      (item) => item.studentId === studentId,
    ),
    companionConfirmations: (course.companionConfirmations ?? []).filter(
      (item) => item.studentId === studentId,
    ),
    companionProcessRecords: (course.companionProcessRecords ?? []).filter(
      (item) => item.studentId === studentId,
    ),
    learningSignals: (course.learningSignals ?? []).filter(
      (item) => item.studentId === studentId,
    ),
    classCommonIssues: [],
    teacherAgentDirectives: (course.teacherAgentDirectives ?? []).filter(
      (item) =>
        item.targetScope === "course" ||
        item.targetStudentIds.includes(studentId),
    ),
    offlineInterventions: [],
    dynamicFacilitationScaffolds: [],
  };
}
