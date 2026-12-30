"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileText, Presentation, Search } from "lucide-react";
import { useWorkspacePageTiming } from "@/hooks/use-workspace-page-timing";
import { recordWorkspaceRequest } from "@/lib/observability/workspace-page-timing";
import { readAssignmentPage } from "@/lib/assignments/page-read";
import { readBoard, updateBoard } from "@/lib/assignments/client";
import {
  assignmentExtensions, assignmentFileUrl, type AssignmentAttempt, type AssignmentBoard, type AssignmentBoardMode, type AssignmentInfo, type AssignmentRow, type TeacherAssignmentAction,
} from "@/lib/assignments/contract";
import { AssignmentFileViewer, type AdjacentPreviews, type ViewerPositions } from "./viewer";
import styles from "./teacher.module.css";

const pages = {
  board: "teacher.assignment", grading: "teacher.assignmentGrading", present: "teacher.assignmentPresent",
} as const;

export function useAssignmentBoard(id: string, mode: AssignmentBoardMode, initial?: AssignmentBoard) {
  const [data, setData] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const writing = useRef(false);
  useWorkspacePageTiming(pages[mode], data ? (data.students.length ? "content" : "empty") : error ? "error" : null, Boolean(initial));

  const refresh = useCallback(async () => {
    // Never let a polling tick invalidate a slower read that is still making progress.
    if (writing.current || pending.current) return;
    const current = new AbortController();
    pending.current = current;
    try {
      recordWorkspaceRequest(pages[mode]);
      const next = await readAssignmentPage(current, signal => readBoard(id, mode, signal));
      if (pending.current === current) { setData(next); setError(""); }
    } catch (reason) {
      if (pending.current === current) setError(reason instanceof Error ? reason.message : "加载失败，请重试。");
    } finally {
      if (pending.current === current) pending.current = null;
    }
  }, [id, mode]);
  useEffect(() => {
    let active = true;
    if (!initial) queueMicrotask(() => { if (active) void refresh(); });
    const timer = mode === "board" ? window.setInterval(() => { if (!document.hidden) void refresh(); }, 12_000) : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [initial, mode, refresh]);
  async function write(input:TeacherAssignmentAction) {
    if (writing.current) throw new Error("请等待上一次保存完成。");
    writing.current = true;
    pending.current?.abort();
    pending.current = null;
    setBusy(true);
    try {
      const next = await updateBoard(id,input);
      setData(next); setError("");
      return next;
    } finally {writing.current = false; setBusy(false);}
  }
  return {data,error,busy,refresh,write};
}

const date = new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export const shortDate = (value:string) => date.format(new Date(value));
export const boardUrl = (id:string) => "/teacher/assignments/" + encodeURIComponent(id);
export const statusLabel = (attempt?:{grade: {publishedAt:string|null} | null}) => !attempt ? "未提交" : !attempt.grade ? "待批阅" : attempt.grade.publishedAt ? "已发布" : "待发布";

// Keep keyboard/scoring navigation visible without scrolling the whole workbench.
export function revealSelectedRow(node: HTMLDivElement | null) {
  const list = node?.parentElement;
  if (!node || !list || !list.clientHeight) return;
  const top = node.offsetTop;
  const bottom = top + node.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

export function AssignmentProgress({label, count, total}: {label:string; count:number; total:number}) {
  return <div className={styles.progress}>
    <span>{label} <strong>{count}</strong> / {total}</span>
    {total > 0 && <progress aria-label={label} max={total} value={count}/>}
  </div>;
}

export function StudentSearch({search, setSearch, namesOnly, disabled}: {
  search:string; setSearch:(text:string)=>void; namesOnly?:boolean; disabled?:boolean;
}) {
  const prompt = namesOnly ? "搜索学生姓名" : "搜索姓名或学号";
  return <label className={styles.search} data-pbl-focus-surface=""><Search size={17} aria-hidden="true"/><input aria-label={prompt} placeholder={prompt}
    value={search} type="search" disabled={disabled} onChange={event=>setSearch(event.target.value)}/></label>;
}

export function matches(row:AssignmentRow, search:string, namesOnly=false) {
  return (namesOnly ? row.name : row.name + " " + row.username).toLowerCase().includes(search.trim().toLowerCase());
}

export function useWorkHistory() {
  const [positions] = useState<ViewerPositions>(() => new Map());
  const [selections, setSelections] = useState<Record<string,string>>({});
  return {positions,selections,select:(id:string,key:string)=>setSelections(current=>({...current,[id]:key}))};
}
type History = ReturnType<typeof useWorkHistory>;

export function preferredFile(attempt: AssignmentAttempt, choice?: string, presenting = false) {
  if (choice === "text") return undefined;
  return attempt.files.find(file=>file.id === choice)
    ?? (presenting ? attempt.files.find(file=>/\.pptx?$/i.test(file.name) && file.status === "ready") : undefined)
    ?? attempt.files.find(file=>file.status === "ready") ?? attempt.files[0];
}

function materialLabel(name:string, label:string | undefined, index:number, presenting:boolean) {
  if (!presenting) return label ? label + " · " + name : name;
  // A filename can include a person's name or student number.
  const extension = name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const format = extension && assignmentExtensions.includes(extension) ? " · " + extension.toUpperCase() : "";
  return (label || "附件") + " " + (index + 1) + format;
}

export function StudentWork({activity, row, attempt, chooseAttempt, history, presenting = false, adjacent}: {
  activity:AssignmentInfo; row:AssignmentRow; attempt:AssignmentAttempt; chooseAttempt?:(attemptId:string)=>void;
  history: History; presenting?:boolean; adjacent?:AdjacentPreviews;
}) {
  const fields = activity.config.fields.filter(field=>field.type !== "file" && attempt.answers[field.id]?.length);
  const file = preferredFile(attempt,history.selections[attempt.id],presenting);
  const textKey = "text-" + attempt.id;
  const labels = new Map<string,string>();
  for (const field of activity.config.fields) {
    const value = attempt.answers[field.id];
    if (field.type === "file" && Array.isArray(value)) for (const id of value) labels.set(id,field.label);
  }
  const textScroll = useCallback((node:HTMLDivElement | null) => {
    if (node) node.scrollTop = history.positions.get(textKey)?.scrollTop ?? 0;
  }, [history.positions,textKey]);
  return <section className={styles.work} aria-label="作品预览">
    <div className={styles.workHeader} data-work-header="">
      {!presenting && <>
        <strong className={styles.author}>{row.name}</strong>
        {chooseAttempt && row.attempts.length > 1
          ? <select aria-label="提交版本" value={attempt.id} onChange={e=>chooseAttempt(e.target.value)}>
            {row.attempts.map(item=><option key={item.id} value={item.id}>第 {item.sequence} 次 · {shortDate(item.submittedAt)}</option>)}
          </select>
          : <span className={styles.subtle}>第 {attempt.sequence} 次提交 · {shortDate(attempt.submittedAt)}</span>}
      </>}
      {attempt.files.length > 0 && <div className={styles.materialPick}>
        {file && /\.pptx?$/i.test(file.name) ? <Presentation size={17} aria-hidden="true"/> : <FileText size={17} aria-hidden="true"/>}
        <select aria-label="切换材料" value={file?.id ?? "text"} className={styles.material} onChange={event=>{history.select(attempt.id,event.target.value); if (presenting) event.currentTarget.blur();}}>
          {fields.length > 0 && <option value="text">作业正文</option>}
          {attempt.files.map((item,index)=><option value={item.id} key={item.id}>
            {materialLabel(item.name, labels.get(item.id), index, presenting)}
            {item.status === "download" ? "（仅下载）" : ""}
          </option>)}
        </select>
      </div>}
      {!presenting && file && <a className={styles.icon} href={assignmentFileUrl(file.id,"teacher",true)} aria-label="下载原件" title="下载原件" download={file.name}><Download size={18}/></a>}
      {!presenting && chooseAttempt && attempt.grade && <div className={styles.historyGrade}>
        {statusLabel(attempt)} · {attempt.grade.score} / {activity.config.maxScore}
        {attempt.grade.comment && <span>　{attempt.grade.comment}</span>}
      </div>}
    </div>
    <div className={styles.workContent}>
      {file ? <AssignmentFileViewer file={file} role="teacher" positions={history.positions} presenting={presenting} adjacent={adjacent}/> :
        <div ref={textScroll} key={textKey} className={styles.answers} onScroll={event=>history.positions.set(textKey,{scrollTop:event.currentTarget.scrollTop})}>
          {fields.map(field=>{
            const answer=attempt.answers[field.id];
            return <div key={field.id}><h3>{field.label}</h3><p>{Array.isArray(answer) ? answer.join("、") : answer}</p></div>;
          })}
          {!fields.length && <p>没有可预览的正文或附件。</p>}
        </div>}
    </div>
  </section>;
}
