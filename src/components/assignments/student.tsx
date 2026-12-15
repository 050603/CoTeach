"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, BookOpen, CalendarClock, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, ClipboardList, CloudCheck, FilePenLine, History, LockKeyhole } from "lucide-react";
import styles from "./student.module.css";
import { StudentShell } from "@/components/platform/student-shell";
import { readStudentAssignment, writeStudentAssignment } from "@/lib/assignments/client";
import { validFile, validateAnswers } from "@/lib/assignments/config";
import type { AssignmentAnswers, AssignmentFileInfo, AssignmentGrade, StudentAssignment, StudentAssignmentAction } from "@/lib/assignments/contract";
import { formatCourseTimestamp } from "@/lib/platform/course-identity";
import { clientUUID } from "@/lib/uuid";
import { AssignmentFields, AssignmentMaterials } from "./fields";

function Feedback({ grade, maxScore }: { grade: AssignmentGrade | null; maxScore: number }) {
  if (!grade?.publishedAt) return null;
  return <section className="mt-3 border-l-2 border-[var(--pbl-student)] pl-3" aria-label="已发布的批阅结果">
    <h3 className="text-sm font-medium text-[var(--pbl-student)]">教师批阅 <strong className="ml-2 text-lg">{grade.score} / {maxScore} 分</strong></h3>
    {grade.comment && <p className="mt-1 whitespace-pre-wrap text-sm leading-7 [overflow-wrap:anywhere]">{grade.comment}</p>}
  </section>;
}

function editable(data: StudentAssignment) {
  const current = data.draft ?? data.attempts[0];
  if (!data.draft) return { answers: current?.answers ?? {}, files: current?.files ?? [], outdated: false };
  const answers: AssignmentAnswers = {};
  const files = data.draft.files;
  let outdated = false;
  for (const [id, value] of Object.entries(data.draft.answers)) {
    const field = data.activity.config.fields.find(item => item.id === id);
    if (!field || Array.isArray(value) !== (field.type === "file" || field.type === "multiple")) {
      outdated = true;
      continue;
    }
    if (Array.isArray(value)) {
      const valid = value.filter(item => {
        if (field.type === "multiple") return field.options?.includes(item);
        const file = files.find(entry => entry.id === item);
        return file && validFile(field, file.name, file.size);
      });
      if (valid.length !== value.length) outdated = true;
      answers[id] = valid;
    } else if (field.type === "single" && !field.options?.includes(value)) {
      outdated = true;
    } else answers[id] = value;
  }
  return { answers, files, outdated };
}

export function StudentAssignmentPage({ initial }: { initial: StudentAssignment }) {
  const [data, setData] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [work, setWork] = useState(() => editable(initial));
  const [acknowledged, setAcknowledged] = useState(work.answers);
  const [uploading, setUploading] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [draftFailed, setDraftFailed] = useState(false);
  const [validation, setValidation] = useState("");
  const server = useRef(initial);
  const draftRequest = useRef<Promise<boolean> | null>(null);
  const retry = useRef<StudentAssignmentAction | null>(null);
  const { activity, status, attempts } = data;
  const { fields, materials, maxScore } = activity.config;
  const latest = attempts[0];
  const dirty = work.answers !== acknowledged;
  const pendingChanges = dirty || savingDraft || uploading || submitting;
  const canSubmit = status.canSubmit && !activity.readOnly;
  const hasRevision = Boolean(latest && canSubmit && (status.hasDraft || dirty));
  const showSavedDraft = status.hasDraft && !dirty;

  const write = useCallback(async (action: StudentAssignmentAction["action"], answers: AssignmentAnswers) => {
    const current = server.current;
    const previous = retry.current;
    const request = previous && previous.action === action && previous.answers === answers ? previous : {
      action, answers, version: current.activity.version, draftVersion: current.draft?.version ?? 0,
      latestId: current.attempts[0]?.id ?? null, requestId: clientUUID(),
    };
    retry.current = request;
    try {
      const saved = await writeStudentAssignment(current.activity.id, request);
      server.current = saved;
      retry.current = null;
      setAcknowledged(answers);
      setData(saved);
      setError("");
      return true;
    } catch (reason) {
      setDraftFailed(action === "draft");
      setError(reason instanceof Error ? reason.message : "作业保存失败，请重试。");
      return false;
    }
  }, []);

  const saveDraft = useCallback(() => {
    if (draftRequest.current) return;
    setSavingDraft(true);
    draftRequest.current = write("draft", work.answers).finally(() => {
      draftRequest.current = null;
      setSavingDraft(false);
    });
  }, [work.answers, write]);

  useEffect(() => {
    if (!dirty || !canSubmit || savingDraft || submitting || error) return;
    const id = window.setTimeout(saveDraft, 800);
    const onLeave = (event: Event) => {
      if (event.type === "popstate" || event.target instanceof Element && event.target.closest("a[href]:not([download])")) saveDraft();
    };
    document.addEventListener("click", onLeave, true);
    window.addEventListener("popstate", onLeave);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("click", onLeave, true);
      window.removeEventListener("popstate", onLeave);
    };
  }, [dirty, canSubmit, savingDraft, submitting, error, saveDraft]);

  useEffect(() => {
    if (!pendingChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pendingChanges]);

  // Refresh after a return from another tab or a deadline. Avoid polling, and never
  // overwrite the text being edited with a concurrent response from another tab.
  useEffect(() => {
    if (pendingChanges || error) return;
    let active = true;
    async function refresh() {
      const before = server.current;
      const next = await readStudentAssignment(activity.id).catch(() => null);
      if (!active || !next || server.current !== before) return;
      server.current = next;
      setData(next);
      const current = editable(next);
      setWork(current);
      setAcknowledged(current.answers);
    }
    const remaining = status.dueAt ? Date.parse(status.dueAt) - Date.now() : 0;
    const timer = remaining > 0 && remaining < 2147483000 ? window.setTimeout(refresh, remaining + 250) : undefined;
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [activity.id, status.dueAt, pendingChanges, error]);

  function change(id: string, value: string | string[], files: AssignmentFileInfo[] = []) {
    setWork(current => ({
      outdated: current.outdated,
      answers: { ...current.answers, [id]: value },
      files: [...current.files, ...files],
    }));
    setValidation("");
    setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || submitting || uploading) return;
    const invalid = validateAnswers(fields, work.answers, true);
    if (invalid) { setValidation(invalid); return; }
    setValidation("");
    setSubmitting(true);
    try {
      if (draftRequest.current && !await draftRequest.current) return;
      await write("submit", work.answers);
    } finally {
      setSubmitting(false);
    }
  }

  // A saved replacement does not become the student's work of record when time runs out.
  const displayed = !canSubmit && latest ? latest : work;
  const history = attempts.slice(hasRevision ? 0 : 1);
  const required = fields.filter(field => field.required);
  const done = required.filter(field => !validateAnswers([field], { [field.id]: displayed.answers[field.id] }, true)).length;
  const graded = Boolean(latest?.grade?.publishedAt);
  const statusText = latest
    ? hasRevision ? "有待提交的修改" : graded ? "已批阅" : "已提交"
    : status.expired ? "已截止 · 未交" : !canSubmit ? "已停止收交" : status.hasDraft ? "草稿 · 未提交" : "未提交";
  const receipt = latest && `第 ${latest.sequence} 次提交 · ${formatCourseTimestamp(latest.submittedAt)}`;
  const statusIcon = latest && !hasRevision ? <CheckCircle2 /> : !canSubmit ? <LockKeyhole /> : <CircleDashed />;
  const showBrief = Boolean(activity.description || materials.length);
  const compactBrief = activity.description.length > 52 || activity.description.split("\n").length > 2 || materials.length > 0;
  const saving = submitting || savingDraft || Boolean(uploading);
  const message = submitting ? "正在提交…" : savingDraft ? "正在保存草稿…" : uploading ? "正在上传文件…"
    : dirty ? "有未提交的修改。" : showSavedDraft ? latest ? "新草稿已保存，上次提交仍然有效。" : "草稿已保存，尚未提交。"
    : latest ? "修改后可更新提交" : "草稿自动保存，提交后老师才会收到。";

  return <StudentShell backHref={`/student/courses/${encodeURIComponent(activity.offeringId)}`} backLabel="返回课程" contentClassName={styles.shell}>
    <div className={styles.page}>
      <header className={styles.heading}>
        <div className={styles.title}>
          <h1>{activity.title}</h1>
          <span className={styles.state} data-tone={latest && !hasRevision ? "done" : !canSubmit ? "closed" : "pending"}>
            {statusIcon}{statusText}
          </span>
        </div>
        <div className={styles.location}><BookOpen size={16} aria-hidden="true" />
          <span>{activity.offeringName}</span><ChevronRight size={14} aria-hidden="true" /><span>{activity.chapterTitle}</span>
        </div>
      </header>
      <div className={styles.columns}>
        <aside aria-label="作业信息" className={styles.brief}>
          <div className={styles.schedule} data-expired={status.expired}>
            <div>
              <p><CalendarClock size={16} aria-hidden="true" />{status.extended ? "个人延期至" : "截止时间"}
                {status.dueAt && <small>北京时间</small>}
                <strong>{status.dueAt ? <time dateTime={status.dueAt}>{formatCourseTimestamp(status.dueAt).slice(0,16)}</time> : "无截止时间"}</strong>
              </p>
            </div>
            <p className={styles.score}>满分<strong>{maxScore} <small>分</small></strong></p>
          </div>
          {showBrief && <>
            {compactBrief && <button className={styles.briefToggle} type="button" aria-expanded={expanded} aria-controls="assignment-instructions"
              onClick={() => setExpanded(value => !value)}>
              <ClipboardList size={17} />{expanded ? "收起" : "查看"}作业要求{materials.length ? `与材料（${materials.length}）` : ""}<ChevronDown size={17} />
            </button>}
            <div className={styles.instructions} id="assignment-instructions" data-collapsed={compactBrief && !expanded}>
              {activity.description && <section className={styles.description}>
                <h2><ClipboardList size={18} aria-hidden="true" />作业要求</h2>
                <p>{activity.description}</p>
              </section>}
              <AssignmentMaterials materials={materials} files={activity.files} role="student" />
            </div>
          </>}
        </aside>
        <div className={styles.submission}>
          <form className={styles.paper} noValidate onSubmit={submit}>
            <div className={styles.formHeading}>
              <h2><FilePenLine size={19} aria-hidden="true" />{hasRevision ? "修改中的草稿" : !canSubmit && !latest && status.hasDraft ? "未提交的草稿" : "我的提交"}</h2>
              {canSubmit && required.length > 1 && <div className={styles.completion}>
                <span>已填必填项 <b>{done} / {required.length}</b></span>
                <progress aria-label="必填项完成情况" value={done} max={required.length} />
              </div>}
            </div>
            {latest && <div className={styles.receipt} role={!hasRevision && !saving ? "status" : undefined}>
              <CheckCircle2 size={17} />
              <div><strong>{hasRevision ? "当前生效的版本" : "提交成功"}</strong>　{receipt}
                {canSubmit && <p>{hasRevision ? "更新提交后，新版本才会替换当前版本。" : "截止前可修改答案或替换文件，再点“更新提交”。"}</p>}
              </div>
            </div>}
            {!canSubmit && <p className={styles.closed}>
              <LockKeyhole size={16} />{status.expired ? "作业已截止" : "当前已停止收交"}，{latest ? "可查看已提交的作业。" : "无法提交。"}
            </p>}
            {latest && <Feedback grade={latest.grade} maxScore={maxScore} />}
            {work.outdated && canSubmit && <p className={styles.warning} role="alert">作业要求有变，草稿中已失效的字段、选项或文件不会随新版本提交，请核对当前内容。</p>}
            {(canSubmit || latest || status.hasDraft) && <AssignmentFields fields={fields} activityId={activity.id} answers={displayed.answers} files={displayed.files}
              readOnly={!canSubmit} uploading={uploading} onPending={setUploading} onChange={change} />}
            {canSubmit && <div className={styles.submitBar}>
              <div>
                {error || validation ? <p role="alert" className={styles.error}>{error || validation}</p> : null}
                {error && draftFailed && <button type="button" className={styles.retry} disabled={savingDraft || submitting} onClick={saveDraft}>重试保存草稿</button>}
                <p role={latest && !hasRevision && !saving ? undefined : "status"} className={styles.saveState} data-saved={showSavedDraft && !saving}>
                  {!saving && !dirty && <CloudCheck size={16} aria-hidden="true" />}{message}
                </p>
              </div>
              <button type="submit" disabled={submitting || Boolean(uploading) || Boolean(latest && !hasRevision)} className={`pbl-action-button ${styles.submit}`}>
                {submitting ? "正在提交…" : latest ? "更新提交" : "提交作业"}<ArrowUpRight size={17} aria-hidden="true" />
              </button>
            </div>}
          </form>
          {history.length > 0 && <section className={styles.history}>
            <h2><History size={18} />提交记录</h2>
            {history.map(entry => <details key={entry.id}>
              <summary>第 {entry.sequence} 次提交 · {formatCourseTimestamp(entry.submittedAt)}{entry.id === latest?.id ? " · 当前有效" : ""}</summary>
              {entry.id !== latest?.id && <Feedback grade={entry.grade} maxScore={maxScore} />}
              <AssignmentFields fields={fields} answers={entry.answers} files={entry.files} activityId={activity.id} readOnly />
            </details>)}
          </section>}
          {!canSubmit && status.hasDraft && latest && <details className={styles.history}>
            <summary>未提交的草稿 · 不计入提交记录</summary>
            <AssignmentFields fields={fields} answers={work.answers} files={work.files} activityId={activity.id} readOnly />
          </details>}
        </div>
      </div>
    </div>
  </StudentShell>;
}
