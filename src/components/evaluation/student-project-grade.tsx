"use client";

import { useEffect, useState } from "react";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { readPublishedProjectGrade, type ProjectGrade } from "@/lib/evaluation/project-grade-contract";
import styles from "./evaluation.module.css";

export function StudentProjectGrade({ instanceId }: { instanceId: string }) {
  const [grade, setGrade] = useState<ProjectGrade | null>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void boundedFetch(`/api/platform/classroom-instances/${encodeURIComponent(instanceId)}/project-grades`, {
      method: "GET", cache: "no-store", headers: { "X-OpenPBL-Role": "student" }, signal: controller.signal,
    }, 20_000).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message || "暂时无法读取课堂成绩");
      const result = readPublishedProjectGrade(data?.grade);
      if (!result && data?.grade !== null) throw new Error("暂时无法读取课堂成绩");
      if (!controller.signal.aborted) setGrade(result);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "暂时无法读取课堂成绩");
    });
    return () => controller.abort();
  }, [instanceId, attempt]);

  return <section className={styles.section} aria-label="我的课堂成绩">
    <h3>我的课堂成绩</h3>
    {error ? <div role="alert" className="mt-3 flex flex-wrap items-center gap-3">
      <span>{error}</span><button type="button" className={styles.button} onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新读取成绩</button>
    </div> : grade === undefined ? <p className={styles.muted} role="status">正在读取成绩…</p> : <ProjectGradeResult grade={grade} />}
  </section>;
}

export function ProjectGradeResult({ grade }: { grade: ProjectGrade | null }) {
  return <>
    <dl className="mt-3 grid grid-cols-2 gap-4">
      <div><dt className={styles.muted}>项目成果总评</dt><dd className="mt-1 font-semibold tabular-nums">{grade ? `${grade.score} 分` : "待教师批阅"}</dd></div>
      <div><dt className={styles.muted}>过程性评分</dt><dd className="mt-1 font-semibold tabular-nums">{grade?.processScore != null ? `${grade.processScore} 分` : "未单独评分"}</dd></div>
    </dl>
    {grade?.comment && <div className="mt-4"><h4 className="font-semibold">批阅评语</h4><p className={styles.result}>{grade.comment}</p></div>}
  </>;
}
