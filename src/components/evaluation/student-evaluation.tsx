"use client";

import { useId, useRef, useState } from "react";
import type { Course } from "@/lib/session/types";
import { EvaluationForm, type EvaluationFormNavigation } from "./evaluation-form";
import { EvaluationArtifact, EvaluationRecord, ProcessReport } from "./evaluation-record";
import { StudentProjectGrade } from "./student-project-grade";
import { EvaluationExport } from "./evaluation-export";
import { useEvaluation } from "./use-evaluation";
import styles from "./evaluation.module.css";

export function StudentPblEvaluation({ course, initialTab = "self", readOnly = course.status === "finished" }: { course: Course; initialTab?: "self" | "peer" | "results"; readOnly?: boolean }) {
  const { snapshot, error, loading, refresh, command } = useEvaluation(course.id, true, "student", { polling: !readOnly && course.status === "teaching" });
  const [tab, setTab] = useState<"self" | "peer" | "results">(initialTab);
  const [assignmentId, setAssignmentId] = useState("");
  const navigation = useRef<EvaluationFormNavigation>(null);
  const switchingRef = useRef(false);
  const [switching, setSwitching] = useState(false);
  const [navigationError, setNavigationError] = useState("");
  const id = useId();
  async function navigate(change: () => void) {
    if (switchingRef.current) return;
    switchingRef.current = true; setSwitching(true); setNavigationError("");
    try {
      if (navigation.current && !await navigation.current.saveBeforeLeave()) {
        setNavigationError("评价尚未保存，当前输入已保留。请重试保存或处理版本冲突后再切换。");
        return;
      }
      change();
    } catch { setNavigationError("评价尚未保存，请重试后再切换。"); }
    finally { switchingRef.current = false; setSwitching(false); }
  }
  function chooseTab(next: typeof tab) {
    if (next !== tab) void navigate(() => setTab(next));
  }
  const participant = snapshot?.participants[0];
  const assignment = snapshot?.assignments.find(item => item.id === assignmentId) ?? snapshot?.assignments.find(item => item.evaluation?.status !== "submitted") ?? snapshot?.assignments[0];
  const peerSubmitted = snapshot?.assignments.filter(item => item.evaluation?.status === "submitted").length ?? 0;
  const selfStatus = participant?.selfEvaluation?.status === "submitted" ? "已提交" : participant?.selfEvaluation?.status === "returned" ? "待修订" : "待完成";
  return <div className={`${styles.root} ${styles.student} classroom-stage`}>
    <header className={styles.header}><div><h2>项目评价</h2><p className={styles.muted}>回顾自己的作品，为同伴提供有依据的建议，查看教师发布的反馈。</p></div><div className={styles.toolbar}>{snapshot ? <EvaluationExport snapshot={snapshot} /> : null}<button className={styles.button} type="button" onClick={() => void refresh()}>刷新评价</button></div></header>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {!snapshot ? <p className={styles.empty}>{loading ? "正在加载评价…" : "暂时无法读取评价，请刷新重试。"}</p> : <>
      {!readOnly ? <p className={styles.taskSummary}>自评{selfStatus} · {snapshot.assignments.length ? `互评已完成 ${peerSubmitted}/${snapshot.assignments.length}` : snapshot.config.peerMode === "off" ? "本次未安排互评" : "等待教师分配互评"}</p> : null}
      <div className={styles.tabs} role="tablist" aria-label="项目评价内容" onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const keys = ["self", "peer", "results"] as const;
        const index = keys.indexOf(tab);
        const next = keys[event.key === "Home" ? 0 : event.key === "End" ? 2 : (index + (event.key === "ArrowRight" ? 1 : 2)) % 3];
        void navigate(() => { setTab(next); window.requestAnimationFrame(() => document.getElementById(`${id}-${next}`)?.focus()); });
      }}>
        {([['self', `我的自评${readOnly ? '' : ` · ${selfStatus}`}`], ['peer', `同伴互评${snapshot.assignments.length ? ` · ${peerSubmitted}/${snapshot.assignments.length}` : ''}`], ['results', '已发布反馈']] as const).map(([key, label]) => <button className={styles.tab} role="tab" id={`${id}-${key}`} aria-controls={`${id}-${key}-panel`} tabIndex={tab === key ? 0 : -1} aria-selected={tab === key} disabled={switching} onClick={() => chooseTab(key)} type="button" key={key}>{label}</button>)}
      </div>
      {navigationError ? <p className={styles.error} role="alert">{navigationError}</p> : null}
      {tab === "self" ? participant ? <section role="tabpanel" id={`${id}-self-panel`} aria-labelledby={`${id}-self`}>
        <div className={styles.list}>{participant.artifacts.map(artifact => <EvaluationArtifact artifact={artifact} key={artifact.versionId} />)}</div>
        {readOnly ? <EvaluationRecord record={participant.selfEvaluation} title="我的自评" /> : <EvaluationForm navigationRef={navigation} navigationPending={switching} key={`self:${participant.participationId}`} instanceId={course.id} participationId={participant.participationId} source="self" record={participant.selfEvaluation} rubric={snapshot.config.rubric} canWrite={snapshot.canWrite} command={command} refresh={refresh} />}
      </section> : <p className={styles.empty}>尚未找到你的课堂记录。</p> : null}
      {tab === "peer" ? <section role="tabpanel" id={`${id}-peer-panel`} aria-labelledby={`${id}-peer`}>
        {!snapshot.assignments.length ? <p className={styles.empty}>{snapshot.config.peerMode === "off" ? "本次未安排同伴互评。" : "教师尚未分配互评任务，请稍后查看。"}</p> : <>
          <label className={styles.field}><span>选择互评任务</span><select disabled={switching} value={assignment?.id ?? ""} onChange={event => { const next = event.target.value; void navigate(() => setAssignmentId(next)); }}>{snapshot.assignments.map(item => <option key={item.id} value={item.id}>{item.targetName} · {item.evaluation?.status === "submitted" ? "已提交" : item.evaluation?.status === "returned" ? "待修订" : "待评价"}</option>)}</select></label>
          {assignment ? <><div className="my-4"><EvaluationArtifact artifact={assignment.artifact} /></div>{readOnly ? <EvaluationRecord record={assignment.evaluation} title="我的同伴互评" /> : <EvaluationForm navigationRef={navigation} navigationPending={switching} key={assignment.id} instanceId={course.id} participationId={assignment.targetParticipationId} assignmentId={assignment.id} source="peer" record={assignment.evaluation} rubric={snapshot.config.rubric} canWrite={snapshot.canWrite} command={command} refresh={refresh} />}</> : null}
        </>}
      </section> : null}
      {tab === "results" ? <section role="tabpanel" id={`${id}-results-panel`} aria-labelledby={`${id}-results`}>
        {!participant?.published ? <p className={styles.empty}>教师尚未发布量规评价或学习过程报告。</p> : <>
          <p className={styles.muted}>发布于 {new Date(participant.published.at).toLocaleString("zh-CN")}</p>
          {participant.published.processReport ? <ProcessReport key={participant.published.processReport.id} report={participant.published.processReport} /> : null}
          {participant.published.teacherEvaluation ? <EvaluationRecord record={participant.published.teacherEvaluation} title="教师定评" /> : null}
          <section className={styles.section}><h3>收到的同伴反馈</h3>{participant.peerEvaluations.filter(item => item.status === "submitted").length ? participant.peerEvaluations.filter(item => item.status === "submitted").map((record, index) => <EvaluationRecord key={record.id} record={record} title={`同伴反馈 ${index + 1}`} />) : <p className={styles.empty}>暂无已发布的同伴反馈。</p>}</section>
        </>}
      </section> : null}
    </>}
  </div>;
}

/** Uses the server's student projection for V2 results, regardless of lesson availability. */
export function StudentEvaluationFeedback({ course, studentId }: { course: Course; studentId?: string }) {
  const groups = new Set((course.groups ?? []).filter(group => group.members.some(member => member.studentId === studentId)).map(group => group.id));
  const feedback = (course.feedback ?? []).filter(item => (item.sourceRole ?? "teacher") === "teacher" && item.content.trim()
    && (item.targetType === "course" || Boolean(studentId && item.targetId === studentId) || item.targetType === "group" && groups.has(item.targetId)));
  return <div className={`${styles.root} ${styles.student}`}>
    <StudentProjectGrade key={course.id} instanceId={course.id} />
    {course.evaluationContractVersion === 2 ? <StudentPblEvaluation key={`evaluation:${course.id}`} course={course} initialTab="results" readOnly /> : null}
    {feedback.length ? <section aria-label="教师反馈"><h3>课堂教师反馈</h3>{feedback.map(item => <article className={styles.listItem} key={item.id}><p className={styles.result}>{item.content}</p><span className={styles.muted}>{item.sourceName || "授课教师"}</span></article>)}</section> : course.evaluationContractVersion !== 2 ? <p className={styles.empty}>本次课堂没有其他教师反馈。</p> : null}
  </div>;
}
