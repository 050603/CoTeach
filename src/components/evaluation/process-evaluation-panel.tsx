"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import type { Course } from "@/lib/session/types";
import { PROCESS_DIMENSIONS, type ProcessEvaluationSnapshot } from "@/lib/evaluation/process-contract";
import { TeacherOperationDrawer } from "@/components/classroom/teacher-operation-details";
import { ProcessReport } from "./evaluation-record";
import { ProcessEvidenceTimeline } from "./process-evidence-timeline";
import { useEvaluation, type EvaluationReadState } from "./use-evaluation";
import { useEvaluationRefresh } from "./use-evaluation-refresh";
import styles from "./evaluation.module.css";

type ProcessJob = ProcessEvaluationSnapshot["jobs"][number];
const pending = (job: ProcessJob) => ["pending", "queued", "running", "processing"].includes(job.status.toLowerCase());

type ProcessEvaluationProps = { course: Course; participationId?: string; studentId?: string; active?: boolean; polling?: boolean; evaluation?: EvaluationReadState };

export function ProcessEvaluationPanel(props: ProcessEvaluationProps) {
  return <ProcessEvaluationPanelContent key={`${props.course.id}:${props.participationId ?? props.studentId ?? "class"}`} {...props} />;
}

function ProcessEvaluationPanelContent({ course, participationId, studentId, active = true, polling: requestedPolling, evaluation }: ProcessEvaluationProps) {
  const polling = requestedPolling ?? evaluation?.polling ?? course.status === "teaching";
  const ownEvaluation = useEvaluation(course.id, active && !evaluation, "teacher", { polling });
  const { snapshot, error: loadError, refresh } = evaluation ?? ownEvaluation;
  const scoped = participationId !== undefined || studentId !== undefined;
  const [selectedId, setSelectedId] = useState("");
  const [jobs, setJobs] = useState<ProcessJob[]>([]);
  const [rawReports, setRawReports] = useState<ProcessEvaluationSnapshot["reports"]>([]);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceError, setEvidenceError] = useState("");
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const evidenceRevision = useRef({ value: 0 });
  const readRevision = useRef({ value: 0 });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = participationId !== undefined ? snapshot?.participants.find(item => item.participationId === participationId)
    : studentId !== undefined ? snapshot?.participants.find(item => item.studentId === studentId)
      : snapshot?.participants.find(item => item.participationId === selectedId) ?? snapshot?.participants[0];
  const currentId = selected?.participationId;
  const reportId = selected?.processReport?.id;
  const endpoint = `/api/platform/classroom-instances/${encodeURIComponent(course.id)}/process-evaluation`;
  const statusEndpoint = currentId ? `${endpoint}?participationId=${encodeURIComponent(currentId)}&includeReports=false` : undefined;
  const readJobs = useCallback(async () => {
    if (!statusEndpoint) return;
    const revision = ++readRevision.current.value;
    try {
      const response = await boundedFetch(statusEndpoint, { cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" } }, 15_000);
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message ?? body?.message ?? "过程报告状态读取失败。");
      if (revision !== readRevision.current.value) return;
      setJobs(Array.isArray(body.jobs) ? body.jobs : []);
      setError("");
    } catch (reason) { if (revision === readRevision.current.value) setError(reason instanceof Error ? reason.message : "过程报告状态读取失败。"); }
  }, [statusEndpoint]);
  useEffect(() => {
    const revision = readRevision.current;
    return () => { ++revision.value; };
  }, [active, statusEndpoint]);
  useEvaluationRefresh(course.id, "teacher", readJobs, active && Boolean(statusEndpoint), polling, statusEndpoint);
  const rawReport = rawReports.find(report => report.participationId === currentId && report.id === reportId);
  const readEvidence = useCallback(async () => {
    if (!currentId || !reportId || rawReport || !active || document.hidden) return;
    const revision = ++evidenceRevision.current.value;
    setEvidenceLoading(true); setEvidenceError("");
    try {
      const response = await boundedFetch(`${endpoint}?participationId=${encodeURIComponent(currentId)}`, { cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" } }, 15_000);
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message ?? body?.message ?? "过程证据读取失败，请重试。");
      if (revision !== evidenceRevision.current.value) return;
      const report = (Array.isArray(body.reports) ? body.reports as ProcessEvaluationSnapshot["reports"] : []).find(item => item.participationId === currentId && item.id === reportId);
      if (!report) { await refresh(); throw new Error("过程报告已更新，请刷新后查看对应证据。"); }
      setRawReports(previous => [...previous.filter(item => item.participationId !== currentId), report]);
    } catch (reason) { if (revision === evidenceRevision.current.value) setEvidenceError(reason instanceof Error ? reason.message : "过程证据读取失败，请重试。"); }
    finally { if (revision === evidenceRevision.current.value) setEvidenceLoading(false); }
  }, [active, currentId, endpoint, rawReport, refresh, reportId]);
  useEffect(() => {
    if (!evidenceOpen || !active) return;
    const requestRevision = evidenceRevision.current;
    const visible = () => { if (!document.hidden) void readEvidence(); };
    const initial = window.setTimeout(visible, 0);
    if (polling) document.addEventListener("visibilitychange", visible);
    return () => { ++requestRevision.value; window.clearTimeout(initial); if (polling) document.removeEventListener("visibilitychange", visible); };
  }, [active, evidenceOpen, polling, readEvidence]);
  const refreshAll = async () => { await Promise.all([readJobs(), refresh()]); };
  const selectStudent = (id: string) => {
    if (busy) return;
    ++evidenceRevision.current.value; setEvidenceOpen(false); setEvidenceError(""); setEvidenceLoading(false); setError(""); setNotice(""); setSelectedId(id);
  };
  const generate = async (all: boolean, failedJobId?: string) => {
    if ((!all && !currentId) || (all && scoped)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await boundedFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "teacher" }, body: JSON.stringify(all ? {} : { participationId: currentId, ...(failedJobId ? { retryFailed: true, failedJobId } : {}) }) }, 20_000);
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message ?? body?.message ?? "过程报告生成任务未能启动。");
      setNotice(body.queued ? `已安排 ${body.queued} 份报告，${polling ? "生成完成后自动显示。" : "请稍后刷新查看结果。"}` : "当前证据已有报告，或相同任务正在处理。");
      await refreshAll();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "生成失败，请重试。"); }
    finally { setBusy(false); }
  };
  const currentJobs = jobs.filter(job => job.participationId === selected?.participationId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const job = currentJobs[0];
  const failed = job?.status.toLowerCase() === "failed";
  const reported = snapshot?.participants.filter(item => item.processReport).length ?? 0;
  const byGoal = new Map<string, Map<string, { name: string; question: string }>>();
  for (const student of snapshot?.participants ?? []) {
    for (const judgment of student.processReport?.dimensions ?? []) {
      if (!judgment.guidance) continue;
      const { goal, question } = judgment.guidance;
      const students = byGoal.get(goal) ?? new Map();
      if (!students.has(student.participationId)) students.set(student.participationId, { name: student.name, question });
      byGoal.set(goal, students);
    }
  }
  const classFocus = PROCESS_DIMENSIONS.map(dimension => ({
    dimension,
    students: (snapshot?.participants ?? []).filter(item => {
      const judgment = item.processReport?.dimensions.find(value => value.id === dimension.id);
      return judgment && judgment.level !== "not-applicable" && (judgment.level === "insufficient" || judgment.gaps.length > 0);
    }),
  })).filter(group => group.students.length > 0);
  return <div className={styles.root}>
    <p className={styles.muted}>结合知识学习、作品修改与 AI 协作的真实记录生成报告。报告在教师发布前仅教师可见。</p>
    {error || loadError ? <div className={styles.error} role="alert"><p>{error || loadError}</p>{loadError ? <button className={styles.button} type="button" onClick={() => void refreshAll()}>重新读取过程档案</button> : null}</div> : null}
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    {snapshot ? <>
      {!scoped ? <section className={styles.section} aria-label="班级关注点"><h3>班级关注点</h3>
        <p className={styles.muted}>已有报告 {reported}/{snapshot.participants.length} 人。</p>
        {[...byGoal].sort(([, left], [, right]) => right.size - left.size).map(([goal, students]) =>
          <details className={styles.listItem} key={goal}>
            <summary className="min-h-11 cursor-pointer font-semibold">{goal} · 建议指导 {students.size} 人</summary>
            <ul className={styles.list}>{[...students].map(([id, student]) => <li key={id}>
              <button className={styles.button} disabled={busy} type="button" onClick={() => selectStudent(id)}>{student.name} · 查看依据</button>
              <p className={styles.result}>{student.question}</p>
            </li>)}</ul>
          </details>)}
        {classFocus.length ? <div className={styles.list}>{classFocus.map(({ dimension, students }) => <details className={styles.listItem} key={dimension.id}>
          <summary className="min-h-11 cursor-pointer font-semibold">{dimension.name} · 待核对 {students.length} 人</summary>
          <ul className={styles.list}>{students.map(item => <li key={item.participationId}><button className={styles.button} disabled={busy} type="button" aria-label={`查看 ${item.name} 的过程报告`} onClick={() => selectStudent(item.participationId)}>{item.name}</button></li>)}</ul>
        </details>)}</div> : <p className={styles.muted}>{reported ? "当前报告没有标出需要补证的维度。" : "生成报告后可按维度查看。"}</p>}
      </section> : null}
      {!scoped ? <label className={styles.field}><span>查看学生</span><select disabled={busy} value={selected?.participationId ?? ""} onChange={event => selectStudent(event.target.value)}>{snapshot.participants.map(item => <option value={item.participationId} key={item.participationId}>{item.name}</option>)}</select></label> : selected ? <h3 className="mt-4 text-lg font-semibold">{selected.name} · 本次课堂过程评价</h3> : <p className={styles.empty}>该学生的过程档案暂不可用，请返回名单核对。</p>}
      <div className={styles.actions}><button className={styles.primary} disabled={busy || !selected || currentJobs.some(pending)} type="button" onClick={() => void generate(false, failed ? job.id : undefined)}>{failed ? "重试此人报告" : "生成或更新此人报告"}</button>
        {failed ? <button className={styles.button} disabled={busy || !selected || currentJobs.some(pending)} type="button" onClick={() => void generate(false)}>按此人最新证据更新</button> : null}
        {!scoped ? <button className={styles.button} disabled={busy || !snapshot.participants.length} type="button" onClick={() => void generate(true)}>更新全班报告</button> : null}<button className={styles.button} type="button" onClick={() => void refreshAll()}>刷新状态</button></div>
      {job && pending(job) ? <p className={styles.notice} role="status">{job.status.toLowerCase() === "running" ? "正在分析真实过程证据…" : "已排队，等待生成过程报告…"}</p> : failed ? <p className={styles.error} role="alert">报告生成失败：{job.error || "服务暂不可用，请重试。"} 已有报告仍保留，可重试此人报告。</p> : null}
      {selected ? <ProcessReport report={selected.processReport} /> : null}
      {selected?.processReport ? <ProcessEvidenceTimeline key={currentId} report={rawReport} loading={evidenceLoading} error={evidenceError} onExpand={() => void readEvidence()} onOpenChange={setEvidenceOpen} /> : null}
    </> : !loadError ? <p className={styles.empty} role="status">正在加载学生过程档案…</p> : null}
  </div>;
}

export function ProcessEvaluationEntry({ course, studentId, participationId, active = true, polling, evaluation }: ProcessEvaluationProps) {
  const [open, setOpen] = useState(false);
  if (course.evaluationContractVersion !== 2) return null;
  return <><button className={styles.button} type="button" onClick={() => setOpen(true)}><Sparkles size={16} />AI 过程评价</button><TeacherOperationDrawer open={active && open} onOpenChange={setOpen} title="AI 学习过程评价" description="按学生查看全程证据与改进建议，报告发布前仅教师可见。">{active && open ? <ProcessEvaluationPanel course={course} studentId={studentId} participationId={participationId} active={active} polling={polling} evaluation={evaluation} /> : null}</TeacherOperationDrawer></>;
}
