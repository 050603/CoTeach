"use client";

import type { TeacherPresentationMode } from "@/lib/classroom/presentation";
import { StageTaskPresentation } from "./stage-task-presentation";
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Eye,
} from "lucide-react";
import { Avatar } from "@/components/dashboard-shell";
import { Card, Pill, ProgressBar } from "@/components/ui";
import type { Course, LearningEvent } from "@/lib/session/types";
import { AiLearningTeacherPreview } from "./ai-learning-preview";
import { StudentLearningDetail, type StudentLearningDetailTab } from "./student-learning-detail";
import { formatLearningContentReference } from "@/lib/learning-analytics/content-reference";
import { cn } from "@/lib/utils";
import { ClassInterventionPanel } from "./class-intervention-panel";
import { teacherOperationStyles as operationStyles } from "@/components/classroom/teacher-operation-details";
import { firstKnowledgeLectureAttempts, isCurrentAiLearningEntry } from "@/lib/knowledge-lecture";
import { knowledgeReviewCommonIssues } from "@/lib/classroom/knowledge-review";
import { StagePageHeader } from "@/components/classroom/classroom-ui";
import { ProcessEvaluationEntry } from "@/components/evaluation/process-evaluation-panel";
import type { TeacherStageFocus } from "@/lib/classroom/teacher-dashboard-metrics";
import { summarizeAiLearningStudent } from "@/lib/classroom/ai-learning-summary";

export { computeAiLearningProgress, preciseAiLearningProgress, summarizeAiLearningStudent } from "@/lib/classroom/ai-learning-summary";

export function deriveAiLearningClassMetrics(course: Course) {
  const summaries = course.students.map((student) => summarizeAiLearningStudent(course, student));
  const timedStudents = summaries.filter((summary) => summary.hasEvidence && summary.expectedDurationMs > 0);
  const averageVariance = timedStudents.length
    ? Math.round(timedStudents.reduce((sum, item) =>
        sum + ((item.effectiveDurationMs - item.expectedDurationMs) / item.expectedDurationMs) * 100, 0,
      ) / timedStudents.length)
    : undefined;
  const attempts = summaries.flatMap((summary) => {
    const entry = course.aiLearningProgress?.[summary.student.id];
    return entry && isCurrentAiLearningEntry(course, entry) ? firstKnowledgeLectureAttempts(entry) : [];
  });
  const objective = attempts.filter((attempt) => attempt.gradingSource === "server")
    .flatMap((attempt) => attempt.questions.filter((question) => question.gradingStatus === "graded" && question.correct !== null));
  const scored = summaries.filter((summary) => summary.scoreMax > 0);
  return {
    averageProgress: summaries.some((item) => item.preciseProgress !== undefined)
      ? Math.round(summaries.reduce((sum, item) => sum + (item.preciseProgress ?? 0), 0) / summaries.filter((item) => item.preciseProgress !== undefined).length)
      : undefined,
    averageSpeedText: averageVariance === undefined
      ? "暂无数据"
      : averageVariance === 0
        ? "与预期一致"
        : averageVariance < 0
          ? `比预期快 ${Math.abs(averageVariance)}%`
          : `比预期慢 ${averageVariance}%`,
    averageSpeedHelper: averageVariance === undefined
      ? "等待学生产生有效学习记录"
      : "按实际用时与课程预计用时比较",
    classAccuracy: objective.length ? Math.round(objective.filter((question) => question.correct === true).length / objective.length * 100) : undefined,
    classScoreRate: scored.length ? Math.round(scored.reduce((sum, summary) => sum + summary.scoreEarned, 0) / scored.reduce((sum, summary) => sum + summary.scoreMax, 0) * 100) : undefined,
    attemptCount: attempts.length,
    summaries,
  };
}

function minutes(ms: number): string {
  return ms < 60_000 ? "<1 分钟" : `${Math.round(ms / 60_000)} 分钟`;
}

function currentScene(events: LearningEvent[]): string {
  const latest = [...events].reverse().find((event) => event.sceneId);
  return latest ? formatLearningContentReference(latest.content, latest.metadata?.sceneTitle?.toString() || "当前学习内容") : "尚未开始";
}

export function AiLearningStudentDetails({
  active = true,
  course,
  onSelectStudent,
  focus,
  showHeading = true,
}: {
  active?: boolean;
  course: Course;
  onSelectStudent?: (id: string) => void;
  focus?: { studentId?: string; tab?: StudentLearningDetailTab; requestId?: number };
  showHeading?: boolean;
}) {
  const [selectedStudentId, setSelectedStudentId] = useState<string>();
  const [studentDetailTab, setStudentDetailTab] = useState<StudentLearningDetailTab>("trajectory");
  const [sortMetric, setSortMetric] = useState<"progress" | "accuracy">("progress");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const summaries = useMemo(
    () => course.students.map((student) => summarizeAiLearningStudent(course, student)),
    [course],
  );
  const sortedSummaries = useMemo(() => [...summaries].sort((left, right) => {
    const leftValue = sortMetric === "progress" ? left.progress : left.accuracy;
    const rightValue = sortMetric === "progress" ? right.progress : right.accuracy;
    if (leftValue === undefined && rightValue === undefined) return left.student.name.localeCompare(right.student.name, "zh-CN");
    if (leftValue === undefined) return 1;
    if (rightValue === undefined) return -1;
    const difference = leftValue - rightValue;
    return (sortDirection === "asc" ? difference : -difference) || left.student.name.localeCompare(right.student.name, "zh-CN");
  }), [sortDirection, sortMetric, summaries]);

  function openStudent(studentId: string, tab: StudentLearningDetailTab) {
    setStudentDetailTab(tab);
    setSelectedStudentId(studentId);
    onSelectStudent?.(studentId);
  }

  const focusedStudentId = focus?.studentId;
  const focusedTab = focus?.tab;
  const focusKey = JSON.stringify([focusedStudentId, focusedTab, focus?.requestId]);
  const [appliedFocusKey, setAppliedFocusKey] = useState("");
  // Reset local navigation only when the dashboard requests a different target.
  if (focusKey !== appliedFocusKey) {
    setAppliedFocusKey(focusKey);
    if (focusedStudentId && focusedTab) {
      setStudentDetailTab(focusedTab);
      setSelectedStudentId(focusedStudentId);
    }
  }
  useEffect(() => {
    if (active && focusedStudentId) onSelectStudent?.(focusedStudentId);
  }, [active, focusedStudentId, focusedTab, onSelectStudent]);

  return <>
      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-4 py-3">
          <div>
            {showHeading ? <h3 className="text-base font-bold">学生学习情况</h3> : null}
            <p className="mt-0.5 text-xs text-stone-500">点击头像或进度查看学习轨迹，点击答题数据查看逐题作答</p>
          </div>
          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor={`student-sort-${course.id}`}>学生排序指标</label>
            <select className="min-h-11 rounded-[8px] border border-stone-200 bg-white px-2.5 text-xs font-bold text-stone-700 outline-none focus:border-[var(--pbl-teacher)]" id={`student-sort-${course.id}`} onChange={(event) => setSortMetric(event.target.value as "progress" | "accuracy")} value={sortMetric}>
              <option value="progress">按学习进度</option>
              <option value="accuracy">按答题准确率</option>
            </select>
            <button aria-label={sortDirection === "asc" ? "当前正序，点击改为倒序" : "当前倒序，点击改为正序"} className="inline-flex min-h-11 items-center gap-1 rounded-[8px] border border-stone-200 bg-white px-2.5 text-xs font-bold text-stone-700 hover:border-[var(--pbl-teacher-border)]" onClick={() => setSortDirection((value) => value === "asc" ? "desc" : "asc")} type="button">
              {sortDirection === "asc" ? <ArrowUp size={14} /> : <ArrowDown size={14} />}{sortDirection === "asc" ? "正序" : "倒序"}
            </button>
          </div>
        </div>
        {summaries.length ? (
          <ul aria-label="学生状态总览" className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 bg-stone-50/60 p-3">
            {sortedSummaries.map((summary) => (
                <li className="min-w-0 rounded-[10px] border border-stone-200 bg-white p-3 shadow-sm transition hover:border-[var(--pbl-teacher-border)]" key={summary.student.id}>
                  <div className="flex items-center justify-between gap-2">
                    <button aria-label={`查看${summary.student.name}的学习轨迹`} className="flex min-w-0 items-center gap-2 rounded-[7px] text-left focus:outline-none focus:ring-2 focus:ring-[var(--pbl-teacher)]" onClick={() => openStudent(summary.student.id, "trajectory")} type="button">
                      <Avatar name={summary.student.name} size={32} />
                      <span className="min-w-0"><span className="block truncate text-sm font-bold text-stone-900">{summary.student.name}</span><span className="block truncate text-sm text-stone-400">{currentScene(summary.events)}</span></span>
                    </button>
                    <button aria-label={`查看${summary.student.name}的学习轨迹，当前进度${summary.progress}%`} className="shrink-0 rounded-md px-1.5 py-1 text-sm font-bold tabular-nums text-[var(--pbl-teacher)] hover:bg-[var(--pbl-teacher-soft)]" onClick={() => openStudent(summary.student.id, "trajectory")} type="button">{summary.progress}%</button>
                  </div>

                  <button aria-label={`查看${summary.student.name}的学习轨迹与进度`} className="mt-3 block w-full rounded-[8px] p-2 text-left transition hover:bg-[var(--pbl-teacher-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--pbl-teacher)]" onClick={() => openStudent(summary.student.id, "trajectory")} type="button">
                    <ProgressBar className="h-1.5" tone={summary.progress >= 90 ? "green" : "teal"} value={summary.progress} />
                    <span className="mt-2 flex items-center justify-between text-sm"><span className="text-stone-400">学习进度 <strong className="ml-1 text-xs text-stone-800">{summary.progress}%</strong></span><span className="text-stone-400">学习时长 <strong className="ml-1 text-xs text-stone-800">{summary.hasEvidence ? minutes(summary.effectiveDurationMs) : "—"}</strong></span></span>
                  </button>
                  <button aria-label={`查看${summary.student.name}的答题详情`} className="mt-2 flex w-full items-center justify-between rounded-[8px] bg-stone-50 px-3 py-2 text-left transition hover:bg-[var(--pbl-surface-soft)] focus:outline-none focus:ring-2 focus:ring-[var(--pbl-teacher)]" onClick={() => openStudent(summary.student.id, "answers")} type="button">
                    <span><span className="block text-xs text-stone-400">答题准确率</span><strong className={cn("mt-0.5 block text-xs", summary.accuracy === undefined ? "text-stone-400" : summary.accuracy >= 80 ? "text-emerald-700" : summary.accuracy >= 60 ? "text-amber-700" : "text-rose-700")}>{summary.accuracy === undefined ? "—" : `${summary.accuracy}%`}</strong></span>
                    <span className="text-right"><span className="block text-xs text-stone-400">答题数量</span><strong className="mt-0.5 block text-xs text-stone-700">{summary.answeredQuestions} 道</strong></span>
                  </button>
                </li>
              ))}
          </ul>
        ) : <div className="py-12 text-center text-sm text-stone-500"><Eye className="mx-auto mb-2 text-stone-300" size={24} />暂无学生加入课堂</div>}
      </Card>

      <StudentLearningDetail course={course} initialTab={studentDetailTab} key={`${selectedStudentId ?? "none"}:${studentDetailTab}`} onOpenChange={(open) => { if (!open) setSelectedStudentId(undefined); }} open={active && Boolean(selectedStudentId)} studentId={selectedStudentId} />
    </>;
}

export function AiLearningTeacherView({
  active = true,
  course,
  onSelectStudent,
  focus,
  presentation = "workspace",
  immersive = false,
}: {
  active?: boolean;
  course: Course;
  presentation?: TeacherPresentationMode;
  immersive?: boolean;
  onSelectStudent?: (id: string) => void;
  focus?: Extract<TeacherStageFocus, { stageKey: "ai-learning" }>;
}) {
  const hasClassroom = Boolean(course.aiLearningClassroomId);
  const commonIssues = useMemo(() => knowledgeReviewCommonIssues(course), [course]);

  return (
    <div className={cn("classroom-stage teacher-presentation-content space-y-5", presentation === "workspace" && operationStyles.root)} hidden={presentation === "analytics"}>
      {presentation === "workspace" ? <>
      <StagePageHeader
        action={<ProcessEvaluationEntry course={course} active={active && presentation === "workspace"} />}
        description="查看全班进度、小测结果与需要介入的知识点。"
        status={<Pill tone={hasClassroom ? "green" : "amber"}>{hasClassroom ? "课堂运行中" : "待生成课堂"}</Pill>}
        title="知识讲授学情"
      />
      {!hasClassroom ? (
        <Card className="border-[var(--pbl-warning-soft)] bg-[var(--pbl-warning-soft)]/70">
          <div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 text-[var(--pbl-warning)]" size={21} /><div><h3 className="font-bold text-[var(--pbl-warning)]">知识讲授课堂尚未生成</h3><p className="mt-1 text-sm text-[var(--pbl-warning)]">完成备课生成后，教师可以预览课程并查看真实学习数据。</p></div></div>
        </Card>
      ) : null}

      </> : null}
      {hasClassroom ? <AiLearningTeacherPreview active={active} course={course} presentation={presentation} workspacePreviewEnabled={!immersive} /> : presentation === "teaching" ? <StageTaskPresentation course={course} /> : null}
      {presentation === "workspace" ? <>


      <details className="border-b border-[var(--pbl-border)] pb-4"><summary className="flex min-h-11 cursor-pointer items-center text-base font-semibold text-[var(--pbl-teacher)]">补讲与课堂干预</summary><ClassInterventionPanel key={`${course.id}:${course.aiLearningClassroomId}`} commonIssues={commonIssues} course={course} /></details>

      <AiLearningStudentDetails active={active} course={course} focus={focus} key={`${course.id}:${course.currentStageIndex}:${presentation}`} onSelectStudent={onSelectStudent} />
      </> : null}
    </div>
  );
}
