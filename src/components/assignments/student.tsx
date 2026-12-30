"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useUnsavedNavigation } from "@/hooks/use-unsaved-navigation";
import { browserAppPathname } from "@/lib/browser/campus-path";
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
  const router = useRouter();
  const [departure, setDeparture] = useState<{ proceed: () => void }>();
  const [data, setData] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [work, setWork] = useState(() => editable(initial));
  const [acknowledged, setAcknowledged] = useState(work.answers);
  const [uploading, setUploading] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [draftFailed, setDraftFailed] = useState(false);
  const [conflict, setConflict] = useState<StudentAssignment>();
  const [validation, setValidation] = useState("");
  const server = useRef(initial);
  const draftRequest = useRef<Promise<boolean> | null>(null);
  const retry = useRef<StudentAssignmentAction | null>(null);
  const { activity, status, attempts } = data;
  const { fields, materials, maxScore } = activity.config;
  const latest = attempts[0];
  const dirty = work.answers !== acknowledged;
  const pendingChanges = dirty || savingDraft || Boolean(uploading) || submitting;
  const canSubmit = status.canSubmit && !activity.readOnly;
  const hasRevision = Boolean(latest && canSubmit && (status.hasDraft || dirty));
  const showSavedDraft = status.hasDraft && !dirty;

  const write = useCallback(async (action: StudentAssignmentAction["action"], answers: AssignmentAnswers) => {
    const id = server.current.activity.id;
    const previous = retry.current;
    function accept(saved: StudentAssignment, snapshot: AssignmentAnswers) {
      if ((saved.lastRequestId && saved.lastRequestId !== retry.current?.requestId) || saved.activity.version !== server.current.activity.version) {
        throw Object.assign(new Error("作业已更新，请核对最新版本。"), { status: 409, code: "VERSION_CONFLICT" });
      }
      server.current = saved;
      retry.current = null;
      setAcknowledged(snapshot);
      setData(saved);
      setError("");
    }
    try {
      if (previous) {
        const same = previous.action === action && previous.answers === answers;
        // Replay the exact lost draft ACK before basing another edit on it.
        // An autosave must never initiate a previously failed formal hand-in.
        if (same || previous.action === "draft") {
          accept(await writeStudentAssignment(id, previous), previous.answers);
          if (same) return true;
        } else {
          const latest = await readStudentAssignment(id);
          if (latest.lastRequestId === previous.requestId) accept(latest, previous.answers);
        }
      }
      const current = server.current;
      const request = {
        action, answers, version: current.activity.version, draftVersion: current.draft?.version ?? 0,
        latestId: current.attempts[0]?.id ?? null, requestId: clientUUID(),
      };
      retry.current = request;
      accept(await writeStudentAssignment(id, request), answers);
      return true;
    } catch (reason) {
      const failure = reason as { status?: number; code?: string };
      if (failure?.status && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status)) retry.current = null;
      if (failure?.code === "VERSION_CONFLICT") {
        const latest = await readStudentAssignment(id).catch(() => undefined);
        if (latest) {
          setConflict(latest);
          setError("作业已有更新。本页内容已保留，请核对后选择要继续使用的版本。");
          return false;
        }
      }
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

  useUnsavedNavigation({
    dirty: pendingChanges || Boolean(conflict),
    navigate: href => router.push(browserAppPathname(href)),
    onRequest: request => {
      // Upload errors are owned by the file picker. Let the student review
      // its result before requesting navigation again.
      if (uploading) { setValidation("请等待文件上传完成后再离开。"); return; }
      setDeparture(request);
    },
  });

  useEffect(() => {
    if (savingDraft || submitting || uploading || error || conflict) return;
    if (departure && !dirty) {
      const resume = window.setTimeout(() => {
        setDeparture(undefined);
        departure.proceed();
      }, 0);
      return () => window.clearTimeout(resume);
    }
    if (!dirty || !canSubmit) return;
    // Each ACK rechecks the rendered draft. If the student typed during the
    // request, flush that newer snapshot with the just-confirmed version.
    const id = window.setTimeout(saveDraft, departure ? 0 : 800);
    return () => window.clearTimeout(id);
  }, [dirty, canSubmit, savingDraft, submitting, uploading, error, conflict, saveDraft, departure]);

  // Refresh after a return from another tab or a deadline. Avoid polling, and never
  // overwrite the text being edited with a concurrent response from another tab.
  useEffect(() => {
    if (pendingChanges || error || conflict) return;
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
  }, [activity.id, status.dueAt, pendingChanges, error, conflict]);

  function change(id: string, value: string | string[], files: AssignmentFileInfo[] = []) {
    if (error) setDeparture(undefined);
    setWork(current => ({
      outdated: current.outdated,
      answers: { ...current.answers, [id]: value },
      files: [...current.files, ...files],
    }));
    setValidation("");
    if (!conflict) setError("");
  }

  function resolveConflict(latest: StudentAssignment, keepLocal: boolean) {
    setDeparture(undefined);
    const remote = editable(latest);
    server.current = latest;
    setData(latest);
    setAcknowledged(remote.answers);
    if (!keepLocal) setWork(remote);
    setConflict(undefined);
    setError("");
    setValidation("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || submitting || uploading || conflict) return;
    setDeparture(undefined);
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
              readOnly={!canSubmit} uploading={uploading} onPending={field => {
                setDeparture(undefined);
                setUploading(field);
                setValidation("");
              }} onChange={change} />}
            {conflict && <section className={styles.warning} aria-label="服务器上的最新版本">
              <h3>服务器上的最新版本</h3>
              <AssignmentFields fields={conflict.activity.config.fields} activityId={activity.id} readOnly {...editable(conflict)} />
              <button type="button" className={styles.retry} disabled={Boolean(uploading)} onClick={() => resolveConflict(conflict, false)}>使用服务器版本</button>
              {conflict.status.canSubmit && !conflict.activity.readOnly && JSON.stringify(conflict.activity.config.fields) === JSON.stringify(fields) &&
                <button type="button" className={styles.retry} disabled={Boolean(uploading)} onClick={() => resolveConflict(conflict, true)}>用本页内容保存新草稿</button>}
            </section>}
            {canSubmit && <div className={styles.submitBar}>
              <div>
                {error || validation ? <p role="alert" className={styles.error}>{error || validation}</p> : null}
                {error && draftFailed && !conflict && <button type="button" className={styles.retry} disabled={savingDraft || submitting} onClick={() => { setDeparture(undefined); saveDraft(); }}>重试保存草稿</button>}
                <p role={latest && !hasRevision && !saving ? undefined : "status"} className={styles.saveState} data-saved={showSavedDraft && !saving}>
                  {!saving && !dirty && <CloudCheck size={16} aria-hidden="true" />}{message}
                </p>
              </div>
              <button type="submit" disabled={submitting || Boolean(uploading) || Boolean(conflict) || Boolean(latest && !hasRevision)} className={`pbl-action-button ${styles.submit}`}>
                {submitting ? "正在提交…" : latest ? "更新提交" : "提交作业"}<ArrowUpRight size={17} aria-hidden="true" />
              </button>
            </div>}
            {departure && !saving && (error || (dirty && !canSubmit)) && <div className={styles.warning} role="group" aria-label="离开作业">
              <p>本页修改还没有确认保存，离开后可能丢失。</p>
              <button type="button" className={styles.retry} onClick={() => setDeparture(undefined)}>留在本页</button>
              <button type="button" className={styles.retry} onClick={departure.proceed}>放弃本页修改并离开</button>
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
