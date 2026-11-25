"use client";

import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { StudentStageHost } from "@/components/openmaic-bridge/student-stage-host";
import { Button } from "@/components/ui/button";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";

export function SharedCoursePlayer({ classroomId, backHref }: { classroomId: string; backHref: string }) {
  const section = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [windowExpanded, setWindowExpanded] = useState(false);
  const [exitError, setExitError] = useState(false);
  const expanded = fullscreen || windowExpanded;
  useBodyScrollLock(windowExpanded);

  useEffect(() => {
    const sync = () => {
      setFullscreen(document.fullscreenElement === section.current);
      setExitError(false);
    };
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  useEffect(() => {
    if (!windowExpanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.fullscreenElement) setWindowExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [windowExpanded]);

  async function toggleFullscreen() {
    const player = section.current;
    if (!player) return;
    if (windowExpanded) {
      setWindowExpanded(false);
    } else if (document.fullscreenElement === player) {
      await document.exitFullscreen().catch(() => setExitError(true));
    } else {
      try {
        await player.requestFullscreen();
      } catch {
        setWindowExpanded(true);
      }
    }
  }

  return <section ref={section} aria-labelledby="shared-course-player"
    className={`flex min-w-0 flex-col gap-3 ${expanded ? "m-0 bg-[var(--pbl-bg)] p-2" : ""} ${windowExpanded ? "fixed inset-0 z-50" : ""}`}>
    <div className="flex shrink-0 items-center justify-between gap-3">
      <h2 id="shared-course-player" className="text-lg font-semibold">课堂课件</h2>
      <Button className="min-h-11" onClick={toggleFullscreen} type="button" variant="outline"
        onKeyDown={(event) => { if (event.key === " ") event.stopPropagation(); }}>
        {expanded ? <Minimize2 aria-hidden/> : <Maximize2 aria-hidden/>}
        {expanded ? "退出全屏" : "全屏预览"}
      </Button>
    </div>
    {exitError ? <p role="alert" className="text-sm">请按 Esc 退出全屏。</p> : null}
    <div className={expanded ? "min-h-0 flex-1" : "h-[clamp(420px,72dvh,760px)]"}>
      <StudentStageHost backHref={backHref} classroomId={classroomId} mode="teacher-preview" variant="embedded" readOnly/>
    </div>
  </section>;
}
