"use client";

import type { Course } from "@/lib/session/types";
import { useEvaluation } from "./use-evaluation";
import { ProcessEvaluationEntry } from "./process-evaluation-panel";
import { ProcessEvaluationOverview } from "./process-evaluation-overview";
import styles from "./evaluation.module.css";

export function EvaluationDashboard({ course, active = true }: { course: Course; active?: boolean }) {
  const evaluation = useEvaluation(course.id, active, "teacher", { polling: course.status === "teaching" });
  const { snapshot, error, refresh } = evaluation;
  return <section className={`${styles.root} p-3`} aria-label="项目评价进度">
    <div className={styles.header}><h3 className="font-semibold">项目评价进度</h3><ProcessEvaluationEntry course={course} active={active} evaluation={evaluation} /></div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {!snapshot ? <p className={styles.empty}>正在加载评价进度…</p> : <>
      <ProcessEvaluationOverview course={course} evaluation={evaluation} active={active} distribution evaluationStates />
      <p className={styles.muted}>自评、互评和 AI 过程报告分别呈现，由教师综合定评。缺少证据不记为低分。</p>
    </>}
    <button className={styles.button} type="button" onClick={() => void refresh()}>刷新进度</button>
  </section>;
}
