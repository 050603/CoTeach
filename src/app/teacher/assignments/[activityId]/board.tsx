"use client";

import Link from "next/link";
import { useState, useEffect } from "react";
import { CalendarClock, ChevronRight, Download, FileSearch, MonitorPlay, PenLine, RefreshCw, Settings2 } from "lucide-react";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import { PlatformLoading, PlatformError } from "@/components/platform/platform-feedback";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { AssignmentAttempt, AssignmentBoard, AssignmentInfo, AssignmentRow, TeacherAssignmentAction } from "@/lib/assignments/contract";
import { readAssignmentHistory } from "@/lib/assignments/client";
import { readAssignmentPage } from "@/lib/assignments/page-read";
import { AssignmentProgress, boardUrl, matches, shortDate, statusLabel, revealSelectedRow, StudentSearch, StudentWork, useAssignmentBoard, useWorkHistory } from "@/components/assignments/teacher-work";
import styles from "@/components/assignments/teacher.module.css";

function collectionLabel(activity: AssignmentInfo, now:number) {
  if (activity.readOnly) return "已归档";
  if (activity.collectionBlockedBy === "finished") return "教学班已结束";
  if (activity.collectionBlockedBy === "course") return "教学班未开放";
  if (activity.collectionBlockedBy === "chapter") return "章节未开放";
  if (!activity.isOpen) return "暂未开放";
  if (activity.opensAt && Date.parse(activity.opensAt) > now) return shortDate(activity.opensAt) + " 开放";
  if (activity.config.dueAt && Date.parse(activity.config.dueAt) <= now) return "已截止";
  return "收集中";
}

const filters = ["应交","已交","未交","待批阅"] as const;
const latest = (row: AssignmentRow) => row.latest ?? row.attempts[0];

function BoardWork({ activity, row, history, attemptId, chooseAttempt }: {
  activity: AssignmentInfo; row: AssignmentRow; history: ReturnType<typeof useWorkHistory>;
  attemptId: string; chooseAttempt: (id: string) => void;
}) {
  const [attempts, setAttempts] = useState<AssignmentAttempt[] | null>(row.latest ? null : row.attempts);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const { enrollmentId } = row;
  const summaryOnly = Boolean(row.latest);
  useEffect(() => {
    if (!summaryOnly) return;
    const controller = new AbortController();
    let active = true;
    void readAssignmentPage(controller, signal => readAssignmentHistory(activity.id, enrollmentId, signal))
      .then(result => {
        if (!result.length) throw new Error("该学生的提交已变更，请刷新收交情况。");
        if (active) setAttempts(result);
      })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "读取学生作业失败。"); });
    return () => { active = false; controller.abort(); };
  }, [activity.id, enrollmentId, summaryOnly, retry]);
  if (error) return <PlatformError message={error} onRetry={() => { setError(""); setRetry(value => value + 1); }} />;
  if (!attempts) return <PlatformLoading label="正在读取学生作业…" />;
  const attempt = attempts.find(item => item.id === attemptId) ?? attempts[0];
  return <StudentWork history={history} row={{ ...row, attempts }} activity={activity} attempt={attempt} chooseAttempt={chooseAttempt} />;
}

export default function Board({ id, initial, initialNow }: { id: string; initial?: AssignmentBoard; initialNow?: number }) {
  const {data,error,busy,refresh,write} = useAssignmentBoard(id, "board", initial);
  const [filter, setFilter] = useState<typeof filters[number]>("应交");
  const [sort, setSort] = useState("roster");
  const [search, setSearch] = useState("");
  const [studentId, setStudent] = useState("");
  const [attemptId, setAttempt] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [scope, setScope] = useState<"class"|"individual">();
  const [notice, setNotice] = useState("");
  const history = useWorkHistory();
  const activity = data?.activity;
  const students = data?.students ?? [];
  const submitted = students.filter(latest);
  const fileCount = submitted.reduce((total, row) => total + (row.latest?.fileCount ?? row.attempts[0].files.length), 0);
  const groups = {应交:students,已交:submitted,未交:students.filter(row=>!latest(row)),待批阅:submitted.filter(row=>!latest(row)?.grade)};
  const rows = groups[filter].filter(row=>matches(row,search));
  if (sort === "time") rows.sort((a,b)=>(latest(b)?.submittedAt ?? "").localeCompare(latest(a)?.submittedAt ?? ""));
  if (sort === "name" || sort === "username") rows.sort((a,b)=>a[sort].localeCompare(b[sort],"zh-CN",{numeric:true}));
  const selected = rows.find(row=>row.enrollmentId === studentId) ?? rows.find(latest) ?? rows[0];
  const attempt = selected && latest(selected);
  const selectedRows = students.filter(row=>checked.includes(row.enrollmentId));
  const base = boardUrl(id);
  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="classes" themeClassName={teacherLibraryThemeClassName} backHref={activity ? "/teacher/classes/" + encodeURIComponent(activity.offeringId) : "/teacher/classes"} backLabel="返回课程目录"/>
    <div className={styles.page}>
      {error && <PlatformError message={error} onRetry={refresh}/>}
      {!activity ? (!error && <PlatformLoading label="正在读取作业…"/>) : <>
        <div className={styles.heading}>
          <div className={styles.title}><h1>{activity.title}</h1>
            <div className={styles.meta}>
              <CollectionTime activity={activity} initialNow={initialNow}/>
              <span><CalendarClock size={16} aria-hidden="true"/>{activity.config.dueAt ? shortDate(activity.config.dueAt) + " 截止" : "不限截止时间"}</span>
              {!activity.readOnly && <button type="button" onClick={()=>setScope("class")}>调整截止时间</button>}
            </div>
          </div>
          <nav className={styles.actions} aria-label="作业操作">
            {!activity.readOnly && <Link className={styles.textButton} href={base + "/edit"}><Settings2 size={16}/>编辑作业</Link>}
            {fileCount > 0 && <a className={styles.button} href={`/api/platform/activities/${encodeURIComponent(id)}/assignment/export`}
              title={`导出每位学生最近一次正式提交的文件，共 ${fileCount} 个`}><Download size={17}/>导出全班文件</a>}
            <Link className={styles.primary} href={base + "/grading"}><PenLine size={17}/>作业批阅</Link>
            <Link className={styles.button} href={base + "/present"}><MonitorPlay size={18}/>课堂讲评</Link>
          </nav>
        </div>
        {notice && <p role="status" className={styles.notice}>{notice}</p>}
        <div className={styles.boardSurface}>
        <div className={styles.metrics} role="group" aria-label="收交情况">
          {filters.map(key=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>{setFilter(key);setAttempt("");}}>
            {key}<strong>{groups[key].length}</strong>
          </button>)}
          <AssignmentProgress label="收交进度" count={submitted.length} total={students.length}/>
          <button type="button" aria-label="刷新收交情况" title="刷新收交情况" onClick={refresh}><RefreshCw size={16}/></button>
        </div>
        <div className={styles.layout}>
          <section className={styles.roster} aria-label="学生名单">
            <div className={styles.tools}>
              <StudentSearch search={search} setSearch={setSearch}/>
              <select aria-label="排序" value={sort} onChange={event=>setSort(event.target.value)}>
                <option value="roster">默认顺序</option><option value="time">最新提交</option><option value="name">按姓名</option><option value="username">按学号</option>
              </select>
            </div>
            {checked.length > 0 && <div className={styles.selection}>
              <button type="button" onClick={()=>setChecked([])}>清空选择</button>
              <button className={styles.button} onClick={()=>setScope("individual")} disabled={!selectedRows.length || busy}>为 {selectedRows.length} 人延期</button>
            </div>}
            <div className={styles.rows}>
              {!rows.length && <p className={styles.empty}>{!students.length ? "还没有学生加入教学班" : "没有符合条件的学生"}</p>}
              {rows.map(row=><div className={styles.row} data-active={selected===row} ref={selected===row ? revealSelectedRow : undefined} key={row.enrollmentId}>
                {!activity.readOnly && activity.config.dueAt && <label className={styles.check} title="选择学生延期"><input type="checkbox" aria-label={"选择" + row.name + "延期"} checked={checked.includes(row.enrollmentId)} onChange={e=>setChecked(e.target.checked ? [...checked,row.enrollmentId] : checked.filter(item=>item!==row.enrollmentId))}/></label>}
                <button type="button" className={styles.student} aria-pressed={selected===row} onClick={()=>{setStudent(row.enrollmentId);setAttempt("");}}>
                  <span><strong>{row.name}</strong><small>{row.username}</small>{row.extended && row.dueAt && <small>延期至 {shortDate(row.dueAt)}</small>}</span>
                  <span className={styles.rowStatus} data-state={statusLabel(latest(row))}><span>{statusLabel(latest(row))}</span>{latest(row) && <small>{shortDate(latest(row).submittedAt)}</small>}</span>
                  <ChevronRight size={16} aria-hidden="true"/>
                </button>
              </div>)}
            </div>
            {!activity.readOnly && activity.config.dueAt && !checked.length && rows.length > 0 && <p className={styles.hint}>勾选学生可单独延期</p>}
          </section>
          {selected && attempt ? <BoardWork key={JSON.stringify([selected.enrollmentId, attempt.id, attempt.grade?.version])}
              history={history} row={selected} activity={activity} attemptId={attemptId} chooseAttempt={setAttempt}/>
            : <div className={styles.blank}><FileSearch size={36} strokeWidth={1.5} aria-hidden="true"/>{selected ? selected.name + " 尚未提交作业" : "暂无可浏览的作品"}</div>}
        </div>
        </div>
        {scope && <Deadline activity={activity} selected={scope==="individual" ? selectedRows : []} write={write}
          onClose={()=>setScope(undefined)} onSaved={()=>{setScope(undefined);setChecked([]);setNotice("截止时间已更新。");}}/>}
      </>}
    </div>
  </TeacherPlatformPage>;
}

function CollectionTime({ activity, initialNow }: { activity: AssignmentInfo; initialNow?: number }) {
  const [now,setNow] = useState(() => initialNow ?? Date.now());
  useEffect(()=>{
    const timer = window.setInterval(()=>setNow(Date.now()),10000);
    return ()=>window.clearInterval(timer);
  },[]);
  const label = collectionLabel(activity, now);
  return <strong data-open={label === "收集中"}>{label}</strong>;
}

function Deadline({activity, selected, write, onClose, onSaved}: {
  activity:AssignmentInfo; selected:AssignmentRow[]; write:(action:TeacherAssignmentAction)=>Promise<AssignmentBoard>;
  onClose:()=>void; onSaved:()=>void;
}) {
  const [version] = useState(activity.version);
  const [rows] = useState(selected);
  const personal = rows.length > 0;
  const [time, setTime] = useState(()=>{
    const due = rows[0]?.dueAt ?? activity.config.dueAt;
    return due ? new Date(Date.parse(due)+8*3600000).toISOString().slice(0,16) : "";
  });
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState("");
  async function save(value:string) {
    setSaving(true);setError("");
    try {
      const dueAt = value ? new Date(value + "+08:00").toISOString() : null;
      await write(personal ? {action:"extend", enrollmentIds:rows.map(row=>row.enrollmentId),dueAt} : {action:"deadline",version,dueAt});
      onSaved();
    } catch (reason) {setError(reason instanceof Error ? reason.message : "保存失败");}
    finally {setSaving(false);}
  }
  return <Dialog open onOpenChange={open=>{if (!open && !saving) onClose();}}>
    <DialogContent className={"pbl-platform-theme " + teacherLibraryThemeClassName}>
      <DialogTitle>{personal ? "为指定学生延期" : "调整全班截止时间"}</DialogTitle>
      <DialogDescription>{personal ? rows.map(row=>row.name).join("、") : activity.title}</DialogDescription>
      <form className={styles.form} onSubmit={event=>{event.preventDefault();void save(time);}}>
        <label>截止时间（北京时间）<input type="datetime-local" required value={time} onChange={event=>setTime(event.target.value)}/></label>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <div className={styles.actions}>
          {(!personal || rows.some(row=>row.extended)) && <button type="button" className={styles.button} disabled={saving} onClick={()=>save("")}>{personal ? "取消个人延期" : "取消截止时间"}</button>}
          <button type="submit" className={styles.primary} disabled={saving}>{saving ? "保存中…" : "保存"}</button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
