"use client";

import { Suspense, useState, type Dispatch, type SetStateAction } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { Download } from "lucide-react";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import { PlatformEmpty, PlatformError, PlatformLoading } from "@/components/platform/platform-feedback";
import { ProcessReport } from "@/components/evaluation/evaluation-record";
import type { ProjectGrade, ProjectGradeArtifact, ProjectGradeDetail, ProjectGradeRoster, ProjectGradeParticipant } from "@/lib/evaluation/project-grade-contract";
import { GradeRequestError, gradingRequest, useGradingRead } from "./grading-api";
import { ScoreSuggestion } from "./score-suggestion";
import { SubmissionPreview } from "./submission-preview";
import styles from "./grading.module.css";

type Draft = { version: number; score: string; processScore: string; comment: string };
type Drafts = Record<string, Draft>;
type EditDrafts = Dispatch<SetStateAction<Drafts>>;

export default function ProjectGradingPage() {
  const { instanceId } = useParams<{ instanceId: string }>();
  return <Suspense fallback={<PlatformLoading label="正在打开作品批阅…"/>}><GradingRoster key={instanceId} instanceId={instanceId}/></Suspense>;
}

function gradingStatus(member: ProjectGradeParticipant, grade: ProjectGrade | null) {
  if (!grade) return member.artifactCount ? "待批阅" : "尚未提交";
  return member.latestSubmittedAt && Date.parse(member.latestSubmittedAt) > Date.parse(grade.updatedAt) ? "有新提交" : "已评分";
}

function GradingRoster({ instanceId }: { instanceId: string }) {
  const endpoint = `/api/platform/classroom-instances/${encodeURIComponent(instanceId)}/project-grades`;
  const { data, error, retry } = useGradingRead<ProjectGradeRoster>(endpoint);
  const requestedId = useSearchParams().get("participationId");
  const [drafts, setDrafts] = useState<Drafts>({});
  const [published, setPublished] = useState<Record<string, ProjectGrade>>({});
  const [saving, setSaving] = useState(false);
  const participants = data?.participants ?? [];
  const selected = requestedId ? participants.find(p => p.participationId === requestedId)
    : participants.find(p => ["待批阅", "有新提交"].includes(gradingStatus(p, p.grade))) ?? participants[0];
  const offeringId = data?.instance.offeringId;

  function selectStudent(id: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("participationId", id);
    window.history.pushState(null, "", url.pathname + url.search);
  }
  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="classes" themeClassName={teacherLibraryThemeClassName} backHref={offeringId ? `/teacher/classes/${encodeURIComponent(offeringId)}` : "/teacher/classes"} backLabel="返回教学班"/>
    <div className={`pbl-workspace-content ${styles.page}`}>
      <div className={styles.heading}><h1>项目作品批阅</h1>{data && <span className={styles.muted}>{data.instance.title}</span>}</div>
      {error ? <PlatformError message={error} onRetry={retry}/> : !data ? <PlatformLoading label="正在读取学生名单…"/> : !participants.length ?
        <PlatformEmpty title="还没有学生参与这场课堂" description="学生进入课堂后，名单会显示在这里。"/> : <>
          {data.instance.readOnly && <p className={styles.muted}>教学班已归档，评分仅供查看。</p>}
          <div className={styles.toolbar}><label>选择学生<select className={styles.select} value={selected?.participationId ?? ""} disabled={saving} onChange={event => selectStudent(event.target.value)}>
            {!selected && <option value="">请选择名单中的学生</option>}
            {participants.map(p => <option key={p.participationId} value={p.participationId}>
              {p.studentName}（{p.username}） · {gradingStatus(p, published[p.participationId] ?? p.grade)}
            </option>)}
          </select></label></div>
          {selected ? <StudentSubmission key={selected.participationId} endpoint={endpoint} participantId={selected.participationId}
            drafts={drafts} setDrafts={setDrafts} saving={saving} setSaving={setSaving} readOnly={data.instance.readOnly}
            onPublish={grade => setPublished(previous => ({ ...previous, [selected.participationId]: grade }))}/>
            : <p role="alert">该学生不在本场课堂的名单中。</p>}
        </>}
    </div>
  </TeacherPlatformPage>;
}

type StudentProps = {
  endpoint: string; participantId: string; saving: boolean; setSaving: (saving: boolean) => void; readOnly: boolean;
  onPublish: (grade: ProjectGrade) => void; drafts: Drafts; setDrafts: EditDrafts;
};

function StudentSubmission(props: StudentProps) {
  const { data, error, retry } = useGradingRead<ProjectGradeDetail>(`${props.endpoint}?${new URLSearchParams({ participationId: props.participantId })}`);
  if (error) return <PlatformError message={error} onRetry={retry}/>;
  if (!data) return <PlatformLoading label="正在读取作品和学习记录…"/>;
  return <StudentReview {...props} detail={data} reload={retry}/>;
}

function gradeDraft(grade: ProjectGrade | null, artifact?: ProjectGradeArtifact): Draft {
  const matches = grade && grade.artifactVersionId === artifact?.versionId;
  return { version: grade?.version ?? 0, score: matches ? String(grade.score) : "",
    processScore: grade?.processScore == null ? "" : String(grade.processScore), comment: matches ? grade.comment : "" };
}

function StudentReview({ endpoint, participantId, saving, setSaving, readOnly, onPublish, drafts, setDrafts, detail, reload }: StudentProps & {
  detail: ProjectGradeDetail; reload: () => void;
}) {
  const [grade, setGrade] = useState(detail.participant.grade);
  const [versionId, setVersionId] = useState(() => {
    const published = readOnly && detail.artifacts.find(item => item.versionId === detail.participant.grade?.artifactVersionId);
    return (published || detail.artifacts[0])?.versionId;
  });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const artifact = detail.artifacts.find(item => item.versionId === versionId);
  const gradedArtifact = detail.artifacts.find(item => item.versionId === grade?.artifactVersionId);
  const draftKey = JSON.stringify([participantId, versionId]);
  const draft = drafts[draftKey] ?? gradeDraft(grade, artifact);
  function edit(patch: Partial<Draft>) {
    setMessage(""); setError("");
    setDrafts(previous => ({ ...previous, [draftKey]: { ...draft, ...patch } }));
  }
  function forgetDraft() {
    setDrafts(previous => { const next = { ...previous }; delete next[draftKey]; return next; });
  }
  function selectVersion(id: string) {
    setVersionId(id); setMessage(""); setError(""); setConflict(false);
  }
  async function publish(event: React.FormEvent) {
    event.preventDefault();
    if (!artifact || saving || readOnly) return;
    const score = Number(draft.score);
    const processScore = draft.processScore.trim() ? Number(draft.processScore) : null;
    if (!draft.score.trim() || !Number.isFinite(score) || score < 0 || score > 100 || (processScore !== null && (!Number.isFinite(processScore) || processScore < 0 || processScore > 100))) {
      setError("请填写 0 到 100 之间的分数。"); return;
    }
    setSaving(true); setError(""); setMessage(""); setConflict(false);
    try {
      const { grade: saved } = await gradingRequest<{ grade: ProjectGrade }>(endpoint, { method: "POST", body: JSON.stringify({
        participationId: participantId, version: draft.version, artifactVersionId: artifact.versionId, score, processScore, comment: draft.comment.trim(),
      }) });
      setGrade(saved); forgetDraft(); onPublish(saved); setMessage("评分已发布，学生可以查看。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "发布失败，请重试。");
      setConflict(reason instanceof GradeRequestError && reason.status === 409);
    } finally { setSaving(false); }
  }
  const report = detail.processReport;
  return <div className={styles.columns}>
    <section className={styles.panel} aria-label="正式提交作品">
      <div className={styles.section}><div className={styles.previewHeading}><h2>{detail.participant.studentName}的作品</h2>
        {artifact?.fileUrl && <a className={styles.link} download href={`${artifact.fileUrl}?download=1`}><Download size={16} aria-hidden="true"/>下载原件</a>}
      </div>
      {artifact ? <><label className={styles.field}>提交版本<select className={styles.select} value={artifact.versionId} disabled={saving} onChange={event => selectVersion(event.target.value)}>
        {detail.artifacts.map(item => <option key={item.versionId} value={item.versionId}>{item.title} · 第 {item.sequence} 版</option>)}
      </select></label><p className={styles.meta}>提交于 {new Date(artifact.submittedAt).toLocaleString("zh-CN")}</p>
        {gradedArtifact && grade && artifact.versionId !== gradedArtifact.versionId && <p className={styles.meta}>
          已评《{gradedArtifact.title}》第 {gradedArtifact.sequence} 版{Date.parse(artifact.submittedAt) > Date.parse(grade.updatedAt) ? "，当前为新提交。" : "。"} <button type="button" className={styles.link} disabled={saving} onClick={() => selectVersion(gradedArtifact.versionId)}>查看已评作品</button>
        </p>}</> :
        <p className={styles.muted}>该学生尚未正式提交作品。</p>}
      </div>
      {artifact && <div key={artifact.versionId} className={styles.preview}><SubmissionPreview artifact={artifact} previewEndpoint={`${endpoint}/${encodeURIComponent(participantId)}/preview`}/></div>}
    </section>
    <div className={styles.panel}>
      <section className={styles.section}><h2>学习过程概述</h2>
        {detail.processSummary.length ? <ul className={styles.list}>{detail.processSummary.map((fact, index) => <li key={index}>{fact}</li>)}</ul> :
          <p className={styles.muted}>暂无已记录的过程证据。</p>}
        {report && <details><summary>查看学习过程报告</summary><ProcessReport report={report}/></details>}
        {artifact && <label className={styles.field}>过程性评分（选填）<input className={styles.input} type="number" min="0" max="100" step="0.01" placeholder="0–100" value={draft.processScore} disabled={saving} readOnly={readOnly} onChange={event => edit({ processScore: event.target.value })}/></label>}
      </section>
      {artifact && <>
        {!readOnly && <ScoreSuggestion key={artifact.versionId} endpoint={`${endpoint}/${encodeURIComponent(participantId)}/suggestion`} versionId={artifact.versionId}/>}
        <form onSubmit={event => void publish(event)} className={styles.section}>
          <h2>教师评分</h2>
          {grade && <p className={styles.meta}>已发布成果分 {grade.score} 分 · {new Date(grade.updatedAt).toLocaleString("zh-CN")}</p>}
          <label className={styles.field}>项目成果评分<input className={styles.input} type="number" required min="0" max="100" step="0.01" placeholder="0–100" value={draft.score} disabled={saving} readOnly={readOnly} onChange={event => edit({ score: event.target.value })}/></label>
          <label className={styles.field}>教师评语（选填）<textarea className={styles.comment} rows={3} maxLength={4000} value={draft.comment} disabled={saving} readOnly={readOnly} onChange={event => edit({ comment: event.target.value })}/></label>
          {!readOnly && <div className={styles.actions}><button type="submit" className={`${styles.primary} ${styles.action}`} disabled={saving || conflict}>{saving ? "正在发布…" : grade ? "更新并发布评分" : "发布评分"}</button></div>}
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {conflict && <button type="button" className={styles.action} onClick={() => { forgetDraft(); reload(); }}>载入最新评分</button>}
          {message && <p role="status" className={styles.message}>{message}</p>}
        </form>
      </>}
    </div>
  </div>;
}
