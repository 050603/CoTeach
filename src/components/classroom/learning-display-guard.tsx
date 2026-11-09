"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, Command, Monitor, RotateCcw, Smartphone, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { dispatchPlaybackModalBlock } from "@/lib/openmaic/playback/activity-events";
import { getLearningDisplayIssue, type LearningDisplaySnapshot } from "@/lib/browser/learning-display-policy";
import styles from "./learning-display-guard.module.css";

const DISMISSED_STORAGE_KEY = "openpbl.learning-display.dismissed.v1";
type DisplayIssueKind = NonNullable<ReturnType<typeof getLearningDisplayIssue>>["kind"];

export function isStudentLearningPath(pathname: string) {
  return /^\/student\/(?:classroom|ai-learning|ai-collaboration|micro-lesson|activities|participations)\//u.test(pathname);
}

function readDisplay(): LearningDisplaySnapshot {
  const navigatorWithHints = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return {
    userAgent: navigator.userAgent,
    userAgentDataMobile: navigatorWithHints.userAgentData?.mobile,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    pointerCoarse: window.matchMedia("(pointer: coarse)").matches,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    visualViewportScale: window.visualViewport?.scale,
    devicePixelRatio: window.devicePixelRatio,
    displayMode: document.fullscreenElement || window.matchMedia("(display-mode: fullscreen)").matches ? "fullscreen"
      : window.matchMedia("(display-mode: standalone)").matches ? "standalone" : "browser",
  };
}

export function LearningDisplayGuard({ children }: { children: ReactNode }) {
  const [display, setDisplay] = useState<{ issue: ReturnType<typeof getLearningDisplayIssue>; entered: boolean; mac: boolean } | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const recheck = useRef<() => void>(() => {});
  const dismissed = useRef(new Set<DisplayIssueKind>());
  const issue = display?.issue;
  const blocked = Boolean(issue);

  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(window.sessionStorage.getItem(DISMISSED_STORAGE_KEY) || "[]");
      if (Array.isArray(saved)) for (const kind of saved) {
        if (kind === "phone" || kind === "zoom") dismissed.current.add(kind);
      }
    } catch { /* Closing the reminder still works when browser storage is unavailable. */ }
    let frame = 0;
    const measure = () => {
      const snapshot = readDisplay();
      const detected = getLearningDisplayIssue(snapshot);
      const next = detected && !dismissed.current.has(detected.kind) ? detected : null;
      setDisplay(previous => ({ issue: next, entered: Boolean(previous?.entered || !next), mac: /Mac/i.test(snapshot.platform || snapshot.userAgent) }));
    };
    const schedule = () => { window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(measure); };
    recheck.current = measure;
    schedule();
    window.addEventListener("resize", schedule);
    window.addEventListener("orientationchange", schedule);
    window.addEventListener("focus", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    document.addEventListener("fullscreenchange", schedule);
    // Resolution media queries change for browser zoom and monitor moves.
    let resolution: MediaQueryList;
    const onResolution = () => {
      resolution?.removeEventListener("change", onResolution);
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener("change", onResolution);
      schedule();
    };
    onResolution();
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("orientationchange", schedule);
      window.removeEventListener("focus", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      document.removeEventListener("fullscreenchange", schedule);
      resolution?.removeEventListener("change", onResolution);
    };
  }, []);

  useEffect(() => {
    if (!blocked) return;
    dialog.current?.focus({ preventScroll: true });
    if (document.fullscreenElement && document.exitFullscreen) void document.exitFullscreen().catch(() => undefined);
    dispatchPlaybackModalBlock({ blocked: true, source: "learning-display", restorePlayback: false });
    document.querySelectorAll<HTMLMediaElement>("audio, video").forEach(media => media.pause());
    const pauseNewPlayback = (event: Event) => { if (event.target instanceof HTMLMediaElement) event.target.pause(); };
    document.addEventListener("play", pauseNewPlayback, true);
    window.speechSynthesis?.cancel();
    return () => {
      document.removeEventListener("play", pauseNewPlayback, true);
      dispatchPlaybackModalBlock({ blocked: false, source: "learning-display", restorePlayback: false });
    };
  }, [blocked]);

  const dismiss = () => {
    if (!issue) return;
    dismissed.current.add(issue.kind);
    try {
      window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...dismissed.current]));
    } catch { /* Keep the in-memory choice even if storage is disabled or full. */ }
    setDisplay(previous => previous ? { ...previous, issue: null, entered: true } : previous);
  };

  return <>
    <div inert={blocked || !display} aria-hidden={blocked || undefined} className={blocked ? styles.blurred : undefined}>
      {display?.entered ? children : <LearningBackdrop />}
    </div>
    <Dialog.Root open={blocked} onOpenChange={open => { if (!open) dismiss(); }}>
      <Dialog.Portal>
      <Dialog.Overlay className={styles.overlay} />
      {issue ? <Dialog.Content ref={dialog} className={styles.card} tabIndex={-1}
        onOpenAutoFocus={event => { previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; event.preventDefault(); dialog.current?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={event => { event.preventDefault(); if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true }); }}
        onPointerDownOutside={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}>
        <Dialog.Close asChild><button type="button" className={styles.close} aria-label="关闭提醒，继续学习"><X size={20} aria-hidden="true" /></button></Dialog.Close>
        {issue.kind === "phone" ? <DeviceAnimation /> : <ZoomAnimation mac={Boolean(display?.mac)} />}
        <p className={styles.eyebrow}>让学习更舒适</p>
        <Dialog.Title asChild><h1>{issue.kind === "phone" ? "建议使用电脑或平板学习" : "建议将浏览器缩放恢复到 100%"}</h1></Dialog.Title>
        <Dialog.Description asChild><p className={styles.description}>{issue.kind === "phone" ? "课堂里的课件、文档和协作区需要更大的操作空间，建议使用电脑或横屏平板。你也可以关闭提醒，继续学习。" : "使用默认 100% 比例，可以完整查看课件与操作区。调整后提醒会自动关闭，也可以直接关闭提醒，继续学习。"}</p></Dialog.Description>
        {issue.kind === "zoom" ? <div className={styles.instructions}><p>按下 <kbd>{display?.mac ? "⌘ Command" : "Ctrl"}</kbd><span>+</span><kbd>0</kbd><small>数字零</small></p><span>也可以打开浏览器菜单，将「缩放」调整为 100%。</span><small>若使用触控板放大，请将页面捏合还原。</small></div> : null}
        <div className={styles.actions}>{issue.kind === "zoom" ? <button type="button" onClick={() => recheck.current()} className={styles.primary}><RotateCcw size={16} aria-hidden="true" />已调整，重新检测</button> : null}<Link href="/student?all=1" className={styles.secondary}><ArrowLeft size={16} aria-hidden="true" />返回我的课程</Link></div>
      </Dialog.Content> : null}
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}

function DeviceAnimation() {
  return <div className={styles.deviceAnimation} aria-hidden="true"><span className={styles.phone}><Smartphone size={54} strokeWidth={1.25} /><span>手机</span></span><span className={styles.deviceArrow}><ArrowRight size={26} strokeWidth={1.5} /></span><span className={styles.computer}><Monitor size={92} strokeWidth={1.15} /><i><Check size={19} strokeWidth={2} /></i><span>更大的学习空间</span></span></div>;
}

function ZoomAnimation({ mac }: { mac: boolean }) {
  return <div className={styles.zoomAnimation} aria-hidden="true"><div className={styles.miniBrowser}><div><i /><i /><i /></div><span className={styles.zoomValue}><span>125%</span><strong>100%</strong></span><span className={styles.miniPage}><i /><i /><i /></span></div><div className={styles.keys}><span>{mac ? <Command size={18} /> : "Ctrl"}</span><b>+</b><span>0</span></div></div>;
}

function LearningBackdrop() {
  return <div className={styles.backdrop} aria-hidden="true"><div className={styles.backdropHeader} /><div className={styles.backdropBody}><aside><span /><span /><span /></aside><main><div /><span /><span /></main></div></div>;
}
