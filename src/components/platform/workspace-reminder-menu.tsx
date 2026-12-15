"use client";

import { browserAppPathname } from "@/lib/browser/campus-path";
import Link from "next/link";
import { Bell, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { WorkspaceReminders } from "@/lib/platform/workspace-reminders";

export function WorkspaceReminderMenu({ themeClassName, onNavigate }: {
  themeClassName?: string;
  onNavigate?: (href: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reminders, setReminders] = useState<WorkspaceReminders | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (document.visibilityState === "hidden") return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch("/api/platform/workspace/reminders", {
        headers: { "X-OpenPBL-Role": "teacher" }, cache: "no-store", signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const data: WorkspaceReminders = await response.json();
      if (!Array.isArray(data?.passwordResets) || !Number.isInteger(data.teacherApplicationCount)) throw new Error();
      if (!controller.signal.aborted) {
        setReminders(data);
        setFailed(false);
      }
    } catch {
      if (!controller.signal.aborted) {
        setReminders(null);
        setFailed(true);
      }
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(refresh, 0);
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("workspace-todos-updated", refresh);
    return () => {
      pending.current?.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("workspace-todos-updated", refresh);
    };
  }, [refresh]);

  const count = reminders ? reminders.teacherApplicationCount + reminders.passwordResets.length : 0;

  function reminderLink(href: string, title: string, detail: string) {
    return <Link href={href} prefetch={false} aria-label={`${title}，${detail}`} className="pbl-workspace-reminder-link"
      onNavigate={(event) => {
        setOpen(false);
        if (onNavigate) { event.preventDefault(); onNavigate(href); }
        else if (new URL(href, window.location.origin).pathname === browserAppPathname()) {
          window.dispatchEvent(new CustomEvent("workspace-todo-opened", { detail: { href } }));
        }
      }}>
      <span><strong>{title}</strong><small>{detail}</small></span><ChevronRight size={16} aria-hidden="true"/>
    </Link>;
  }

  return <Popover open={open} onOpenChange={(next) => {
    setOpen(next);
    if (next) void refresh();
  }}>
    <PopoverTrigger asChild>
      <button type="button" className="pbl-course-reminder-trigger pbl-workspace-reminder-trigger"
        aria-label={count ? `待办提醒，${count} 项待处理` : "待办提醒"} title="待办提醒">
        <Bell aria-hidden="true"/>
        {count > 0 && <span aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" sideOffset={8} collisionPadding={12} aria-label="待办提醒"
      className={`pbl-platform-theme pbl-course-reminder-popover ${themeClassName || ""}`}>
      <h2 className="mb-2 text-base font-semibold">待办提醒</h2>
      {failed ? <div className="flex items-center justify-between gap-2 text-sm" role="status">
        <span>待办提醒加载失败</span><button type="button" className="pbl-dialog-secondary" onClick={() => void refresh()}>重试</button>
      </div> : !reminders ? <p className="text-sm text-[var(--pbl-text-muted)]" role="status">正在加载…</p>
        : count === 0 ? <p className="text-sm text-[var(--pbl-text-muted)]">暂无待办</p>
        : <ul className="divide-y divide-[var(--pbl-border)]">
          {reminders.teacherApplicationCount > 0 && <li>{reminderLink("/teacher/reviews?status=PENDING",
            "教师注册申请", `${reminders.teacherApplicationCount} 份待审核`)}</li>}
          {reminders.passwordResets.map((reset) => <li key={reset.id}>{reminderLink(
            `/teacher/classes/${encodeURIComponent(reset.offeringId)}/students?${new URLSearchParams({ student: reset.enrollmentId, tab: "account" })}`,
            `${reset.studentName}申请重置密码`, reset.offeringName,
          )}</li>)}
        </ul>}
    </PopoverContent>
  </Popover>;
}
