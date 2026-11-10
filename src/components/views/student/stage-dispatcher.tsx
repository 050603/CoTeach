"use client";

import dynamic from "next/dynamic";
import { useEffect } from "react";
import type { Course, StageViewKey } from "@/lib/session/types";
import { ExperimentPosttestStudentView } from "./experiment-posttest";
import { SimplifiedStudentStageView } from "@/components/classroom/simple-stage-resources";
import { NewShowcaseStudentView } from "./showcase-reporting";
import { StudentPblEvaluation } from "@/components/evaluation/student-evaluation";

const AiLearningView = dynamic(() => import("./ai-learning").then(module => module.AiLearningView), {
  loading: () => <div className="grid min-h-56 place-items-center text-sm text-[var(--pbl-text-muted)]" role="status">正在加载知识讲授课堂…</div>,
});

export function StudentStageView({
  view,
  course,
  prepareLesson = false,
}: {
  view: StageViewKey;
  course: Course;
  embedded?: boolean;
  prepareLesson?: boolean;
}) {
  const currentStage = course.stages[course.currentStageIndex];
  const classroomId = course.aiLearningClassroomId || course.content?._openmaicClassroomId;
  const canPrepareLesson = prepareLesson && course.status === "teaching"
    && currentStage?.key === "launch" && view !== "ai-learning" && Boolean(classroomId)
    && course.stages.some(stage => stage.view === "ai-learning");
  useEffect(() => {
    if (!canPrepareLesson) return;
    // Let the authenticated launch page render first, then use its reading time
    // to fetch the same static chunks needed by dynamic(). Importing does not
    // mount the player or authorize any optional resource/API request. Keep no
    // rejected promise: entering the lesson can retry a failed chunk download.
    const timer = window.setTimeout(() => {
      const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
      if (document.hidden || navigator.onLine === false || connection?.saveData) return;
      void import("./ai-learning").catch(() => {});
    }, 2_000);
    return () => window.clearTimeout(timer);
  }, [canPrepareLesson, course.id, classroomId]);
  const normalizedView = course.evaluationContractVersion === 2 && currentStage?.key === "reflection"
    ? "pbl-evaluation"
    : view === "simple-resource"
    && currentStage?.key === "showcase"
    ? "showcase-reporting"
    : view === "simple-resource"
      && currentStage?.key === "reflection"
      ? "experiment-posttest"
    : view === "reflection-survey" || view === "reflection"
      ? "experiment-posttest"
    : view;
  switch (normalizedView) {
    case "ai-learning":
      return <AiLearningView course={course} />;
    case "simple-resource":
      return (
        <SimplifiedStudentStageView
          course={course}
          stageKey={course.stages[course.currentStageIndex]?.key ?? "launch"}
        />
      );
    case "showcase-reporting":
      return <NewShowcaseStudentView course={course} />;
    case "experiment-posttest":
      return <ExperimentPosttestStudentView course={course} />;
    case "pbl-evaluation":
      return course.evaluationContractVersion === 2 ? <StudentPblEvaluation course={course} /> : <ExperimentPosttestStudentView course={course} />;
    default:
      return (
        <SimplifiedStudentStageView
          course={course}
          stageKey={currentStage?.key ?? "launch"}
        />
      );
  }
}
