"use client";

import { useState, type ReactNode, type Ref } from "react";
import { Popover } from "radix-ui";
import { BarChart3, BookOpenCheck, ChevronDown, ChevronLeft, ChevronRight, Clock3, FileText, Minimize2, MonitorUp, PanelTop, Pause, Play, RotateCcw, Users, Wrench, X } from "lucide-react";
import type { Course } from "@/lib/session/types";
import type { TeacherPresentationView } from "@/lib/classroom/presentation";
import type { ClassroomTimingSnapshot } from "@/lib/classroom/timing";
import { formatClock } from "@/lib/classroom/format-clock";
import styles from "./teacher-presentation.module.css";

export function TeacherPresentationHeader({ course, degraded, onlineCount, onExit, saveStatus, timing, onTogglePause, onResetTimer }: {
  course: Course; degraded: boolean; onlineCount: number; onExit: () => void; saveStatus: ReactNode;
  timing?: ClassroomTimingSnapshot; onTogglePause: () => void; onResetTimer: () => void;
}) {
  const stage = course.stages[course.currentStageIndex];
  const stagePosition = course.currentStageIndex / Math.max(1, course.stages.length - 1) * 100;
  return <header className={styles.heading}>
    <div className={styles.identity}>
      <h1 title={course.name}>{course.name}</h1>
      <div className={styles.stageProgress} role="progressbar" aria-label="教学阶段" aria-valuemin={1} aria-valuemax={course.stages.length} aria-valuenow={course.currentStageIndex + 1} aria-valuetext={stage?.label ?? "当前课堂"}>
        <span aria-hidden="true" className={styles.stageName} style={{ left: `${stagePosition}%`, transform: `translateX(-${stagePosition}%)` }}>{stage?.label ?? "当前课堂"}</span>
        <div aria-hidden="true" className={styles.progress}>
          {course.stages.map((item, index) => <i key={item.key} data-state={index < course.currentStageIndex ? "complete" : index === course.currentStageIndex ? "current" : "pending"} />)}
        </div>
      </div>
    </div>
    <PresentationTimer key={`${course.id}:${stage?.key}`} onReset={onResetTimer} onTogglePause={onTogglePause} timing={timing} />
    <div className={styles.status}>
      <div className={styles.save}>{saveStatus}</div>
      <p><Users size={18} /> 教学班 {course.classroomPopulation?.enrolledCount ?? "—"} · 已进入 {course.students.length} · 在线 {onlineCount}{degraded ? <em>同步延迟</em> : null}</p>
    </div>
    <button className={styles.exit} onClick={onExit} type="button"><Minimize2 size={20} /><span>退出全屏</span></button>
  </header>;
}

function PresentationTimer({ timing, onTogglePause, onReset }: {
  timing?: ClassroomTimingSnapshot; onTogglePause: () => void; onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const active = timing?.activeStage;
  const overtime = (active?.overrunSec ?? 0) > 0;
  const paused = timing?.status === "paused";
  const stageClock = active ? `${overtime ? "+" : ""}${formatClock(overtime ? active.overrunSec : active.remainingSec)}` : "--:--";
  return <Popover.Root onOpenChange={setOpen} open={open}>
    <div className={styles.timing} role="group" aria-label="课堂时间">
      <Popover.Trigger asChild>
        <button aria-label="课堂计时控制" className={styles.timingTrigger} disabled={!timing} type="button">
          <Clock3 aria-hidden="true" size={16} />
          <span className={styles.timingValues}>
            <span data-overtime={overtime}><span>{overtime ? "阶段超时" : "阶段剩余"}</span><strong>{stageClock}</strong></span>
            <span><span>累计授课</span><strong>{timing ? formatClock(timing.courseElapsedSec) : "--:--"}</strong></span>
          </span>
          {paused ? <span className={styles.timingState}>已暂停</span> : null}
          <ChevronDown aria-hidden="true" size={12} />
        </button>
      </Popover.Trigger>
    </div>
    <Popover.Portal container={open && typeof document !== "undefined" ? document.fullscreenElement : undefined}>
      <Popover.Content align="end" aria-label="课堂计时控制" className={styles.timerPopover} collisionPadding={12} side="bottom" sideOffset={10}>
        <div className={styles.timerPopoverHeading}><strong>课堂计时</strong><Popover.Close aria-label="关闭计时控制"><X aria-hidden="true" size={16} /></Popover.Close></div>
        <p>{active?.label} · {overtime ? "阶段超时" : "阶段剩余"} <strong>{stageClock}</strong></p>
        <p>累计授课 <strong>{timing ? formatClock(timing.courseElapsedSec) : "--:--"}</strong></p>
        <div className={styles.timerActions}>
          <button disabled={!active || timing?.status === "completed"} onClick={onTogglePause} type="button">{paused ? <Play aria-hidden="true" size={16} /> : <Pause aria-hidden="true" size={16} />}{paused ? "继续" : "暂停"}</button>
          <button disabled={!active || timing?.status === "completed"} onClick={onReset} type="button"><RotateCcw aria-hidden="true" size={16} />重计本阶段</button>
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function TeacherPresentationControls({ course, view, details, discussion, onView, onWorkspace, onDetailsClose, onStage, onTools, onEnd, stageActionsRef, stageTransitionPending = false }: {
  course: Course; view: TeacherPresentationView; details: boolean; discussion: boolean;
  onView: (view: TeacherPresentationView) => void; onWorkspace: () => void; onDetailsClose: () => void;
  onStage: (index: number) => void; onTools: () => void; onEnd: () => void;
  stageActionsRef?: Ref<HTMLDivElement>;
  stageTransitionPending?: boolean;
}) {
  const isReflection = course.stages[course.currentStageIndex]?.key === "reflection";
  return <footer aria-label="全屏课堂操作栏" className={styles.controls} data-layout="single-row">
    <div className={styles.controlsLeft} role="group" aria-label="左侧展示操作">
      {!isReflection ? <div className={styles.views} aria-label="大屏视图">
        <button aria-pressed={!discussion && view === "teaching"} onClick={() => onView("teaching")} type="button"><MonitorUp size={20} />授课展示</button>
        <button aria-pressed={!discussion && view === "analytics"} onClick={() => onView("analytics")} type="button"><BarChart3 size={20} />班级学情</button>
        {course.stages[course.currentStageIndex]?.key === "ai-learning" ? <button aria-pressed={!discussion && !details && view === "knowledge-review"} onClick={() => onView("knowledge-review")} type="button"><BookOpenCheck size={20} />知识点补讲</button> : null}
        {course.stages[course.currentStageIndex]?.view === "ai-collaboration" ? <button aria-pressed={!discussion && view === "student-work"} onClick={() => onView("student-work")} type="button"><FileText size={20} />学生成果</button> : null}
      </div> : null}
      <div className={styles.stageActions} ref={stageActionsRef} role="group" aria-label="当前阶段常用操作" />
    </div>
    <div className={styles.controlsRight} role="group" aria-label="右侧课堂操作">
      {details ? <button onClick={onDetailsClose} type="button"><ChevronLeft size={18} />{view === "analytics" ? "返回汇总" : view === "student-work" ? "返回成果" : view === "knowledge-review" ? "返回补讲" : "返回展示"}</button> : <button onClick={onWorkspace} type="button"><PanelTop size={20} />课堂操作</button>}
      <div className={styles.stageControls}>
        <button aria-label="上一教学阶段" disabled={stageTransitionPending || course.currentStageIndex === 0} onClick={() => onStage(course.currentStageIndex - 1)} type="button"><ChevronLeft size={20} /></button>
        <select aria-label="全屏教学阶段" disabled={stageTransitionPending} onChange={(event) => onStage(Number(event.target.value))} value={course.currentStageIndex}>
          {course.stages.map((stage, index) => <option key={stage.key} value={index}>{index + 1}. {stage.label}</option>)}
        </select>
        <button aria-label="下一教学阶段" disabled={stageTransitionPending || course.currentStageIndex === course.stages.length - 1} onClick={() => onStage(course.currentStageIndex + 1)} type="button"><ChevronRight size={20} /></button>
      </div>
      <button onClick={onTools} type="button"><Wrench size={20} />工具</button>
      <button className={styles.end} disabled={stageTransitionPending} onClick={onEnd} type="button">结束课堂</button>
    </div>
  </footer>;
}
