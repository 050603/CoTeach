"use client";

import { ArrowLeft, BookOpen, FileText, History, MessageSquare } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AiLearningView } from "@/components/views/student/ai-learning";
import { StudentCourseAnswerReview } from "@/components/classroom/student-course-answer-review";
import { useSession } from "@/lib/session/store";
import type { Course } from "@/lib/session/types";
import { StudentEvaluationFeedback } from "@/components/evaluation/student-evaluation";
import { StudentProjectReview, hasStudentProjectRecords } from "@/components/platform/student-project-review";

export function StudentClassroomFinishedState({ course }: { course: Course }) {
  const { studentId } = useSession();
  const [tab, setTab] = useState<"lesson" | "answers" | "project" | "evaluation">("lesson");
  const [returnParticipationId, setReturnParticipationId] = useState<string>();
  useEffect(() => {
    let disposed = false;
    // Read the optional return context after hydration; no search-param suspense
    // boundary is needed around the real lesson player.
    queueMicrotask(() => {
      const value = new URLSearchParams(window.location.search).get("returnParticipationId");
      if (!disposed) setReturnParticipationId(value && /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(value) ? value : undefined);
    });
    return () => { disposed = true; };
  }, [course.id]);

  return <div className="flex min-h-0 flex-col gap-4">
    <header className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--pbl-student-border)] bg-[var(--pbl-student-soft)] px-4 py-3">
      <div>
        <h1 className="text-lg font-bold text-stone-900">课堂已结束</h1>
        <p className="mt-1 text-sm leading-6 text-stone-600">回顾《{course.name}》的课程、作答、项目成果与评价反馈。仅供浏览，不会改变原始学习记录。</p>
      </div>
      {returnParticipationId ? <Link className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--pbl-student-border)] bg-white px-4 text-sm font-semibold text-[var(--pbl-student)]" href={`/student/participations/${encodeURIComponent(returnParticipationId)}`}><ArrowLeft aria-hidden="true" size={16} />返回课堂回顾</Link>
        : course.platformContext?.activityId ? <Link className="inline-flex min-h-11 items-center rounded-lg border border-[var(--pbl-student-border)] bg-white px-4 text-sm font-semibold text-[var(--pbl-student)]" href={`/student/activities/${encodeURIComponent(course.platformContext.activityId)}`}>返回课堂活动</Link> : null}
    </header>
    <nav aria-label="课堂回看" className="flex flex-wrap gap-2">
      {([{ key: "lesson", title: "课程复习", icon: BookOpen }, { key: "answers", title: "我的作答", icon: History }, { key: "project", title: "项目成果", icon: FileText }, { key: "evaluation", title: "评价反馈", icon: MessageSquare }] as const).map(({ key, title, icon: Icon }) => <button
        aria-pressed={tab === key}
        className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-4 text-sm font-semibold ${tab === key ? "border-[var(--pbl-student)] bg-[var(--pbl-student)] text-[var(--pbl-on-color)]" : "border-stone-200 bg-white text-stone-600"}`}
        key={key} onClick={() => setTab(key)} type="button"
      ><Icon size={17} />{title}</button>)}

    </nav>
    {tab === "evaluation" ? <section aria-label="评价反馈"><StudentEvaluationFeedback course={course} studentId={studentId} /></section> : tab === "project" ? <section aria-label="项目成果">{studentId && hasStudentProjectRecords(course, studentId) ? <StudentProjectReview course={course} studentId={studentId} /> : <p className="py-8 text-sm text-stone-600">本次课堂没有保存你的项目成果。</p>}</section> : tab === "lesson" ? <section aria-label="AI 课程回看" className="h-[calc(100dvh-18rem)] min-h-80 overflow-hidden rounded-xl border border-stone-200 bg-white">
      <AiLearningView course={course} />
    </section> : studentId ? <StudentCourseAnswerReview course={course} studentId={studentId} /> : <p className="py-8 text-sm text-stone-600">正在加载本人的作答记录…</p>}
  </div>;
}
