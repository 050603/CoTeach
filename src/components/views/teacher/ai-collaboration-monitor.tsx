"use client";

import { useState } from "react";
import type { TeacherPresentationMode } from "@/lib/classroom/presentation";
import type { Course } from "@/lib/session/types";
import { useProjectPracticeSummary, useProjectPracticeStudentDetail } from "./use-project-practice-read";
import { StageTaskPresentation, type ProjectTimerControls } from "./stage-task-presentation";
import { StudentWorkPresentation } from "./student-work-presentation";

/** The practice stage owns only its teaching and artifact surfaces. */
export function AiCollaborationTeacherMonitor({ course, presentation = "teaching", showStudentWork = false, projectTimerControls, selectedStudentId, onSelectStudent }: {
  course: Course;
  presentation?: TeacherPresentationMode;
  showStudentWork?: boolean;
  projectTimerControls?: ProjectTimerControls;
  selectedStudentId?: string;
  onSelectStudent?: (studentId: string) => void;
}) {
  const [localStudentId, setLocalStudentId] = useState<string>();
  const active = presentation !== "analytics" && showStudentWork;
  const selected = selectedStudentId ?? localStudentId ?? "";
  const summary = useProjectPracticeSummary(course, active);
  const detail = useProjectPracticeStudentDetail(course, selected, active);
  const rows = (summary.data?.rows ?? []).map(row => ({
    student: row.student, documentVersions: [], externalVersions: [],
    workSummary: {
      count: row.workSubmissionCount,
      size: row.codeLineCount !== undefined ? `${row.codeLineCount} 行代码`
        : row.contentCharactersKnown && row.hasDraft ? `${row.contentCharacters} 字`
          : row.hasSubmittedExternal ? "文件成果" : row.hasDraft ? "正文待读取" : "尚未保存",
    },
  }));
  return <>
    {summary.error && active ? <p role="status">{summary.error}</p> : null}
    <StudentWorkPresentation active={active} key={`${course.id}:${course.currentStageIndex}:${course.stageTransitions?.at(-1)?.id ?? ""}`} rows={rows} selectedStudentId={selected} selectedWork={detail.data?.row} loading={detail.loading && !detail.data} error={detail.error} onSelectStudent={onSelectStudent ?? setLocalStudentId} />
    {presentation !== "analytics" && !showStudentWork ? <div className="teacher-presentation-content"><StageTaskPresentation course={course} timerControls={projectTimerControls} /></div> : null}
  </>;
}
