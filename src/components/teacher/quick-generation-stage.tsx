"use client";

import {
  ArrowLeft,
  ArrowRight,
  BookOpenCheck,
  BrainCircuit,
  CheckCircle2,
  GitBranch,
  Eye,
  Image as ImageIcon,
  Layers3,
  Link2,
  Mic2,
  Network,
  Route,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CourseDesignGenerationArtifact } from "@/lib/session/types";
import type { CourseQueueStatus } from "@/lib/course-generation/course-queue";
import type { GenerationRecoveryCapability } from "@/lib/course-generation/recovery-policy";
import { GENERATION_SUPPORT_MESSAGE, teacherGenerationFailureMessage } from "@/lib/course-generation/teacher-generation-feedback";
import { cn } from "@/lib/utils";
import { userFacingStageLabel } from "@/lib/user-facing-labels";
import { GenerationQueue, type QueueDisplay } from "./generation-queue";
import styles from "./quick-generation-stage.module.css";

const ICONS: Record<CourseDesignGenerationArtifact["kind"], typeof Sparkles> = {
  facts: BookOpenCheck,
  graph: Network,
  outcome: Layers3,
  rubric: ShieldCheck,
  timeline: GitBranch,
  pages: BookOpenCheck,
  branches: Route,
  audit: CheckCircle2,
};

const STAGE_LABELS: Record<string, string> = {
  launch: "项目启动",
  "ai-learning": "知识讲授",
  proposal: "方案构思",
  make: "项目实践",
  showcase: "成果汇报",
  reflection: "项目评价",
};

const MIN_CARD_DISPLAY_MS = 8_000;

// Interpolate only between server samples. A client clock in a different
// time zone or with a wrong date must not change the reported wait.
function QueueElapsed({ sampleMs, stale }: { sampleMs: number; stale: boolean }) {
  const [extra, setExtra] = useState(0);
  useEffect(() => {
    if (stale) return;
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const elapsed = performance.now() - start;
      setExtra(elapsed);
      timer = setTimeout(update, 1_000 - ((sampleMs + elapsed) % 1_000));
    };
    timer = setTimeout(update, 1_000 - (sampleMs % 1_000));
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [sampleMs, stale]);
  return <span role="timer">{formatElapsed(Math.floor((sampleMs + (stale ? 0 : extra)) / 1_000))}</span>;
}

export function GenerationRecoveryAction({ action, configurationHref, onConfirmSource, onInspect }: {
  action?: GenerationRecoveryCapability["action"];
  configurationHref: string;
  onConfirmSource: () => void;
  onInspect: () => void;
}) {
  const className = "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[var(--radius-md)] border border-[var(--pbl-border)] bg-white px-3.5 text-xs font-semibold text-[var(--pbl-teacher)] hover:bg-[var(--pbl-teacher-soft)]";
  if (action === "configure") return <a className={className} href={configurationHref}>检查 AI 服务配置<ArrowRight className="size-3.5" /></a>;
  if (action === "confirm-source") return <button className={className} onClick={onConfirmSource} type="button">核对并确认来源<ArrowRight className="size-3.5" /></button>;
  if (action === "inspect") return <button className={className} onClick={onInspect} type="button">查看已保存内容<Eye className="size-3.5" /></button>;
  return null;
}

export function QuickGenerationStage({
  activeArtifactId,
  courseName,
  artifacts,
  brief,
  message,
  queued,
  queue,
  progress,
  startedAt,
  tokenUsage = 0,
  paused,
  reviewAvailable,
  reviewAvailableUntil,
  reviewKind,
  testMode = false,
  testLessonPlanning,
  backgroundEnabled,
  cancelling,
  confirmCancel,
  completed,
  recovering = false,
  failed = false,
  failureMessage,
  operationError,
  onReturnToPreparation,
  retrying = false,
  recoveryAvailable = true,
  recoveryAction,
  configurationHref = "/teacher/settings?section=ai&tab=llm",
  onConfirmSource,
  onInspectRecovery,
  previewScenesCount = 0,
  onCancel,
  onLeave,
  onOpenCourse,
  onPreviewGenerated,
  onRetry,
  onReview,
  onViewOutline,
  outlineDetailsAvailable = false,
  syncError,
  lastSyncedAt,
  onRefreshSync,
  syncing = false,
}: {
  activeArtifactId?: string;
  courseName?: string;
  artifacts: CourseDesignGenerationArtifact[];
  brief: string;
  message: string;
  queued?: boolean;
  queue?: CourseQueueStatus;
  progress: number;
  startedAt: string | null;
  tokenUsage?: number;
  paused: boolean;
  reviewAvailable: boolean;
  reviewAvailableUntil?: string | null;
  reviewKind?: "knowledge" | "capacity" | "outline" | null;
  testMode?: boolean;
  testLessonPlanning?: "first-section-v1";
  backgroundEnabled: boolean | null;
  cancelling: boolean;
  confirmCancel: boolean;
  completed: boolean;
  recovering?: boolean;
  failed?: boolean;
  failureMessage?: string;
  operationError?: string;
  onReturnToPreparation?: () => void;
  retrying?: boolean;
  recoveryAvailable?: boolean;
  recoveryAction?: GenerationRecoveryCapability["action"];
  configurationHref?: string;
  onConfirmSource?: () => void;
  onInspectRecovery?: () => void;
  onCancel: () => void;
  onLeave?: () => void;
  onOpenCourse: () => void;
  onPreviewGenerated?: () => void;
  previewScenesCount?: number;
  onRetry?: () => void;
  onReview: () => void;
  onViewOutline?: () => void;
  outlineDetailsAvailable?: boolean;
  syncError?: string;
  lastSyncedAt?: number | null;
  onRefreshSync?: () => void;
  syncing?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const latestRecordStatusId = useId();
  const [{ activeIndex, direction }, setSelectedCard] = useState(() => ({ activeIndex: artifacts.length - 1, direction: 0 }));
  const setActiveIndex = useCallback((index: number) => {
    setSelectedCard((current) => index === current.activeIndex ? current
      : { activeIndex: index, direction: Math.sign(index - current.activeIndex) });
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const cardShownAt = useRef<number | null>(null);
  const browsedArtifactId = useRef<string | undefined>(undefined);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const artifactList = useRef<HTMLOListElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const deck = useRef<HTMLElement>(null);

  useEffect(() => {
    cardShownAt.current = Date.now();
  }, [activeIndex]);

  useEffect(() => {
    const browsedIndex = artifacts.findIndex((item) => item.id === browsedArtifactId.current);
    const liveIndex = artifacts.findIndex((item) => item.id === activeArtifactId);
    if (browsedIndex < 0) browsedArtifactId.current = undefined;
    const preferredIndex = browsedIndex >= 0 ? browsedIndex : liveIndex;
    const lastIndex = artifacts.length - 1;
    if (preferredIndex >= 0 || activeIndex > lastIndex) {
      const target = preferredIndex >= 0 ? preferredIndex : lastIndex;
      if (activeIndex !== target) {
        queueMicrotask(() => setActiveIndex(target));
      }
      return;
    }
    if (activeIndex >= lastIndex) return;
    const visibleFor = cardShownAt.current === null ? 0 : Date.now() - cardShownAt.current;
    const delay = activeIndex < 0 || reducedMotion
      ? 100
      : Math.max(900, MIN_CARD_DISPLAY_MS - visibleFor);
    const timer = window.setTimeout(() => {
      if (browsedArtifactId.current) return;
      setActiveIndex(activeIndex + 1);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [activeArtifactId, activeIndex, artifacts, reducedMotion, setActiveIndex]);

  useEffect(() => {
    if (!startedAt && !reviewAvailableUntil) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [reviewAvailableUntil, startedAt]);

  const safeActiveIndex = artifacts.length > 0
    ? Math.min(Math.max(activeIndex, 0), artifacts.length - 1)
    : -1;
  const current = artifacts[safeActiveIndex];
  const displayed: CourseDesignGenerationArtifact = current ?? {
    id: "new-system-base",
    kind: "facts",
    eyebrow: "课程生成 · 课程定位",
    title: "正在确认课程定位",
    summary: message || "正在识别课程主题、学习对象、课时边界与生成要求。",
    accent: "orange",
    items: [{ label: "教师要求", value: brief || "按已确认的课程资料开始生成" }],
  };
  const startedAtMs = startedAt ? Date.parse(startedAt) : NaN;
  const elapsedLabel = Number.isFinite(startedAtMs)
    ? formatElapsed(Math.max(0, Math.floor((now - startedAtMs) / 1_000)))
    : "—";
  const previousArtifact = safeActiveIndex > 0 ? artifacts[safeActiveIndex - 1] : null;
  const nextArtifact = safeActiveIndex >= 0 && safeActiveIndex < artifacts.length - 1 ? artifacts[safeActiveIndex + 1] : null;
  const latestRecordId = artifacts.find((artifact) => artifact.id === activeArtifactId)?.id ?? artifacts.at(-1)?.id;
  useEffect(() => {
    const scrollport = workspace.current;
    const cardDeck = deck.current;
    if (scrollport && cardDeck && cardDeck.getBoundingClientRect().top < scrollport.getBoundingClientRect().top) {
      scrollport.scrollTop = 0;
    }
  }, [displayed.id]);

  useEffect(() => {
    const list = artifactList.current;
    const item = list?.children[safeActiveIndex];
    if (!list || !item) return;
    const viewport = list.getBoundingClientRect();
    const selected = item.getBoundingClientRect();
    if (list.scrollWidth > list.clientWidth) {
      list.scrollLeft += Math.max(0, selected.right - viewport.right + 3) + Math.min(0, selected.left - viewport.left - 3);
    }
    if (list.scrollHeight > list.clientHeight) {
      list.scrollTop += Math.max(0, selected.bottom - viewport.bottom + 3) + Math.min(0, selected.top - viewport.top - 3);
    }
  }, [current?.id, safeActiveIndex, artifacts.length]);

  const activeReviewKind = reviewKind ?? "outline";
  const firstSectionTest = testMode && testLessonPlanning === "first-section-v1";
  const reviewCountdown = reviewAvailableUntil
    ? Math.max(0, Math.ceil((new Date(reviewAvailableUntil).getTime() - now) / 1_000))
    : null;
  const reviewButtonLabel = activeReviewKind === "knowledge"
    ? "查看知识图谱并确认"
    : activeReviewKind === "capacity"
      ? "查看时间冲突并决定"
      : firstSectionTest ? "查看首小节大纲" : testMode ? "选择测试小节" : "查看课程大纲并确认";

  function selectArtifact(index: number) {
    if (!artifacts[index]) return;
    const liveIndex = artifacts.findIndex((item) => item.id === activeArtifactId);
    const following = index === (liveIndex >= 0 ? liveIndex : artifacts.length - 1);
    browsedArtifactId.current = following ? undefined : artifacts[index].id;
    setActiveIndex(index);
  }

  const safeProgress = Number.isFinite(progress) ? Math.min(100, Math.max(0, progress)) : 0;
  const statusLabel = completed ? "课程已保存" : failed ? "课程生成未完成" : recovering ? "正在自动恢复" : cancelling ? "正在中断" : paused ? "等待教师确认" : null;
  const waiting: QueueDisplay | null = statusLabel || reviewAvailable ? null : queue ?? (queued ? { reason: "pending" } : null);
  const queueOnly = waiting && (waiting.reason === "admission" || !artifacts.length);
  const waitMs = waiting?.reason === "admission" ? Date.parse(waiting.updatedAt) - Date.parse(waiting.submittedAt) : NaN;
  const beforeStart = queueOnly && !artifacts.length && safeProgress === 0 && !tokenUsage
    && (waiting.reason === "admission" || waiting.reason === "pending");
  const queueNotice = waiting && <GenerationQueue queue={waiting} stale={Boolean(syncError)}
    elapsed={waiting.reason === "admission" && Number.isFinite(waitMs)
      ? <QueueElapsed key={waiting.updatedAt} sampleMs={Math.max(0, waitMs)} stale={Boolean(syncError)} /> : null}
    compact={!queueOnly} canLeave={Boolean(backgroundEnabled && onLeave)} />;
  const controlClass = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--pbl-border)] bg-white px-2.5 text-xs font-medium text-[var(--pbl-text)] transition-colors hover:bg-[var(--pbl-surface-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pbl-teacher)] disabled:cursor-default disabled:opacity-50 sm:gap-2 sm:px-4 sm:text-sm";
  const primaryClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--pbl-teacher)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--pbl-teacher-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pbl-teacher)] disabled:cursor-default disabled:opacity-50";

  return (
    <div ref={workspace} className="fixed inset-0 z-[70] overflow-x-hidden overflow-y-auto bg-[var(--pbl-bg)] text-[var(--pbl-text)]">
      <div className={cn(styles.workspaceContent, "mx-auto flex min-h-full w-full flex-col gap-3 px-4 py-3 sm:px-6 sm:py-4")}>
        <header className="flex flex-col gap-2 border-b border-[var(--pbl-border)] pb-2" data-testid="quick-generation-command-bar">
          <div className={styles.commandRow}>
            {onLeave ? <button className={controlClass} onClick={onLeave} type="button"><ArrowLeft className="size-4" />返回课程库</button> : null}
            {beforeStart ? (
              <h1 className={styles.queueTitle} title={courseName}>{courseName || "课程生成"}</h1>
            ) : <div className={styles.commandMetrics}>
              <span className="whitespace-nowrap text-xs text-[var(--pbl-text-muted)] sm:text-sm"
                aria-label={tokenUsage > 0 ? `本次课程生成约使用 ${Math.round(tokenUsage)} tokens` : completed ? "本次课程生成未产生新的 token 用量" : "正在统计本次课程生成 token 用量"}
                data-testid="course-generation-token-usage" title="基于模型回传数据与文本长度估算，仅供参考">
                AI 用量 <span className="ml-2 tabular-nums">{formatTokenUsage(tokenUsage, completed)}</span>
              </span>
              <section aria-label="课程生成状态" className={cn(styles.commandProgress, "text-xs leading-5 sm:text-sm")}>
                <h1 className={statusLabel ? "font-medium text-[var(--pbl-text-strong)]" : "sr-only"}>{statusLabel ?? "课程生成"}</h1>
                <div className="flex w-24 items-center gap-2 sm:w-40">
                  <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--pbl-border)]" role="progressbar"
                    aria-label="课程生成总进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={safeProgress}>
                    <div className={cn("h-full origin-left rounded-full", failed || recovering ? "bg-amber-600" : "bg-[var(--pbl-teacher)]")}
                      style={{ transform: `scaleX(${safeProgress / 100})` }} data-testid="quick-generation-progress-flow" />
                  </div>
                  <span className="font-medium tabular-nums">{safeProgress}%</span>
                </div>
                <span className="whitespace-nowrap tabular-nums text-[var(--pbl-text-muted)]">
                  已用时 {elapsedLabel}
                </span>
              </section>
            </div>}
            <div className={cn(styles.commandActions, "flex flex-wrap items-center gap-1.5 sm:gap-2")}>
              {onViewOutline && (!beforeStart || outlineDetailsAvailable) ? <button className={controlClass} disabled={!outlineDetailsAvailable} onClick={onViewOutline} type="button"><BookOpenCheck className="size-4" />查看大纲与蓝图</button> : null}
              {(previewScenesCount > 0 || !beforeStart && !completed && !failed) ? <button className={controlClass} disabled={previewScenesCount <= 0 || !onPreviewGenerated} onClick={onPreviewGenerated} type="button"><Eye className="size-4" />{previewScenesCount > 0 ? `预览已生成 ${previewScenesCount} 页` : "预览生成"}</button> : null}
              {failed ? <>
                {onReturnToPreparation ? <button className={controlClass} onClick={onReturnToPreparation} type="button">返回备课</button> : null}
                <GenerationRecoveryAction action={recoveryAction} configurationHref={configurationHref} onConfirmSource={onConfirmSource ?? (() => undefined)} onInspect={onInspectRecovery ?? (() => undefined)} />
                <button className={primaryClass} disabled={retrying || !onRetry || !recoveryAvailable} onClick={onRetry} type="button"><RotateCcw className="size-4" />{retrying ? "正在恢复" : "恢复生成"}</button>
              </> : completed ? <button className={primaryClass} onClick={onOpenCourse} type="button">查看课程总览<ArrowRight className="size-4" /></button> : <button
                className={cn(controlClass, confirmCancel && "border-red-600 bg-red-600 text-white hover:bg-red-700")}
                disabled={cancelling} onClick={onCancel} type="button"><Square className="size-3" fill="currentColor" />{cancelling ? "正在中断" : confirmCancel ? "确认中断" : "中断生成"}</button>}
            </div>
          </div>
          {reviewAvailable ? (
            <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
              <button className={primaryClass} onClick={firstSectionTest && activeReviewKind === "outline" && onViewOutline ? onViewOutline : onReview} type="button">
                {reviewButtonLabel}<ArrowRight className="size-4" />
              </button>
              {!paused && reviewCountdown !== null ? <span className="text-sm tabular-nums text-[var(--pbl-text-muted)]">{reviewCountdown > 0 ? `${reviewCountdown} 秒后自动继续` : "正在自动继续"}</span> : null}
            </div>
          ) : null}
          {backgroundEnabled === false && !failed && !completed ? <p className="text-xs text-[var(--pbl-text-muted)]">当前环境请保持页面打开，任务与已完成内容已保存。</p> : null}
          {syncError ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2" role="status"><div className="text-sm leading-6 text-amber-950"><p>暂时无法同步生成进度，请重新同步。如果仍无法同步，{GENERATION_SUPPORT_MESSAGE}</p>{lastSyncedAt ? <p>最后同步 {new Date(lastSyncedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</p> : null}</div>{onRefreshSync ? <button className={controlClass} disabled={syncing} onClick={onRefreshSync} type="button">{syncing ? "正在同步" : "重新同步"}</button> : null}</div> : null}
          {recovering && !failed ? <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm leading-6 text-amber-950" role="status">任务心跳暂时中断，系统正在重新连接后台生成任务。已完成内容已经保存。</p> : null}
          {failed ? <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm leading-6 text-amber-950" role="alert">{failureMessage || teacherGenerationFailureMessage()}</p> : null}
          {operationError ? <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm leading-6 text-red-950" role="alert">{operationError}</p> : null}
          {!queueOnly && queueNotice}
        </header>

        <main className="min-h-0 flex-1 flex flex-col">
          {queueOnly ? queueNotice : (
          <div className={styles.artifacts} data-has-directory={artifacts.length > 0 || undefined}>
            {artifacts.length > 0 ? (
              <nav aria-label="生成记录" className={styles.directory}>
                <h2>生成记录</h2>
                <ol ref={artifactList}>{artifacts.map((artifact, index) => {
                  const latest = artifact.id === latestRecordId;
                  return (
                    <li key={artifact.id}>
                      <button aria-current={index === safeActiveIndex ? "step" : undefined}
                        aria-label={artifact.title} aria-describedby={latest ? latestRecordStatusId : undefined}
                        data-accent={artifact.accent} data-latest={latest || undefined}
                        onClick={() => selectArtifact(index)} type="button">
                        <span className={styles.recordMarker} aria-hidden="true" />
                        <span className={styles.recordText}>
                          {artifact.title}
                          {latest ? <span id={latestRecordStatusId} className={styles.recordStatus}>最新进展</span> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}</ol>
              </nav>
            ) : null}
            <section
              ref={deck}
              aria-label={safeActiveIndex >= 0 ? `第 ${safeActiveIndex + 1} 张，共 ${artifacts.length} 张` : "课程生成内容"}
              aria-roledescription={artifacts.length > 1 ? "卡片轮播" : undefined}
              className={styles.deck}
              data-paged={artifacts.length > 1 || undefined}
              data-testid="quick-generation-main-card-stage"
              onTouchStart={(event) => {
                const touch = event.touches[0];
                touchStart.current = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
              }}
              onTouchCancel={() => { touchStart.current = null; }}
              onTouchEnd={(event) => {
                const start = touchStart.current;
                const end = event.changedTouches[0];
                touchStart.current = null;
                if (!start || !end) return;
                const dx = end.clientX - start.x;
                const dy = end.clientY - start.y;
                if (Math.abs(dx) >= 52 && Math.abs(dx) > 1.4 * Math.abs(dy)) {
                  selectArtifact(safeActiveIndex - Math.sign(dx));
                }
              }}
              onKeyDown={(event) => {
                if (!(event.target instanceof HTMLButtonElement && event.target.dataset.side)) return;
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                selectArtifact(safeActiveIndex + (event.key === "ArrowLeft" ? -1 : 1));
              }}
            >
              {previousArtifact ? <div aria-hidden="true" className={styles.backCard} data-side="previous" data-accent={previousArtifact.accent} /> : null}
              {nextArtifact ? <div aria-hidden="true" className={styles.backCard} data-side="next" data-accent={nextArtifact.accent} /> : null}
              {artifacts.length > 1 ? (
                <button className={styles.turn} data-side="previous" aria-disabled={!previousArtifact}
                  aria-label={previousArtifact ? `查看上一张：${previousArtifact.title}` : "查看上一张"}
                  onClick={() => selectArtifact(safeActiveIndex - 1)} type="button"><ArrowLeft aria-hidden="true" size={18} /></button>
              ) : null}
              <div key={displayed.id} className={styles.cardViewport} data-accent={displayed.accent}
                data-direction={direction === 0 ? undefined : direction > 0 ? "next" : "previous"}>
                <article className={styles.slide}>
                  <ArtifactCard artifact={displayed} active={!statusLabel && !waiting}
                    scopeLabel={testMode ? (firstSectionTest ? "首小节测试" : "测试模式") : undefined}
                    suspendedLabel={failed ? "等待重试" : recovering ? "正在恢复" : cancelling ? "正在中断" : paused ? "已暂停" : waiting ? "等待资源" : undefined} />
                </article>
              </div>
              {artifacts.length > 1 ? (
                <button className={styles.turn} data-side="next" aria-disabled={!nextArtifact}
                  aria-label={nextArtifact ? `查看下一张：${nextArtifact.title}` : "查看下一张"}
                  onClick={() => selectArtifact(safeActiveIndex + 1)} type="button"><ArrowRight aria-hidden="true" size={18} /></button>
              ) : null}
            </section>
          </div>
          )}
        </main>
      </div>
    </div>
  );
}

function formatTokenUsage(tokens: number, completed: boolean): string {
  const safeTokens = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  if (safeTokens === 0) return completed ? "≈ 0 tokens" : "统计中";
  if (safeTokens < 1_000) return `≈ ${safeTokens} tokens`;
  if (safeTokens < 1_000_000) {
    const value = safeTokens >= 100_000
      ? Math.round(safeTokens / 1_000)
      : (safeTokens / 1_000).toFixed(1).replace(/\.0$/, "");
    return `≈ ${value}k tokens`;
  }
  return `≈ ${(safeTokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}m tokens`;
}

function ArtifactCard({ artifact, active, scopeLabel, suspendedLabel }: {
  artifact: CourseDesignGenerationArtifact;
  active: boolean;
  scopeLabel?: string;
  suspendedLabel?: string;
}) {
  const Icon = artifact.visualization?.generationPlan ? BrainCircuit : ICONS[artifact.kind];

  return (
    <>
      <header className={cn(styles.cardHeader, "flex items-start justify-between gap-3 border-b border-[var(--pbl-border-soft)] pb-3")}>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className={cn("text-xs font-semibold", accentText(artifact.accent))}>{artifact.eyebrow}{scopeLabel ? <span className="font-medium text-[var(--pbl-text-muted)]"> · {scopeLabel}</span> : null}</p>
          <h2 className={cn(styles.cardTitle, "mt-1.5 text-[24px] font-medium leading-tight text-[var(--pbl-text-strong)] sm:text-[30px]")}>{artifact.title}</h2>
          {artifact.summary ? <p className="mt-1.5 text-sm leading-5 text-[var(--pbl-text-muted)]">{artifact.summary}</p> : null}
        </div>
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--pbl-surface-soft)] text-[var(--pbl-teacher)]"><Icon className="size-5" /></span>
      </header>

      <div className={styles.cardContent} data-testid="quick-generation-card-content">
        <ArtifactBody artifact={artifact} active={active} suspendedLabel={suspendedLabel} />
      </div>
    </>
  );
}

function ArtifactBody({ artifact, active, suspendedLabel }: { artifact: CourseDesignGenerationArtifact; active: boolean; suspendedLabel?: string }) {
  if (artifact.visualization?.generationPlan) return <AiLearningPageProductionPreview artifact={artifact} suspendedLabel={suspendedLabel} />;
  if (artifact.visualization?.resourcePlan) return <AiLearningResourcePreview artifact={artifact} active={active} />;
  if (artifact.id.startsWith("classroom-pages-")) return <PageProductionPreview artifact={artifact} />;
  if (artifact.id === "classroom-media-assets") return <ProductionStatusPreview artifact={artifact} label="媒体制作进度" />;
  if (artifact.id === "classroom-tts-assets") return <ProductionStatusPreview artifact={artifact} label="语音制作进度" />;
  if (artifact.kind === "pages") return <OutlinePreview artifact={artifact} />;
  if (artifact.kind === "timeline") return <TimelinePreview artifact={artifact} />;
  if (artifact.kind === "rubric") return <RubricPreview artifact={artifact} />;
  if (artifact.kind === "graph") return <GraphPreview artifact={artifact} />;
  if (artifact.kind === "outcome") return <OutcomePreview artifact={artifact} />;
  if (artifact.kind === "branches") return <BranchPreview artifact={artifact} />;
  if (artifact.kind === "audit") return <AuditPreview artifact={artifact} />;
  return <FactsPreview artifact={artifact} />;
}

type PageStageProgress = NonNullable<NonNullable<NonNullable<CourseDesignGenerationArtifact["visualization"]>["generationPlan"]>["stageProgress"]>[number];
type PageStageId = PageStageProgress["stage"];

const PAGE_STAGE_CONFIG: Array<{
  id: PageStageId;
  label: string;
  icon: typeof BookOpenCheck;
}> = [
  { id: "content", label: "页面正文与版式", icon: BookOpenCheck },
  { id: "narration", label: "整节连贯讲稿", icon: Mic2 },
  { id: "actions", label: "讲授动作", icon: Route },
  { id: "assembling", label: "组装保存", icon: CheckCircle2 },
];

function activePageStage(stage: string): PageStageId {
  if (stage === "narration" || stage === "actions" || stage === "assembling") return stage;
  return "content";
}

function resolvedStageProgress(
  plan: NonNullable<NonNullable<CourseDesignGenerationArtifact["visualization"]>["generationPlan"]>,
): PageStageProgress[] {
  if (plan.stageProgress?.length) {
    return PAGE_STAGE_CONFIG.map(({ id }) => plan.stageProgress?.find((stage) => stage.stage === id) ?? {
      stage: id,
      total: id === "narration" ? plan.scenes.filter((scene) => scene.type !== "quiz").length : plan.totalScenes,
      completedPages: [],
      activePages: [],
      failedPages: [],
    });
  }

  const stageOrder: PageStageId[] = ["content", "narration", "actions", "assembling"];
  return PAGE_STAGE_CONFIG.map(({ id }) => {
    const total = id === "narration" ? plan.scenes.filter((scene) => scene.type !== "quiz").length : plan.totalScenes;
    const completedPages = new Set(Array.from({ length: Math.min(plan.completedScenes, total) }, (_, index) => index + 1));
    const activePages: PageStageProgress["activePages"] = [];
    for (const page of plan.activePages ?? []) {
      const currentStage = activePageStage(page.stage);
      if (currentStage === id) {
        activePages.push({ index: page.index, title: page.title, retryCount: page.retryCount });
      } else if (stageOrder.indexOf(currentStage) > stageOrder.indexOf(id)) {
        completedPages.add(page.index);
      }
    }
    return {
      stage: id,
      total,
      completedPages: [...completedPages].filter((page) => page <= plan.totalScenes).sort((left, right) => left - right),
      activePages,
      failedPages: [],
    };
  });
}

function compactPageNumbers(pages: number[]): string {
  const ordered = [...new Set(pages)].sort((left, right) => left - right);
  if (!ordered.length) return "暂无";
  const ranges: string[] = [];
  let start = ordered[0]!;
  let end = start;
  for (const page of ordered.slice(1)) {
    if (page === end + 1) {
      end = page;
      continue;
    }
    ranges.push(start === end ? `${start}` : `${start}–${end}`);
    start = page;
    end = page;
  }
  ranges.push(start === end ? `${start}` : `${start}–${end}`);
  return `第 ${ranges.join("、")} 页`;
}

function stageState(stage: PageStageProgress, planStatus: string): { label: string; tone: "waiting" | "active" | "retry" | "done" | "failed" } {
  if (stage.failedPages.length) return { label: "有失败", tone: "failed" };
  if (stage.activePages.some((page) => (page.retryCount ?? 0) > 0)) return { label: "正在重试", tone: "retry" };
  if (stage.activePages.length) return { label: "进行中", tone: "active" };
  if (stage.total === 0) return { label: "无需生成", tone: "done" };
  if (stage.completedPages.length >= stage.total) return { label: "已完成", tone: "done" };
  if (planStatus === "failed") return { label: "等待继续", tone: "retry" };
  return { label: stage.completedPages.length ? "等待后续" : "等待开始", tone: "waiting" };
}

function AiLearningPageProductionPreview({ artifact, suspendedLabel }: { artifact: CourseDesignGenerationArtifact; suspendedLabel?: string }) {
  const reducedMotion = useReducedMotion();
  const plan = artifact.visualization?.generationPlan;
  if (!plan) return <TimelinePreview artifact={artifact} />;

  const sceneCounts = plan.scenes.reduce<Record<string, number>>((counts, scene) => {
    counts[scene.type] = (counts[scene.type] ?? 0) + 1;
    return counts;
  }, {});
  const statusLabels = { queued: "等待开始", running: "正在生成", recovering: "正在恢复", cancelling: "正在中断", cancelled: "已中断", completed: "已完成", failed: "等待重试" };
  const statusLabel = suspendedLabel ?? statusLabels[plan.status];
  const stages = resolvedStageProgress(plan);
  const completedUnits = stages.reduce((total, stage) => total + Math.min(stage.completedPages.length, stage.total), 0);
  const totalUnits = stages.reduce((total, stage) => total + stage.total, 0);
  const stageProgress = totalUnits > 0 ? Math.min(100, (completedUnits / totalUnits) * 100) : 0;
  const runningPages = new Set(stages.flatMap((stage) => stage.activePages.map((page) => page.index))).size;
  const retryingPages = new Set(stages.flatMap((stage) => stage.activePages.filter((page) => (page.retryCount ?? 0) > 0).map((page) => page.index))).size;

  return (
    <div className={styles.pageProduction}>
      <motion.section
        animate={{ opacity: 1, x: 0 }}
        className={cn(styles.productionOverview, "min-w-0 border-l-2 border-[var(--pbl-teacher)] bg-[var(--pbl-teacher-soft)]/55 p-3 text-[var(--pbl-text)]")}
        initial={false}
      >
        <div className={styles.productionOverviewLead}>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-semibold text-[var(--pbl-teacher)]">制作总览</span>
            <span className="text-xs font-medium tabular-nums text-[var(--pbl-text-subtle)]">{plan.totalScenes || "—"} 个页面</span>
          </div>

          <div className={cn(styles.productionTotal, "mt-3 flex flex-wrap items-baseline gap-1.5")}>
            <strong className="font-editorial text-[34px] font-semibold leading-none tabular-nums">{completedUnits}</strong>
            <span className="pb-1 text-sm font-semibold tabular-nums text-[var(--pbl-text-muted)]">/ {totalUnits || "—"} 项已完成</span>
          </div>
          <div aria-label="课堂页面阶段任务进度" aria-valuemax={totalUnits || 100} aria-valuemin={0} aria-valuenow={completedUnits} aria-valuetext={totalUnits > 0 ? `已完成 ${completedUnits} / ${totalUnits} 项阶段任务` : "等待页面计划"} className={cn(styles.productionTrack, "mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--pbl-border)]")} role="progressbar">
            <motion.div animate={{ width: `${stageProgress}%` }} className="h-full rounded-full bg-[var(--pbl-teacher)]" initial={false} transition={{ duration: reducedMotion ? 0 : .5 }} />
          </div>
        </div>
        <div>
          <div className="grid grid-cols-3">
            {[
              { label: "执行中", value: runningPages },
              { label: "重试中", value: retryingPages },
              { label: "已保存页", value: plan.completedScenes },
            ].map((stat) => (
              <div className={cn(styles.productionStat, "min-w-0 border-l border-[var(--pbl-border)] px-1 py-1.5 text-center first:border-l-0")} key={stat.label}>
                <strong className="block text-[15px] leading-none tabular-nums">{stat.value}</strong>
                <span className="mt-1 block whitespace-nowrap text-xs text-[var(--pbl-text-muted)]">{stat.label}</span>
              </div>
            ))}
          </div>
          <p className="mt-1 text-center text-xs text-[var(--pbl-text-subtle)]">预计授课 {formatPlanDuration(plan.estimatedDuration)} · 讲解 {sceneCounts.slide ?? 0} 页</p>
        </div>
      </motion.section>

      <section className="min-w-0">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-xs font-semibold text-[var(--pbl-teacher)]">分阶段制作进度</h3>
          <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold", suspendedLabel || ["failed", "cancelled", "cancelling", "recovering"].includes(plan.status) ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-blue-700")}>
            <span className="size-1.5 rounded-full bg-current" />{statusLabel}
          </span>
        </div>

        <div className={cn(styles.pageStages, "mt-2")} aria-label="页面制作阶段进度">
          {stages.map((stage, index) => {
            const config = PAGE_STAGE_CONFIG.find((item) => item.id === stage.stage)!;
            const Icon = config.icon;
            const state = stageState(stage, plan.status);
            const percentage = stage.total > 0 ? Math.min(100, (stage.completedPages.length / stage.total) * 100) : 100;
            const activeNumbers = stage.activePages.map((page) => page.index);
            const failedNumbers = stage.failedPages.map((page) => page.index);
            const pending = Math.max(0, stage.total - new Set([...stage.completedPages, ...activeNumbers, ...failedNumbers]).size);
            const retrying = stage.activePages.some((page) => (page.retryCount ?? 0) > 0);
            return (
              <motion.section
                animate={{ opacity: 1, y: 0 }}
                className={cn(styles.pageStage, "flex min-w-0 flex-col rounded-lg border border-[var(--pbl-border)] px-3 py-2.5")}
                initial={false}
                key={stage.stage}
                transition={{ delay: index * .06 }}
              >
                <div className="flex flex-wrap items-start justify-between gap-1.5">
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="grid size-7 shrink-0 place-items-center rounded-[var(--radius-sm)] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] text-[var(--pbl-teacher)]"><Icon className="size-3.5" /></span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--pbl-text)]">{config.label}</p>
                    </div>
                  </div>
                  <span className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold",
                    state.tone === "done" && "bg-emerald-50 text-emerald-700",
                    state.tone === "active" && "bg-blue-50 text-blue-700",
                    state.tone === "retry" && "bg-amber-50 text-amber-800",
                    state.tone === "failed" && "bg-red-50 text-red-700",
                    state.tone === "waiting" && "bg-stone-100 text-stone-500",
                  )}>{state.label}</span>
                </div>

                <div
                  aria-label={`${config.label}进度`}
                  aria-valuemax={stage.total || 100}
                  aria-valuemin={0}
                  aria-valuenow={stage.completedPages.length}
                  aria-valuetext={stage.total > 0 ? `已完成 ${stage.completedPages.length} / ${stage.total} 页` : "无需生成"}
                  className="my-2"
                  role="progressbar"
                >
                  <div className="flex items-center gap-2">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--pbl-border-soft)]">
                      <motion.span animate={{ width: `${percentage}%` }} className={cn("block h-full rounded-full", state.tone === "failed" ? "bg-red-500" : state.tone === "retry" ? "bg-amber-500" : "bg-[var(--pbl-teacher)]")} initial={false} transition={{ duration: reducedMotion ? 0 : .45 }} />
                    </div>
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-[var(--pbl-text-muted)]">{stage.completedPages.length}/{stage.total}</span>
                  </div>
                </div>

                <div className="mt-auto space-y-0.5 border-t border-[var(--pbl-border-soft)] pt-1.5 text-xs leading-4">
                  <p className="flex min-w-0 items-baseline gap-1.5"><span className="shrink-0 font-semibold text-emerald-700">成功</span><span className="text-[var(--pbl-text-muted)]">{compactPageNumbers(stage.completedPages)}</span></p>
                  {activeNumbers.length ? <p className="flex min-w-0 items-baseline gap-1.5"><span className={cn("shrink-0 font-semibold", retrying ? "text-amber-700" : "text-blue-700")}>{retrying ? "重试" : "生成"}</span><span className="text-[var(--pbl-text-muted)]">{compactPageNumbers(activeNumbers)}</span></p> : null}
                  {failedNumbers.length ? <p className="flex min-w-0 items-baseline gap-1.5"><span className="shrink-0 font-semibold text-red-700">失败</span><span className="text-[var(--pbl-text-muted)]">{compactPageNumbers(failedNumbers)}</span></p> : null}
                  <p className="text-[var(--pbl-text-subtle)]">队列中 {pending} 页</p>
                </div>
              </motion.section>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function AiLearningResourcePreview({ artifact, active }: { artifact: CourseDesignGenerationArtifact; active: boolean }) {
  const plan = artifact.visualization?.resourcePlan;
  if (!plan) return <FactsPreview artifact={artifact} />;
  const icons = { routing: Link2, adaptive: Route, media: ImageIcon, tts: Mic2 };
  const statusText = { pending: "等待开始", running: "正在处理", completed: "已完成", warning: "部分待处理", skipped: "无需生成" };
  return (
    <div className="grid min-h-[250px] content-center gap-x-6 sm:grid-cols-2">
      {plan.lanes.map((lane, index) => {
        const Icon = icons[lane.id];
        const percentage = lane.total && lane.total > 0 ? Math.min(100, ((lane.completed ?? 0) / lane.total) * 100) : null;
        return (
          <motion.section
            animate={{ opacity: 1, y: 0 }}
            className="border-t border-[var(--pbl-border)] py-4"
            initial={false}
            key={lane.id}
            transition={{ delay: index * .07 }}
          >
            <div className="flex items-start gap-3">
              <span className={cn(
                "relative grid size-9 shrink-0 place-items-center rounded-[var(--radius-md)] border",
                lane.status === "completed" && "border-emerald-200 bg-emerald-50 text-emerald-700",
                lane.status === "warning" && "border-amber-200 bg-amber-50 text-amber-800",
                !["completed", "warning"].includes(lane.status) && "border-[var(--pbl-teacher-border)] bg-[var(--pbl-teacher-soft)] text-[var(--pbl-teacher)]",
              )}>
                <Icon className="size-4" />
                {active && lane.status === "running" ? <span aria-hidden className="absolute -bottom-1 -right-1 size-2 rounded-full bg-emerald-500 ring-2 ring-white " /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-[var(--pbl-text)]">{lane.label}</p>
                  <span className="shrink-0 text-xs font-semibold text-[var(--pbl-text-subtle)]">{statusText[lane.status]}</span>
                </div>
                <p className="mt-1 text-xs leading-[15px] text-[var(--pbl-text-muted)]">{lane.message}</p>
                {percentage !== null ? (
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--pbl-border-soft)]"><motion.span animate={{ width: `${percentage}%` }} className="block h-full bg-[var(--pbl-teacher)]" initial={false} /></div>
                    <span className="text-xs tabular-nums text-[var(--pbl-text-subtle)]">{lane.completed ?? 0}/{lane.total}</span>
                  </div>
                ) : null}
              </div>
            </div>
          </motion.section>
        );
      })}
    </div>
  );
}

function FactsPreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  const [lead, ...rest] = artifact.items;
  return (
    <div className={styles.facts} data-has-details={rest.length > 0 || undefined}>
      <motion.section className="min-w-0 self-start border-l-2 border-[var(--pbl-teacher)] bg-[linear-gradient(90deg,var(--pbl-teacher-soft),transparent_82%)] px-4 py-3" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }}>
        <div className="relative">
          <p className="text-xs font-semibold  text-[var(--pbl-text-subtle)]">{lead?.label ?? "课程信息"}</p>
          <p className="mt-3 font-editorial text-[24px] font-semibold leading-tight text-[var(--pbl-text-strong)]">{lead?.value ?? artifact.title}</p>
        </div>
        {lead?.meta ? <p className="mt-3 max-w-md text-sm leading-5 text-[var(--pbl-text-muted)]">{lead.meta}</p> : null}
      </motion.section>
      {rest.length > 0 ? <dl className={styles.factsDetails}>
        {rest.map((item, index) => (
          <motion.div className="min-w-0 border-t border-[var(--pbl-border)] pt-1.5" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(index * .05, .25) }} key={`${item.label}-${index}`}>
            <dt className="text-xs font-semibold text-[var(--pbl-text-subtle)]">{item.label}</dt>
            <dd className="mt-0.5 min-w-0"><p className="text-sm font-semibold leading-[18px] text-[var(--pbl-text)]">{item.value}</p>{item.meta ? <p className="mt-0.5 text-xs text-[var(--pbl-text-subtle)]">{item.meta}</p> : null}</dd>
          </motion.div>
        ))}
      </dl> : null}
    </div>
  );
}

function GraphPreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  if (artifact.visualization?.knowledgeGraph) {
    const levelOrder = ["foundation", "core", "application", "extension"] as const;
    const levelLabel = { foundation: "基础", core: "核心", application: "应用", extension: "拓展" };
    const pointById = new Map((artifact.visualization.knowledgePoints ?? []).map((point) => [point.id, point]));
    const groups = levelOrder.map((level) => ({
      level,
      points: artifact.visualization!.knowledgeGraph!.nodes.filter((node) => (node.level ?? pointById.get(node.id)?.level ?? "core") === level),
    })).filter((group) => group.points.length > 0);
    const scopePlan = artifact.visualization.knowledgeScopePlan;
    const teachingOrder = scopePlan?.teachingOrder;
    if (teachingOrder) {
      const anchors = new Map(teachingOrder.anchors.map((anchor) => [anchor.knowledgePointId, anchor]));
      return (
        <div>
          <p className="pb-2 text-xs text-[var(--pbl-text-muted)]">课堂按主教材相关概念的原文顺序展开；必要调整会说明原因。</p>
          <ol aria-label="教材教学顺序" className={cn(styles.teachingOrder, "border-b border-[var(--pbl-border)]")}>
            {teachingOrder.knowledgePointIds.map((id, index) => {
              const point = pointById.get(id);
              const anchor = anchors.get(id);
              const adjustments = teachingOrder.adjustments.filter((item) => item.knowledgePointId === id);
              return (
                <li className="grid grid-cols-[26px_minmax(0,1fr)] gap-2 border-t border-[var(--pbl-border-soft)] py-2" key={id}>
                  <span className="text-sm font-semibold tabular-nums text-[var(--pbl-teacher)]">{index + 1}.</span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--pbl-text)]">{point?.name ?? id}</p>
                    <p className="mt-0.5 text-xs leading-4 text-[var(--pbl-text-muted)]">{anchor?.status === "primary-textbook"
                      ? `主教材：${anchor.sectionPath.join(" › ") || "已定位正文"}`
                      : "主教材中暂无可定位的本课解释；按知识依赖衔接"}</p>
                    {adjustments.map((adjustment) => (
                      <p className="mt-1 text-xs leading-4 text-[var(--pbl-warning)]" key={`${adjustment.knowledgePointId}-${adjustment.beforeKnowledgePointId}`}>
                        调整至“{pointById.get(adjustment.beforeKnowledgePointId)?.name ?? adjustment.beforeKnowledgePointId}”之前：{adjustment.obstacle}；{adjustment.basis}
                      </p>
                    ))}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      );
    }
    const scopeCounts = scopePlan
      ? {
          standalone: scopePlan.decisions.filter((decision) => decision.disposition === "standalone").length,
          embedded: scopePlan.decisions.filter((decision) => decision.disposition === "embedded").length,
          deferred: scopePlan.decisions.filter((decision) => decision.disposition === "deferred").length,
        }
      : undefined;
    return (
      <div className="flex min-h-[250px] flex-col">
        <div className="grid flex-1 divide-y divide-[var(--pbl-border)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          {groups.map((group, groupIndex) => (
            <motion.section className="relative px-4 py-3 first:pl-0 last:pr-0" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: groupIndex * .08 }} key={group.level}>
              <div className="flex items-center gap-2">
                <span className="grid size-5 place-items-center rounded-full bg-[var(--pbl-teacher-soft)] text-xs font-bold text-[var(--pbl-teacher)]">{groupIndex + 1}</span>
                <p className="text-xs font-semibold  text-[var(--pbl-text-subtle)]">{levelLabel[group.level]}</p>
              </div>
              <div className="mt-4 space-y-4">
                {group.points.slice(0, 3).map((node) => {
                  const point = pointById.get(node.id);
                  return (
                    <div className="border-l border-[var(--pbl-teacher-border)] pl-3" key={node.id}>
                      <p className="text-sm font-semibold leading-[18px] text-[var(--pbl-text)]">{node.label}</p>
                      {(node.description || point?.description) ? <p className="mt-1 line-clamp-2 text-xs leading-[15px] text-[var(--pbl-text-subtle)]">{node.description || point?.description}</p> : null}
                    </div>
                  );
                })}
              </div>
              {groupIndex < groups.length - 1 ? <motion.span className="absolute -right-2.5 top-3.5 z-10 hidden bg-white sm:block"><ArrowRight className="size-4 text-[var(--pbl-teacher-border)]" /></motion.span> : null}
            </motion.section>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3 border-t border-[var(--pbl-border-soft)] pt-3 text-xs text-[var(--pbl-text-subtle)]">
          <span className="font-semibold text-[var(--pbl-teacher)]">学习逻辑</span>
          <span className="truncate">{artifact.visualization.knowledgeGraph.edges.slice(0, 4).map((edge) => edge.label).filter(Boolean).join(" · ") || `${artifact.visualization.knowledgeGraph.edges.length} 条知识关联`}</span>
        </div>
        {scopePlan && scopeCounts ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--pbl-text-subtle)]">
            <span className="font-semibold text-[var(--pbl-teacher)]">知识范围</span>
            <span>{scopePlan.policyVersion
              ? `${scopePlan.planningDurationMin} 分钟：资源包必授 ${scopePlan.sourcePointCount} 项全部保留，图谱共 ${scopePlan.targetPointCount} 个课程知识点；相关知识可组合讲授和展示`
              : `${scopePlan.planningDurationMin} 分钟：形成 ${scopePlan.targetPointCount} 个教学目标；来源概念独立 ${scopeCounts.standalone} 项 · 并入 ${scopeCounts.embedded} 项 · 后续承接 ${scopeCounts.deferred} 项`}</span>
            <span>解释与活动 {scopePlan.explanationAndActivityMin} 分钟 · 检测反馈 {scopePlan.assessmentReserveMin} 分钟</span>
          </div>
        ) : null}
      </div>
    );
  }
  if (artifact.id === "knowledge-relations") {
    return (
      <div className="divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">
        {artifact.items.map((item, index) => {
          const [source, target] = item.value.split("→").map((value) => value.trim());
          return (
            <motion.div className="grid grid-cols-[1fr_68px_1fr] items-center gap-3 py-3" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: index * .07 }} key={`${item.value}-${index}`}>
              <p className="text-right text-sm font-semibold text-[var(--pbl-text)]">{source}</p>
              <div className="flex items-center gap-1"><span className="h-px flex-1 bg-[var(--pbl-ai-border)]" /><span className="text-xs text-[var(--pbl-ai)]">{item.label}</span><ArrowRight className="size-3 text-[var(--pbl-ai)]" /></div>
              <p className="text-sm font-semibold text-[var(--pbl-text)]">{target}</p>
            </motion.div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="grid min-h-[250px] content-center gap-x-7 gap-y-3 sm:grid-cols-2">
      {artifact.items.map((item, index) => (
        <motion.div className="grid grid-cols-[24px_1fr] gap-3 border-b border-[var(--pbl-border)] py-3" initial={{ opacity: 0, x: index % 2 ? 8 : -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: index * .07 }} key={`${item.value}-${index}`}>
          <span className="grid size-5 place-items-center rounded-full bg-[var(--pbl-teacher-soft)] text-xs font-semibold text-[var(--pbl-teacher)]">{index + 1}</span><div><p className="text-xs text-[var(--pbl-text-subtle)]">{item.label}</p><p className="mt-1 line-clamp-2 text-xs font-semibold leading-[16px] text-[var(--pbl-text)]">{item.value}</p></div>
        </motion.div>
      ))}
    </div>
  );
}

function RubricPreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  const colors = ["#2563eb", "#f97316", "#16a34a", "#8b5cf6", "#0891b2", "#db2777", "#65a30d", "#d97706"];
  const ruleRadius = 50;
  const ruleCircumference = 2 * Math.PI * ruleRadius;
  const evaluatorRadius = 62;
  const evaluatorCircumference = 2 * Math.PI * evaluatorRadius;
  const weightedItems = artifact.items.map((item, index) => ({
    ...item,
    color: colors[index % colors.length],
    evaluator: resolveEvaluationRole(item, index),
    weight: Number(item.label.match(/(\d+(?:\.\d+)?)\s*%/)?.[1] ?? 1),
  }));
  const totalWeight = weightedItems.reduce((total, item) => total + item.weight, 0) || 1;
  const segments = weightedItems.reduce<Array<(typeof weightedItems)[number] & { angle: number; startAngle: number }>>((result, item) => {
    const previous = result.at(-1);
    const startAngle = previous ? previous.startAngle + previous.angle : 0;
    const angle = (item.weight / totalWeight) * 360;
    return [...result, { ...item, angle, startAngle }];
  }, []);
  const teacherWeight = weightedItems.filter((item) => item.evaluator === "teacher").reduce((total, item) => total + item.weight, 0);
  const aiWeight = weightedItems.filter((item) => item.evaluator === "ai").reduce((total, item) => total + item.weight, 0);
  const evaluatorSegments = [
    { color: "#dbeafe", label: "教师评", startWeight: 0, weight: teacherWeight },
    { color: "#ede9fe", label: "AI 评", startWeight: teacherWeight, weight: aiWeight },
  ].filter((item) => item.weight > 0);

  return (
    <div className="grid min-h-[250px] gap-6 sm:grid-cols-[236px_1fr] sm:items-center">
      <div className="relative mx-auto grid size-[226px] place-items-center" data-testid="rubric-evaluation-ring">
        <svg aria-label="评价规则权重与评价主体" className="relative size-full overflow-visible" role="img" viewBox="0 0 180 180">
          <circle cx="90" cy="90" fill="none" r={evaluatorRadius} stroke="#f1f5f9" strokeWidth="28" />
          {evaluatorSegments.map((item, index) => {
            const segmentLength = (item.weight / totalWeight) * evaluatorCircumference;
            const offset = (item.startWeight / totalWeight) * evaluatorCircumference;
            return (
              <motion.circle
                animate={{ strokeDashoffset: -offset }}
                cx="90"
                cy="90"
                fill="none"
                initial={{ strokeDashoffset: evaluatorCircumference - offset }}
                key={item.label}
                r={evaluatorRadius}
                stroke={item.color}
                strokeDasharray={`${segmentLength} ${Math.max(1, evaluatorCircumference - segmentLength)}`}
                strokeLinecap="butt"
                strokeWidth="28"
                transform="rotate(-90 90 90)"
                transition={{ delay: .08 + index * .12, duration: 1.05, ease: [.22, 1, .36, 1] }}
              />
            );
          })}
          <circle cx="90" cy="90" fill="none" r={ruleRadius} stroke="rgba(255,255,255,.9)" strokeWidth="19" />
          {segments.map((item, index) => {
            const segmentLength = (item.angle / 360) * ruleCircumference;
            const offset = (item.startAngle / 360) * ruleCircumference;
            return (
              <motion.circle
                animate={{ strokeDashoffset: -offset }}
                cx="90"
                cy="90"
                fill="none"
                initial={{ strokeDashoffset: ruleCircumference - offset }}
                key={`${item.value}-weight`}
                r={ruleRadius}
                stroke={item.color}
                strokeDasharray={`${Math.max(1, segmentLength - 3.5)} ${Math.max(1, ruleCircumference - segmentLength + 3.5)}`}
                strokeLinecap="round"
                strokeWidth="13"
                transform="rotate(-90 90 90)"
                transition={{ delay: .12 + index * .11, duration: .9, ease: "easeOut" }}
              />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          <span className="text-xs font-semibold tracking-[.16em] text-[var(--pbl-text-subtle)]">评价规则</span>
          <strong className="mt-1 font-editorial text-[28px] font-semibold leading-none text-[var(--pbl-text-strong)]">{artifact.items.length}</strong>
          <span className="mt-1 text-xs text-[var(--pbl-text-subtle)]">项已对齐目标</span>
        </div>
        <div className="absolute -bottom-1 left-1/2 flex -translate-x-1/2 items-center gap-4 whitespace-nowrap text-xs font-semibold text-[var(--pbl-text-muted)]">
          <span className="inline-flex items-center gap-1.5"><i className="h-2 w-5 rounded-full bg-blue-100 ring-1 ring-blue-200" />教师评 {Math.round((teacherWeight / totalWeight) * 100)}%</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-2 w-5 rounded-full bg-violet-100 ring-1 ring-violet-200" />AI 评 {Math.round((aiWeight / totalWeight) * 100)}%</span>
        </div>
      </div>
      <div className="grid content-center divide-y divide-[var(--pbl-border-soft)] sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        {segments.map((item, index) => (
          <motion.div
            animate={{ opacity: 1, x: 0, y: 0 }}
            className="relative min-h-[92px] border-b border-[var(--pbl-border-soft)] px-3 py-2.5 sm:[&:nth-last-child(-n+2)]:border-b-0"
            initial={{ opacity: 0, x: index % 2 ? 10 : -10, y: 5 }}
            key={`${item.value}-rule`}
            transition={{ delay: .28 + index * .08, duration: .42 }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
                <p className="line-clamp-1 text-sm font-semibold text-[var(--pbl-text-strong)]">{item.value}</p>
              </div>
              <span className="shrink-0 text-xs font-bold tabular-nums" style={{ color: item.color }}>{item.weight}%</span>
            </div>
            {item.meta ? <p className="mt-2 line-clamp-2 pl-4 text-xs leading-[15px] text-[var(--pbl-text-muted)]">{item.meta}</p> : null}
            <span className={cn("mt-2 ml-4 inline-flex items-center gap-1.5 text-xs font-semibold", item.evaluator === "ai" ? "text-violet-700" : "text-blue-700")}><i className={cn("h-1.5 w-3 rounded-full", item.evaluator === "ai" ? "bg-violet-100 ring-1 ring-violet-200" : "bg-blue-100 ring-1 ring-blue-200")} />{item.evaluator === "ai" ? "AI 评" : "教师评"}</span>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

function TimelinePreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  const roleLayout = artifact.id === "teaching-roles";
  if (!roleLayout) {
    const durations = artifact.items.map((item) => Number(item.label.match(/(\d+)/)?.[1] ?? 1));
    const total = durations.reduce((sum, value) => sum + value, 0) || 1;
    return (
      <div className="flex min-h-[250px] flex-col justify-center">
        <div className="mb-3 flex items-baseline justify-between"><span className="text-xs font-semibold  text-[var(--pbl-text-subtle)]">课堂时间分配</span><span className="font-editorial text-2xl text-[var(--pbl-text-strong)]">{total} 分钟</span></div>
        <div className="relative flex h-10 overflow-hidden rounded-[var(--radius-sm)] bg-[var(--pbl-surface-soft)]">
          {artifact.items.map((item, index) => (
            <motion.div className={cn("relative flex min-w-[42px] items-center justify-center overflow-hidden border-r border-white/70 px-1.5 text-center text-xs font-semibold last:border-r-0", index % 3 === 0 ? "bg-orange-100 text-orange-900" : index % 3 === 1 ? "bg-blue-100 text-blue-900" : "bg-amber-50 text-amber-900")} initial={{ width: 0 }} animate={{ width: `${(durations[index] / total) * 100}%` }} transition={{ delay: index * .07, duration: .65 }} key={`${item.value}-${index}`}>
              <span className="line-clamp-1">{item.value}</span>
            </motion.div>
          ))}
        </div>
        <div className="relative mt-7 grid grid-cols-3 gap-x-4 gap-y-4 sm:grid-cols-6">
          <span aria-hidden className="absolute left-5 right-5 top-1.5 h-px bg-[var(--pbl-border)]" />
          {artifact.items.map((item, index) => (
            <motion.div className="relative pt-4 text-center" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .3 + index * .06 }} key={`${item.label}-${index}`}>
              <span className={cn("absolute left-1/2 top-0 size-3 -translate-x-1/2 rounded-full border-[3px] border-white", index % 2 ? "bg-blue-600" : "bg-orange-500")} />
              <p className="line-clamp-2 text-xs font-semibold leading-[15px] text-[var(--pbl-text)]">{item.value}</p><p className="mt-1 text-xs text-[var(--pbl-text-subtle)]">{item.label}</p>
            </motion.div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="min-h-[250px] divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">
      <div className="hidden grid-cols-[92px_1fr_24px_1fr] gap-3 bg-[var(--pbl-surface-soft)] px-3 py-2 text-xs font-semibold  text-[var(--pbl-text-subtle)] sm:grid"><span>阶段</span><span>教师组织</span><span /><span>AI 协作</span></div>
      {artifact.items.map((item, index) => (
        <motion.div className="grid gap-2 px-3 py-3 sm:grid-cols-[92px_1fr_24px_1fr] sm:items-start sm:gap-3" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: index * .06 }} key={`${item.label}-${index}`}>
          <p className="text-xs font-semibold text-[var(--pbl-teacher)]"><span className="mr-2 text-[var(--pbl-text-subtle)]">{String(index + 1).padStart(2, "0")}</span>{item.label}</p>
          <p className="line-clamp-2 text-xs font-medium leading-[16px] text-[var(--pbl-text)]">{item.value}</p>
          <motion.span className="mt-0.5 hidden sm:block"><ArrowRight className="size-3 text-[var(--pbl-teacher-border)]" /></motion.span>
          <p className="line-clamp-2 text-xs leading-[16px] text-[var(--pbl-text-muted)]">{item.meta?.replace(/^AI：/, "")}</p>
        </motion.div>
      ))}
    </div>
  );
}

function OutcomePreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  const [primary, ...evidence] = artifact.items;
  return (
    <div className="grid min-h-[250px] gap-7 sm:grid-cols-[.82fr_1.18fr] sm:items-stretch">
      <motion.div className="relative flex flex-col justify-between overflow-hidden border-t-2 border-orange-500 bg-[linear-gradient(180deg,var(--pbl-accent-soft),transparent)] px-4 py-4" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
        <div className="relative"><p className="text-xs font-semibold  text-[var(--pbl-accent)]">核心产出</p><p className="mt-3 font-editorial text-[25px] font-semibold leading-tight text-[var(--pbl-text-strong)]">{primary?.value ?? artifact.title}</p></div>
        <p className="relative mt-5 line-clamp-3 text-xs leading-[17px] text-[var(--pbl-text-muted)]">{primary?.meta ?? artifact.summary}</p>
      </motion.div>
      <div className="grid divide-y divide-[var(--pbl-border)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {evidence.map((item, index) => (
          <motion.div className="flex min-h-28 flex-col justify-between px-4 py-3 first:pl-0 last:pr-0" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .08 + index * .07 }} key={`${item.label}-${index}`}>
            <p className="text-xs font-semibold  text-[var(--pbl-text-subtle)]">{item.label}</p>
            <p className="mt-3 line-clamp-4 text-sm font-medium leading-[18px] text-[var(--pbl-text)]">{item.value}</p>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

function OutlinePreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  const groups = useMemo(() => {
    const ordered = new Map<string, CourseDesignGenerationArtifact["items"]>();
    for (const item of artifact.items) ordered.set(item.label, [...(ordered.get(item.label) ?? []), item]);
    return [...ordered.entries()];
  }, [artifact.items]);
  return (
    <div className="divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">
      {groups.map(([stage, items], groupIndex) => (
        <section className="grid gap-2 py-2 sm:grid-cols-[96px_minmax(0,1fr)]" key={stage}>
          <div className="flex items-start justify-between gap-2 sm:block"><p className="text-xs font-semibold text-[var(--pbl-teacher)]">{STAGE_LABELS[stage] ?? userFacingStageLabel(stage)}</p><span className="mt-1 text-xs text-[var(--pbl-text-subtle)]">{items.length} 项资源</span></div>
          <ul className={cn(styles.outlineItems, "border-l border-[var(--pbl-teacher-border)] pl-3")}>
            {items.map((item, index) => (
              <motion.li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 border-b border-[var(--pbl-border-soft)] py-1.5" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min((groupIndex + index) * .04, .32) }} key={`${item.value}-${index}`}>
                <p className="min-w-0 flex-[1_1_9rem] text-xs font-medium text-[var(--pbl-text)]">{item.value}</p>{item.meta ? <p className="text-xs text-[var(--pbl-text-subtle)]">{item.meta}</p> : null}
              </motion.li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function PageProductionPreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  const current = artifact.items.at(-1);
  return (
    <div className="grid min-h-[250px] gap-6 sm:grid-cols-[1fr_220px]">
      <motion.div className="relative flex flex-col justify-between overflow-hidden border border-[var(--pbl-teacher-border)] bg-[linear-gradient(135deg,var(--pbl-teacher-soft),#fff_62%,var(--pbl-accent-soft))] p-5" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }}>
        <div className="flex items-center justify-between border-b border-blue-100 pb-3"><p className="text-xs font-semibold  text-[var(--pbl-teacher)]">{current?.label ?? "课堂页面"}</p><span className="inline-flex items-center gap-1 text-xs text-[var(--pbl-text-subtle)]"><span className="size-1.5 rounded-full bg-emerald-500 " />正在编排</span></div>
        <div><h3 className="max-w-[520px] font-editorial text-[25px] font-semibold leading-tight text-[var(--pbl-text-strong)]">{current?.value ?? artifact.title}</h3><p className="mt-3 text-xs text-[var(--pbl-text-subtle)]">{current?.meta}</p></div>
        <div className="grid grid-cols-[1.4fr_.9fr_.6fr] gap-2"><span className="h-0.5 bg-[var(--pbl-teacher)]" /><span className="h-0.5 bg-orange-400" /><span className="h-0.5 bg-[var(--pbl-border)]" /></div>
      </motion.div>
      <div className="flex flex-col justify-center divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">
        {artifact.items.map((item, index) => (
          <motion.div className={cn("grid grid-cols-[22px_1fr] gap-2 py-3", index === artifact.items.length - 1 && "text-[var(--pbl-teacher)]")} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: index * .08 }} key={`${item.value}-${index}`}><span className={cn("grid size-5 place-items-center rounded-full text-xs font-semibold", index === artifact.items.length - 1 ? "bg-[var(--pbl-teacher)] text-white" : "bg-[var(--pbl-surface-soft)] text-[var(--pbl-text-subtle)]")}>{index + 1}</span><div><p className="line-clamp-2 text-xs font-semibold leading-[15px] text-[var(--pbl-text)]">{item.value}</p><p className="mt-1 text-xs text-[var(--pbl-text-subtle)]">{item.label}</p></div></motion.div>
        ))}
      </div>
    </div>
  );
}

function ProductionStatusPreview({ artifact, label }: { artifact: CourseDesignGenerationArtifact; label: string }) {
  return <dl aria-label={label} className="divide-y divide-[var(--pbl-border)]">
    {artifact.items.map((item, index) => <div className="grid gap-2 py-4 sm:grid-cols-[160px_minmax(0,1fr)]" key={`${item.label}-${index}`}>
      <dt className="text-sm text-[var(--pbl-text-muted)]">{item.label}</dt>
      <dd className="text-sm leading-6 text-[var(--pbl-text)]"><p>{item.value}</p>{item.meta ? <p className="mt-1 text-[var(--pbl-text-muted)]">{item.meta}</p> : null}</dd>
    </div>)}
  </dl>;
}

function BranchPreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  return (
    <div className="relative min-h-[250px] py-2 sm:pl-24">
      <div className="absolute left-0 top-1/2 hidden -translate-y-1/2 items-center sm:flex"><span className="grid size-14 place-items-center rounded-full border border-[var(--pbl-ai-border)] bg-[var(--pbl-ai-soft)] text-center text-xs font-semibold leading-3 text-[var(--pbl-ai)]">学习<br />诊断</span><span className="h-px w-10 bg-[var(--pbl-ai-border)]" /></div>
      <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
        {artifact.items.map((item, index) => (
          <motion.div className={cn("relative min-h-24 border-l-2 py-2 pl-4", index % 2 ? "border-violet-300" : "border-blue-300")} initial={{ opacity: 0, x: -8, y: index % 2 ? 8 : 0 }} animate={{ opacity: 1, x: 0, y: index % 2 ? 12 : 0 }} transition={{ delay: index * .08 }} key={`${item.label}-${index}`}>
            <span className="absolute -left-[5px] top-3 size-2 rounded-full bg-white ring-2 ring-[var(--pbl-ai)]" />
            <p className="text-xs font-semibold  text-[var(--pbl-ai)]">{item.label}</p>
            <p className="mt-2 text-sm font-semibold text-[var(--pbl-text)]">{item.value}</p>
            {item.meta ? <p className="mt-1.5 line-clamp-2 text-xs leading-[15px] text-[var(--pbl-text-subtle)]">{item.meta}</p> : null}
          </motion.div>
        ))}
      </div>
    </div>
  );
}

function AuditPreview({ artifact }: { artifact: CourseDesignGenerationArtifact }) {
  return <dl className="divide-y divide-[var(--pbl-border)]">{artifact.items.map((item, index) => <div className="grid gap-2 py-4 sm:grid-cols-[160px_minmax(0,1fr)]" key={`${item.label}-${index}`}><dt className="text-sm font-medium text-[var(--pbl-text)]">{item.label}</dt><dd className="text-sm leading-6 text-[var(--pbl-text-muted)]">{item.value}</dd></div>)}</dl>;
}

function resolveEvaluationRole(
  item: CourseDesignGenerationArtifact["items"][number],
  index: number,
): "ai" | "teacher" {
  if (item.evaluator) return item.evaluator;
  if (/AI/i.test(item.label)) return "ai";
  if (/教师/.test(item.label)) return "teacher";
  return index % 2 === 0 ? "ai" : "teacher";
}

function formatElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes > 0 ? `${minutes} 分 ${remainder.toString().padStart(2, "0")} 秒` : `${remainder} 秒`;
}

function formatPlanDuration(seconds: number): string {
  if (seconds <= 0) return "动态时长";
  return `约 ${Math.max(1, Math.round(seconds / 60))} 分钟`;
}

function accentText(accent: CourseDesignGenerationArtifact["accent"]): string {
  return { orange: "text-orange-700", blue: "text-blue-700", violet: "text-violet-700", green: "text-emerald-700" }[accent];
}
