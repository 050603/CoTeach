"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { dispatchPlaybackModalBlock } from "@/lib/openmaic/playback/activity-events";
import styles from "./learning-introduction.module.css";

export const LEARNING_INTRODUCTION_STORAGE_PREFIX = "openpbl.learning-introduction.v1";

const clips = [
  { id: "question", label: "随课答疑", poster: "question", cues: [
    { at: 0, text: "在课件旁输入问题" },
    { at: 2.58, text: "点击发送，获得解答" },
    { at: 4.39, text: "看完回复，继续学习" },
  ] },
  { id: "reference", label: "选中材料提问", poster: "reference", cues: [
    { at: 0, text: "点击“引用页面内容”" },
    { at: 1.22, text: "选中材料，完成选择" },
    { at: 2.74, text: "带着材料提问" },
    { at: 4.77, text: "结合材料，获得解答" },
  ] },
  { id: "collaboration", label: "AI 组员协作", poster: "collaboration-entry", cues: [
    { at: 0, text: "点击头像，唤醒 AI 组员" },
    { at: 2.1, text: "输入协作需求" },
    { at: 4.5, text: "发送，与组员交流" },
    { at: 4.85, text: "查看组员回复" },
  ] },
] as const;

function preferenceKey(studentId: string) { return `${LEARNING_INTRODUCTION_STORAGE_PREFIX}:${studentId}`; }
const acknowledged = new Set<string>();
function hasSeenIntroduction(studentId: string) {
  try { return localStorage.getItem(preferenceKey(studentId)) === "seen" || acknowledged.has(studentId); }
  catch { return acknowledged.has(studentId); }
}
function rememberIntroduction(studentId: string) {
  try { localStorage.setItem(preferenceKey(studentId), "seen"); }
  catch { acknowledged.add(studentId); }
}

/** A short explanation before the live player starts; no sample classroom runs. */
export function LearningIntroduction({ studentId, enabled, showHelp = false, children }: {
  studentId: string; enabled: boolean; showHelp?: boolean; children: ReactNode;
}) {
  return enabled ? <FirstLearningIntroduction key={studentId} studentId={studentId} showHelp={showHelp}>{children}</FirstLearningIntroduction> : children;
}

function FirstLearningIntroduction({ studentId, showHelp, children }: { studentId: string; showHelp: boolean; children: ReactNode }) {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(!hasSeenIntroduction(studentId)));
    return () => cancelAnimationFrame(frame);
  }, [studentId]);
  function close() { rememberIntroduction(studentId); setOpen(false); }
  if (open === null) return <div role="status" className={styles.preparing}>正在准备学习环境…</div>;
  return <div className={styles.learning}>
    {open ? <div className={styles.preparing}>课堂已准备就绪</div> : children}
    {open ? <LearningIntroductionDialog onClose={close} /> : showHelp ? <LearningIntroductionButton studentId={studentId} floating /> : null}
  </div>;
}

export function LearningIntroductionButton({ studentId, floating = false }: { studentId: string; floating?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-label="学习说明" className={`${styles.help} ${floating ? styles.floating : ""}`} onClick={() => setOpen(true)}><BookOpen size={16} aria-hidden="true" /><span>学习说明</span></button>
    {open ? <LearningIntroductionDialog onClose={() => { rememberIntroduction(studentId); setOpen(false); }} /> : null}
  </>;
}

function LearningIntroductionDialog({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [pauseRequested, setPauseRequested] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [paused, setPaused] = useState(pauseRequested);
  const [time, setTime] = useState(0);
  const [failed, setFailed] = useState(false);
  const [direction, setDirection] = useState(1);
  const video = useRef<HTMLVideoElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number } | null>(null);
  const clip = clips[index];
  const caption = failed ? "演示暂未加载，点击播放重试" : [...clip.cues].reverse().find(cue => time >= cue.at)?.text ?? clip.cues[0].text;

  useEffect(() => {
    dispatchPlaybackModalBlock({ source: "learning-introduction", blocked: true, restorePlayback: false });
    return () => dispatchPlaybackModalBlock({ source: "learning-introduction", blocked: false, restorePlayback: false });
  }, []);

  function selectPage(page: number, movement = page >= index ? 1 : -1) {
    setTime(0); setFailed(false); setDirection(movement);
    if (page === index && video.current) video.current.currentTime = 0;
    setIndex(page);
  }
  function movePage(movement: number) { selectPage((index + movement + clips.length) % clips.length, movement); }
  function togglePlayback() {
    if (!video.current) return;
    if (!paused) { setPauseRequested(true); video.current.pause(); }
    else {
      setPauseRequested(false);
      if (failed) { setFailed(false); video.current.load(); }
      void video.current.play().catch(() => setPaused(true));
    }
  }

  return <Dialog.Root open onOpenChange={value => { if (!value) onClose(); }}><Dialog.Portal>
    <Dialog.Overlay className={styles.overlay} />
    <Dialog.Content className={styles.dialog} aria-describedby="learning-introduction-description"
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault(); movePage(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}>
      <Dialog.Title className={styles.srOnly}>课堂功能演示</Dialog.Title>
      <Dialog.Description id="learning-introduction-description" className={styles.srOnly}>三页真实界面操作演示。可以左右滑动、按方向键或点击底部圆点切换，随时关闭或暂停。</Dialog.Description>
      <div className={styles.stage} role="region" aria-roledescription="轮播" aria-label="课堂功能介绍"
        onPointerDown={event => {
          if (event.button !== 0 || (event.target as Element).closest("button")) return;
          gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerCancel={() => { gesture.current = null; }}
        onLostPointerCapture={() => { gesture.current = null; }}
        onPointerUp={event => {
          const start = gesture.current; gesture.current = null;
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x, dy = event.clientY - start.y;
          if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.25) movePage(dx < 0 ? 1 : -1);
        }}>
      <div key={clip.id} className={`${styles.slide} ${direction > 0 ? styles.forward : styles.backward}`}
        role="group" aria-roledescription="幻灯片" aria-label={`第 ${index + 1} 页，共 3 页：${clip.label}`}>
      <video ref={video} className={styles.video} data-learning-demonstration={clip.id}
        src={`/learning-introduction/${clip.id}.mp4`} poster={`/learning-introduction/${clip.poster}.png`}
        autoPlay={!pauseRequested} muted playsInline preload="auto"
        onLoadedData={event => {
          if (!pauseRequested) void event.currentTarget.play().catch(() => setPaused(true));
          else setPaused(true);
        }}
        onTimeUpdate={event => setTime(event.currentTarget.currentTime)}
        onPlay={() => setPaused(false)} onPause={() => setPaused(true)}
        onEnded={event => { if (video.current === event.currentTarget) movePage(1); }}
        onError={() => { setFailed(true); setPaused(true); }}
      />
      <p key={caption} className={styles.caption} data-learning-caption>
        {Array.from(caption).map((character, letter) => <span key={letter} style={{ animationDelay: `${letter * 18}ms` }}>{character}</span>)}
      </p>
      </div>
      <div className={styles.controls}>
        <button type="button" onClick={togglePlayback} aria-label={paused ? "播放演示" : "暂停演示"}>{paused ? <Play size={17} /> : <Pause size={17} />}</button>
        <Dialog.Close aria-label="关闭学习说明"><X size={19} /></Dialog.Close>
      </div>
      </div>
      <div className={styles.pagination}>
        <button type="button" className={styles.pageArrow} onClick={() => movePage(-1)} aria-label="上一页介绍"><ChevronLeft size={21} /></button>
        <div className={styles.dots} role="group" aria-label="选择功能介绍">
          {clips.map((item, page) => <button key={item.id} type="button" onClick={() => selectPage(page)}
            aria-label={`第 ${page + 1} 页：${item.label}`} aria-current={index === page ? "step" : undefined}><span /></button>)}
        </div>
        <button type="button" className={styles.pageArrow} onClick={() => movePage(1)} aria-label="下一页介绍"><ChevronRight size={21} /></button>
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
