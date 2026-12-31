import type { Course, Stage } from "@/lib/session/types";
import { summarizeAiLearningClass } from "./ai-learning-summary";
import { normalizePblCourseConfig } from "@/lib/pbl-course-config";

export type StageGateItem = {
  code: string;
  message: string;
  targetIds: string[];
};

export type StageGateResult = {
  canAdvance: boolean;
  stage: Stage;
  blockers: StageGateItem[];
  warnings: StageGateItem[];
  completed: string[];
};

export function evaluateStageGate(course: Course, stageIndex = course.currentStageIndex): StageGateResult {
  const stage = course.stages[stageIndex] ?? course.stages[0];
  const blockers: StageGateItem[] = [];
  const warnings: StageGateItem[] = [];
  const completed: string[] = [];

  if (stage.key === "make") {
    const makeArtifactMode = normalizePblCourseConfig(course.pblConfig).makeArtifactMode;
    const studentsWithoutArtifact = course.students
      .filter((student) => makeArtifactMode === "other"
        ? !(course.projectPdfVersions ?? []).some((version) =>
            version.stageKey === "make"
            && version.studentId === student.id
            && version.status === "submitted")
        : !(course.submissions ?? []).some((submission) =>
            submission.stageKey === "make"
            && submission.studentId === student.id
            && (submission.type === "document" || submission.type === "code")
            && submission.content.trim().length > 0))
      .map((student) => student.id);
    if (studentsWithoutArtifact.length) {
      blockers.push({
        code: "collaboration-artifact",
        message: makeArtifactMode === "other"
          ? `${studentsWithoutArtifact.length} 名学生尚未上传本地成果文件`
          : `${studentsWithoutArtifact.length} 名学生尚未保存文档或代码项目产物`,
        targetIds: studentsWithoutArtifact,
      });
    } else if (course.students.length) {
      completed.push(makeArtifactMode === "other" ? "所有学生均已上传本地成果文件" : "所有学生均已保存项目实践产物");
    } else {
      warnings.push({
        code: "participants",
        message: "当前尚无学生进入课堂",
        targetIds: [],
      });
    }
    return { canAdvance: blockers.length === 0, stage, blockers, warnings, completed };
  }

  if (stage.key !== "ai-learning") {
    const resourceCount = (course.resources ?? []).filter((resource) =>
      resource.stageKey === stage.key
      || (stage.key === "launch" && !resource.stageKey)).length;
    if (resourceCount) completed.push(`本阶段已准备 ${resourceCount} 份授课资源`);
    else warnings.push({
      code: "stage-resources",
      message: "本阶段尚未上传授课资源，可继续切换阶段",
      targetIds: [course.id],
    });
    return { canAdvance: true, stage, blockers, warnings, completed };
  }

  const hasAiContent = Boolean(
    course.aiLearningClassroomId
    || course.content._openmaicClassroomId
    || course.content._openmaicSceneOutlines?.length,
  );
  if (!hasAiContent) {
    blockers.push({
      code: "ai-content",
      message: "知识讲授内容尚未生成或关联",
      targetIds: [course.id],
    });
  } else {
    completed.push("知识讲授内容可用");
  }
  // Use the same participants, current classroom and credited scenes as the dashboard.
  const unmet: string[] = [];
  const counts = { 未开始: 0, 记录待核实: 0, 学习中: 0, 已完成但目标待核实: 0 };
  for (const { student, preciseProgress, hasEvidence } of summarizeAiLearningClass(course)) {
    const entry = course.aiLearningProgress?.[student.id];
    if (preciseProgress === undefined) counts.记录待核实++;
    else if (preciseProgress === 0 && !hasEvidence) counts.未开始++;
    else if (preciseProgress < 100) counts.学习中++;
    else if (entry?.unmetGoals?.length || entry?.masteryLevel === "not-started") counts.已完成但目标待核实++;
    else continue;
    unmet.push(student.id);
  }
  if (unmet.length) {
    warnings.push({
      code: "unmet-goals",
      message: `${unmet.length} 名学生需要关注（${Object.entries(counts).filter(([, count]) => count).map(([label, count]) => `${label} ${count} 人`).join("、")}）`,
      targetIds: unmet,
    });
  }

  return { canAdvance: blockers.length === 0, stage, blockers, warnings, completed };
}
