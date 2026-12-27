"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Maximize, Minimize, Play, Users, X } from "lucide-react";
import { useTeacherPresentation } from "@/hooks/use-teacher-presentation";
import { PlatformError, PlatformLoading } from "@/components/platform/platform-feedback";
import { teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import { boardUrl, matches, preferredFile, revealSelectedRow, StudentSearch, StudentWork, useAssignmentBoard, useWorkHistory } from "@/components/assignments/teacher-work";
import { AdjacentPreviews } from "@/components/assignments/viewer";
import type { AssignmentBoard, AssignmentFileInfo } from "@/lib/assignments/contract";
import styles from "@/components/assignments/teacher.module.css";

export default function Presentation({ id, initial }: { id: string; initial?: AssignmentBoard }) {
  const {data,error,refresh} = useAssignmentBoard(id, "present", initial);
  const [studentId,setStudent] = useState("");
  const [sort,setSort] = useState("number");
  const [search,setSearch] = useState("");
  const [list,setList] = useState(false);
  const [hidden,setHidden] = useState(false);
  const [adjacent] = useState(()=>new AdjacentPreviews());
  const idle = useRef<number | undefined>(undefined);
  const history = useWorkHistory();
  const {active,enter,exit,notice} = useTeacherPresentation();
  const students = useMemo(() => {
    const rows = data?.students.filter(student=>student.attempts.length) ?? [];
    // The presentation read already orders by student number without exposing it.
    if (sort === "reverse") rows.reverse();
    if (sort === "roster") rows.sort((a,b)=>(a.rosterOrder ?? 0) - (b.rosterOrder ?? 0));
    if (sort === "name") rows.sort((a,b)=>a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
    if (sort === "time") rows.sort((a,b)=>b.attempts[0].submittedAt.localeCompare(a.attempts[0].submittedAt));
    return rows;
  }, [data,sort]);
  const index = Math.max(0,students.findIndex(row=>row.enrollmentId===studentId));
  const row = students[index];
  const visible = students.map((student, order)=>({ student, order })).filter(({student})=>matches(student,search,true));
  const attempt = row?.attempts[0];

  useEffect(()=>{
    if (!active || list) return;
    const reveal = () => {
      setHidden(false);
      window.clearTimeout(idle.current);
      idle.current = window.setTimeout(()=>setHidden(true),2200);
    };
    reveal();
    const events = ["pointermove","pointerdown","keydown","focusin","wheel","touchstart"];
    events.forEach(event=>window.addEventListener(event,reveal,{passive:true}));
    return ()=>{window.clearTimeout(idle.current);events.forEach(event=>window.removeEventListener(event,reveal));};
  }, [active,list]);
  useEffect(()=>{
    // Let the selected viewer consume a warmed PDF before replacing the adjacent set.
    const timer = window.setTimeout(()=>{
      const files = [index-1,index+1].map(i=>{
        const adjacentAttempt = students[i]?.attempts[0];
        return adjacentAttempt && preferredFile(adjacentAttempt,history.selections[adjacentAttempt.id],true);
      }).filter((file):file is AssignmentFileInfo=>Boolean(file));
      adjacent.prepare(files);
    },350);
    return ()=>window.clearTimeout(timer);
  },[adjacent,index,students,history.selections]);
  useEffect(()=>()=>adjacent.prepare([]),[adjacent]);
  function choose(value:string) {setStudent(value);setList(false);setHidden(false);}
  function toggle() {setList(false); if (active) void exit(); else void enter();}
  const title = data?.activity.title ?? "课堂讲评";

  return <main className={styles.presentation + " " + teacherLibraryThemeClassName} data-full={active} data-list={list} data-idle={active && hidden && !list}>
    <header className={styles.presentHeader}>
      {!active && <Link href={boardUrl(id)} className={styles.icon} aria-label="返回作业看板"><ArrowLeft size={20}/></Link>}
      <button type="button" aria-label="学生列表" className={styles.listToggle} aria-expanded={list} onClick={()=>setList(!list)}><Users size={19}/>学生列表</button>
      <div className={styles.presentTitle}>
        {!active && <span className={styles.presentKind}>课堂讲评</span>}
        <h1>{title}</h1>
      </div>
      <div className={styles.switcher}>
        <button type="button" aria-label="上一位" disabled={index===0} onClick={()=>choose(students[index-1].enrollmentId)}><ChevronLeft size={20}/><span>上一位</span></button>
        {row && <div className={styles.speaker} aria-live="polite"><strong>{row.name}</strong>
          <span>{index + 1} / {students.length}</span>
        </div>}
        <button type="button" aria-label="下一位" disabled={index>=students.length-1} onClick={()=>choose(students[index+1].enrollmentId)}><span>下一位</span><ChevronRight size={20}/></button>
      </div>
      <button type="button" data-teacher-presentation-trigger="" className={styles.fullButton} disabled={!row} onClick={toggle}
        aria-label={active ? "退出全屏" : "全屏展示"}>
        {active ? <Minimize size={19}/> : <Maximize size={19}/>}<span>{active ? "退出全屏" : "全屏展示"}</span>
      </button>
    </header>
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {error ? <PlatformError message={error} onRetry={refresh}/> : !data ? <PlatformLoading label="正在准备课堂讲评…"/> :
      !attempt || !row ? <p className={styles.blank}>还没有可展示的作品。</p> :
      <div className={styles.presentBody}>
        {list && <button type="button" className={styles.backdrop} aria-label="收起学生列表" onClick={()=>setList(false)}/>}
        <aside className={styles.roster} aria-label="学生作品">
          <div className={styles.tools}><StudentSearch search={search} setSearch={setSearch} namesOnly/>
            {list && <button type="button" className={styles.icon} onClick={()=>setList(false)} aria-label="关闭学生列表"><X size={18}/></button>}
            <select aria-label="讲评顺序" value={sort} onChange={event=>{
              setStudent(row.enrollmentId);
              setSort(event.target.value);
            }}>
              <option value="number">学号升序</option>
              <option value="reverse">学号降序</option>
              <option value="name">按姓名</option>
              <option value="time">最新提交</option>
              <option value="roster">入班顺序</option>
            </select>
          </div>
          <div className={styles.rows} key={sort}>
            {!visible.length && <p className={styles.empty}>没有匹配的作品</p>}
            {visible.map(({student:item, order})=><div key={item.enrollmentId} className={styles.row} data-active={row===item} ref={row===item && (!active || list) ? revealSelectedRow : undefined}>
              <button type="button" className={styles.student} aria-pressed={row===item} onClick={()=>choose(item.enrollmentId)}>
                <span className={styles.order} aria-hidden="true">{String(order + 1).padStart(2,"0")}</span>
                <strong>{item.name}</strong>{row===item && <Play size={15} fill="currentColor" aria-hidden="true"/>}
              </button>
            </div>)}
          </div>
        </aside>
        <StudentWork activity={data.activity} row={row} attempt={attempt} history={history} presenting adjacent={adjacent}/>
      </div>}
  </main>;
}
