"use client";

import { useMemo, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, BarChart3, Check, Info, MonitorUp, Route } from "lucide-react";
import type { Course } from "@/lib/session/types";
import { evaluateStageGate } from "@/lib/classroom/stage-gates";
import { defaultTeacherPresentationView } from "@/lib/classroom/presentation";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/overlays";
import gateStyles from "./stage-gate-dialog.module.css";

export function StageGateDialog({ course, onOpenChange, onConfirm, open, targetIndex, presentation = false, pending = false, error }: { course: Course; onOpenChange: (open: boolean) => void; onConfirm: () => void; open: boolean; targetIndex: number; presentation?: boolean; pending?: boolean; error?: string }) {
  const movingForward = targetIndex > course.currentStageIndex;
  const gate = useMemo(() => evaluateStageGate(course), [course]);
  const target = course.stages[targetIndex];
  const blocked = movingForward && !gate.canAdvance;
  const targetView = defaultTeacherPresentationView(target, course.evaluationContractVersion);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={gateStyles.dialog} data-presentation={presentation}>
        <DialogHeader className={gateStyles.header}>
          <p className={gateStyles.eyebrow}><Route aria-hidden="true" size={18} />课堂进程 <span>共 {course.stages.length} 个阶段</span></p>
          <DialogTitle className={gateStyles.title}>{movingForward ? "切换教学阶段" : "回退教学阶段"}</DialogTitle>
          <DialogDescription className={gateStyles.description}>{movingForward ? "确认后，教师端和学生端将同步进入目标阶段。" : "确认后，教师端和学生端将同步回到目标阶段，已有课堂记录将保留。"}</DialogDescription>
        </DialogHeader>
        <div className={gateStyles.body}>
          {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
          <div className={gateStyles.transition} role="group" aria-label="阶段切换方向">
            <div className={gateStyles.stage}>
              <span className={gateStyles.number}>{course.currentStageIndex + 1}</span>
              <div><p>当前阶段</p><h3>{gate.stage.label}</h3></div>
            </div>
            <ArrowRight className={gateStyles.arrow} aria-hidden="true" size={24} />
            <div className={cn(gateStyles.stage, gateStyles.target)}>
              <span className={gateStyles.number}>{targetIndex + 1}</span>
              <div><p>{movingForward ? "即将进入" : "即将回到"}</p><h3>{target?.label ?? "目标阶段"}</h3></div>
            </div>
          </div>
          {presentation ? <p className={gateStyles.view}>{targetView === "analytics" ? <BarChart3 aria-hidden="true" size={20} /> : <MonitorUp aria-hidden="true" size={20} />}<span>接下来显示<strong>{targetView === "evaluation" ? "评价概览" : targetView === "analytics" ? "班级学情" : "授课展示"}</strong></span></p> : null}
          {movingForward ? <div className={gateStyles.checks}>
            <h3 className={gateStyles.checksTitle}>本阶段检查</h3>
            {gate.completed.length ? <GateSection icon={<Check size={20} />} items={gate.completed} title="已就绪" tone="success" /> : null}
            {gate.blockers.length ? <GateSection icon={<AlertTriangle size={20} />} items={gate.blockers.map((item) => item.message)} title="待处理事项" tone="danger" /> : null}
            {gate.warnings.length ? <GateSection icon={<Info size={20} />} items={gate.warnings.map((item) => item.message)} title="请留意" tone="warning" /> : null}
            {blocked ? <p className={gateStyles.override}>仍可由教师确认继续，系统将记录本次未完成事项。</p> : null}
          </div> : null}
        </div>
        <DialogFooter className={gateStyles.footer}>
          <Button className={gateStyles.cancel} disabled={pending} onClick={() => onOpenChange(false)} variant="secondary">留在当前阶段</Button>
          <Button className={gateStyles.confirm} disabled={pending} onClick={onConfirm}>{pending ? "正在保存当前评价…" : movingForward ? blocked ? `仍要进入“${target?.label ?? "下一阶段"}”` : `进入“${target?.label ?? "下一阶段"}”` : `确认回退到“${target?.label ?? "上一阶段"}”`}<ArrowRight aria-hidden="true" size={20} /></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GateSection({ icon, items, title, tone }: { icon: ReactNode; items: string[]; title: string; tone: "success" | "warning" | "danger" }) {
  return (
    <section className={gateStyles.check} data-tone={tone}>
      <span className={gateStyles.checkIcon} aria-hidden="true">{icon}</span>
      <div><h4>{title}</h4><ul>{items.map((item) => <li key={item}>{item}</li>)}</ul></div>
    </section>
  );
}
