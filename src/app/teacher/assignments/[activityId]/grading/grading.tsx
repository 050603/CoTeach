"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useUnsavedNavigation } from "@/hooks/use-unsaved-navigation";
import { browserAppPathname } from "@/lib/browser/campus-path";
import { ChevronRight, PenLine, Send } from "lucide-react";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import { PlatformError, PlatformLoading } from "@/components/platform/platform-feedback";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AssignmentProgress, boardUrl, matches, statusLabel, revealSelectedRow, StudentSearch, StudentWork, useAssignmentBoard, useWorkHistory } from "@/components/assignments/teacher-work";
import type { AssignmentBoard, AssignmentRow } from "@/lib/assignments/contract";
import { updateBoard } from "@/lib/assignments/client";
import styles from "@/components/assignments/teacher.module.css";

export default function GradingPage({ id, initial }: { id: string; initial?: AssignmentBoard }) {
  const {data,error,refresh} = useAssignmentBoard(id, "grading", initial);
  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="classes" themeClassName={teacherLibraryThemeClassName} backHref={boardUrl(id)} backLabel="返回作业看板"/>
    <div className={styles.page}>
      {error ? <PlatformError message={error} onRetry={refresh}/> : !data ? <PlatformLoading label="正在打开作业批阅…"/> :
        <Grading initial={data}/>}
    </div>
  </TeacherPlatformPage>;
}

function draftFor(row?:AssignmentRow) {
  const attempt = row?.attempts[0];
  const grade = attempt?.grade;
  return {id:attempt?.id, score:grade ? String(grade.score) : "", comment:grade?.comment ?? "", version:grade?.version ?? 0};
}

function Grading({initial}:{initial:AssignmentBoard}) {
  const router = useRouter();
  const afterWrite = useRef<(() => void) | null>(null);
  const [board,setBoard] = useState(initial);
  const [draft,setDraft] = useState(()=>draftFor(initial.students.find(row=>row.attempts[0] && !row.attempts[0].grade) ?? initial.students.find(row=>row.attempts.length)));
  const [search,setSearch] = useState("");
  const [pending,setPending] = useState(false);
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [batch,setBatch] = useState(false);
  const [autoSaving,setAutoSaving] = useState(false);
  const writing = useRef(false);
  const history = useWorkHistory();
  const {activity} = board;
  const rows = board.students.filter(row=>row.attempts.length);
  const selected = rows.find(row=>row.attempts[0].id === draft.id);
  const attempt = selected?.attempts[0];
  const grade = attempt?.grade;
  const remaining = rows.filter(row=>!row.attempts[0].grade);
  const unpublished = rows.filter(row=>row.attempts[0].grade && !row.attempts[0].grade.publishedAt);
  const visible = rows.filter(row=>(!pending || !row.attempts[0].grade) && matches(row,search));
  const dirty = draft.score !== (grade ? String(grade.score) : "") || draft.comment !== (grade?.comment ?? "");
  const max = activity.config.maxScore;
  const valid = draft.score.trim().length > 0 && Number.isFinite(Number(draft.score)) && +draft.score >= 0 && +draft.score <= max;
  const readOnly = activity.readOnly;
  const scoreRef = useRef<HTMLInputElement>(null);

  const save = useCallback(async (automatic=false) => {
    if (!dirty) return board;
    if (!valid) {setError("请填写 0 到 " + max + " 之间的分数。");return null;}
    if (writing.current || !draft.id || readOnly) return null;
    writing.current = true;
    setBusy(true);setAutoSaving(automatic);setError("");setNotice("");
    try {
      const next = await updateBoard(activity.id,{action:"grade",submissionId:draft.id,score:+draft.score,comment:draft.comment,version:draft.version});
      const current = next.students.find(row=>row.attempts[0]?.id===draft.id);
      if (!current) throw new Error("该生刚刚更新了作业，请刷新后核对新版本。");
      setBoard(next);
      // A slow background save must not erase the keystrokes entered during the request.
      const stored = draftFor(current);
      setDraft(editing=>editing===draft ? stored : {...editing,version:stored.version});
      setNotice("草稿已保存");
      return next;
    } catch (reason) {setError(reason instanceof Error ? reason.message : "保存失败，请重试。");return null;}
    finally {writing.current=false;setBusy(false);setAutoSaving(false);}
  }, [activity.id,board,dirty,draft,max,readOnly,valid]);

  useEffect(()=>{
    if (!dirty || busy || !valid || error || readOnly) return;
    const timer = window.setTimeout(()=>void save(true),1000);
    return ()=>window.clearTimeout(timer);
  },[dirty,busy,error,valid,readOnly,save]);
  useUnsavedNavigation({
    dirty: dirty || busy,
    navigate: href => router.push(browserAppPathname(href)),
    onRequest: ({ proceed }) => {
      afterWrite.current = proceed;
      if (!writing.current && !busy) void save().then(saved => {
        const resume = afterWrite.current;
        afterWrite.current = null;
        if (saved) resume?.();
      });
    },
  });
  useEffect(() => {
    if (busy || !afterWrite.current) return;
    // A background save may have acknowledged an older edit. Flush the new
    // draft with the returned grade version before resuming the original link.
    const proceed = afterWrite.current;
    afterWrite.current = null;
    if (!error) queueMicrotask(() => { void save().then(saved => { if (saved) proceed(); }); });
  }, [busy, error, save]);

  async function pick(id:string) {
    const next = await save();
    if (!next) return;
    const row = next.students.find(item=>item.enrollmentId === id);
    if (row) {setDraft(draftFor(row));setNotice("");setError("");}
  }
  async function advance() {
    if (!valid) {setError("请填写 0 到 " + max + " 之间的分数。");return;}
    const next = await save();
    if (!next) return;
    const start = next.students.findIndex(row=>row.attempts[0]?.id===draft.id);
    const candidates = [...next.students.slice(start+1),...next.students.slice(0,start)]
      .filter(row=>row.attempts.length && matches(row,search));
    const row = candidates.find(item=>!item.attempts[0].grade) ?? (!pending ? candidates[0] : undefined);
    if (!row) {setNotice("当前列表已批阅完成。");return;}
    setDraft(draftFor(row));setNotice("已保存上一份评分。");setError("");
    window.requestAnimationFrame(()=>{scoreRef.current?.focus();scoreRef.current?.select();});
  }
  async function publish(all:boolean) {
    if (writing.current || readOnly) return;
    const next = await save();
    if (!next) {setBatch(false);return;}
    const grades = next.students.flatMap(row=>{
      const item = row.attempts[0];
      return item?.grade && !item.grade.publishedAt && (all || item.id === draft.id)
        ? [{submissionId:item.id,version:item.grade.version}] : [];
    });
    if (!grades.length) {setBatch(false);return;}
    writing.current=true; setBusy(true); setError("");
    try {
      const result = await updateBoard(activity.id,{action:"publish",grades});
      setBoard(result);
      const current = result.students.find(row=>row.attempts[0]?.id === draft.id);
      setDraft(draftFor(current ?? result.students.find(row=>row.attempts.length)));
      setNotice("已发布 " + grades.length + " 份成绩。");
    } catch (reason) {setError(reason instanceof Error ? reason.message : "发布失败，请重试。");}
    finally {writing.current=false; setBusy(false); setBatch(false);}
  }
  function edit(changes:{score?:string;comment?:string}) {
    setDraft(previous=>({...previous,...changes}));setError("");setNotice("");
  }
  return <>
    <div className={styles.heading}>
      <div className={styles.title}><h1>作业批阅</h1><span>{activity.title}</span></div>
      <div className={styles.actions}>
        <AssignmentProgress label="已批阅" count={rows.length - remaining.length} total={rows.length}/>
        {!readOnly && <button type="button" className={styles.button} onClick={()=>setBatch(true)} disabled={busy || dirty || !unpublished.length}>
          <Send size={16}/>批量发布成绩（{unpublished.length}）
        </button>}
      </div>
    </div>
    {!rows.length ? <p className={styles.blank}>还没有学生提交作业。</p> :
      <div className={styles.grading}>
        <section className={styles.roster} aria-label="批阅名单">
          <div className={styles.tools}><StudentSearch search={search} setSearch={setSearch}/></div>
          <label className={styles.only}><input type="checkbox" checked={pending} onChange={event=>setPending(event.target.checked)}/>只看待批阅（{remaining.length}）</label>
          <div className={styles.rows}>
            {!visible.length && <p className={styles.empty}>没有符合条件的作业</p>}
            {visible.map(row=>{
              const item = row.attempts[0];
              return <div key={row.enrollmentId} className={styles.row} data-active={row===selected} ref={row===selected ? revealSelectedRow : undefined}>
                <button className={styles.student} type="button" disabled={busy} aria-pressed={selected===row} onClick={()=>pick(row.enrollmentId)}>
                  <span><strong>{row.name}</strong><small>{row.username}</small></span>
                  <span className={styles.rowStatus} data-state={statusLabel(item)}>{item.grade && <strong>{item.grade.score} 分</strong>}<small>{statusLabel(item)}</small></span>
                </button>
              </div>;
            })}
          </div>
        </section>
        {attempt && selected && <>
          <StudentWork activity={activity} row={selected} attempt={attempt} history={history}/>
          <form className={styles.grades} onSubmit={event=>{event.preventDefault();void advance();}}
            onKeyDown={event=>{if ((event.metaKey || event.ctrlKey) && event.key==="Enter") {event.preventDefault();if (!busy && !readOnly) void advance();}}}>
            <div className={styles.form}>
              <h2><PenLine size={17} aria-hidden="true"/>教师批阅</h2>
              <div className={styles.identity}>
                <span aria-hidden="true">{Array.from(selected.name)[0]}</span>
                <div><strong>{selected.name}</strong><small>{selected.username}</small></div>
              </div>
              <label>分数<span className={styles.scoreBox} data-pbl-focus-surface="">
                <input ref={scoreRef} aria-label={"分数（满分 " + max + "）"} placeholder="—" required type="number" inputMode="decimal" min={0} max={max} step="any" value={draft.score}
                onChange={event=>edit({score:event.target.value})} disabled={busy && !autoSaving} readOnly={readOnly}/>
                <span aria-hidden="true">/ {max}</span>
              </span></label>
              <label className={styles.comment}>评语（选填）<textarea placeholder={readOnly ? "" : "填写给学生的反馈"} rows={5} maxLength={5000} value={draft.comment} disabled={busy && !autoSaving} readOnly={readOnly} onChange={event=>edit({comment:event.target.value})}/></label>
              {error && <p role="alert" className={styles.error}>{error}</p>}
              <p className={styles.subtle} role="status">{readOnly ? "教学班已归档，仅供查看。" : busy ? "正在保存…" : dirty ? "有未保存的修改" : notice || statusLabel(attempt)}</p>
            </div>
            {!readOnly && <div className={styles.gradeActions}>
              <button type="submit" className={styles.primary} disabled={busy} aria-keyshortcuts="Control+Enter Meta+Enter" title="Ctrl / ⌘ + Enter">保存并下一位<ChevronRight size={16}/></button>
              <button type="button" className={styles.button} disabled={busy || !valid || (!dirty && Boolean(grade?.publishedAt))} onClick={()=>publish(false)}>发布本人成绩</button>
              {error && dirty && <button type="button" className={styles.button} onClick={()=>{setDraft(draftFor(selected));setError("");}}>放弃本次修改</button>}
            </div>}
          </form>
        </>}
      </div>}
    <Dialog open={batch} onOpenChange={setBatch}>
      <DialogContent className={"pbl-platform-theme "+teacherLibraryThemeClassName}>
        <DialogTitle>发布全班已批阅成绩？</DialogTitle>
        <DialogDescription>{unpublished.length} 名学生将可以查看本人的分数和评语。尚未批阅的作业不受影响。</DialogDescription>
        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={()=>setBatch(false)} disabled={busy}>取消</button>
          <button type="button" className={styles.primary} disabled={busy} onClick={()=>publish(true)}>确认发布</button>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
