"use client";

import { Check, CloudCheck, Hourglass, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CourseQueueStatus } from "@/lib/course-generation/course-queue";
import { QueueBook } from "./queue-book";
import styles from "./generation-queue.module.css";

export type QueueDisplay = NonNullable<CourseQueueStatus> | { reason: "pending" };

export function GenerationQueue({ queue, compact, canLeave, stale, elapsed }: {
  queue: QueueDisplay;
  compact: boolean;
  canLeave: boolean;
  stale: boolean;
  elapsed?: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = panel.current;
    if (!element || !("IntersectionObserver" in window)) return;
    let inView = false;
    const sync = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const admission = queue.reason === "admission";
  const initial = admission || queue.reason === "pending";
  const retry = queue.reason === "retry";
  const partial = queue.reason === "resource";
  const retryTime = retry && queue.retryAt && new Date(queue.retryAt).toLocaleTimeString("zh-CN", { hour12: false });
  const title = admission ? <>当前排第 <strong key={queue.position}>{queue.position}</strong> 位</>
    : initial ? "等待生成课程"
    : partial ? `部分步骤正在等待${queue.resource}`
    : queue.resource ? `正在等待${queue.resource}名额` : retry ? "等待自动重试" : "等待继续生成";
  const detail = admission ? null
    : initial ? "任务已提交，正在获取排位。"
    : partial ? "资源可用时，这些步骤会自动继续。"
    : retryTime ? `原排号已保留，系统将在 ${retryTime} 后重试。`
    : "已保留原排号和生成进度，资源可用时会自动继续。";
  const waitingIcon = <Hourglass aria-hidden="true" className={styles.hourglass} />;
  return (
    <section ref={panel} className={styles.queue} data-compact={compact || undefined}
      data-stale={stale || undefined} data-running={visible && !stale || undefined} aria-label="课程排队">
      {!compact && <>
        <ol className={styles.steps} aria-label="生成流程">
          <li><span><Check aria-hidden="true" /></span>{initial ? "已提交" : "已开始"}</li>
          <li aria-current="step"><span>{waitingIcon}</span>{initial ? "排队等候" : retry ? "等待重试" : "等待资源"}</li>
          <li><span><Sparkles aria-hidden="true" /></span>{initial ? "开始生成" : "继续生成"}</li>
        </ol>
        <QueueBook />
      </>}
      {compact && waitingIcon}
      <div className={styles.summary}>
        <div role="status" aria-atomic="true">
          <h2>{stale && "上次同步时，"}{title}</h2>
          {detail && <p>{detail}</p>}
        </div>
        {admission && (
          <dl className={styles.metrics}>
            <div><dt>前方等候</dt><dd>{queue.ahead} 门</dd></div>
            <div><dt>正在生成</dt><dd>{queue.running} 门</dd></div>
            {elapsed && <div><dt>已排队</dt><dd>{elapsed}</dd></div>}
          </dl>
        )}
      </div>
      {!compact && canLeave && !stale && (
        <p className={styles.hint}>
          <CloudCheck aria-hidden="true" />
          <span>{initial ? "离开后保留排位，轮到时自动生成。" : "离开页面后，任务会在后台自动继续。"}<span>可在课程库查看进度。</span></span>
        </p>
      )}
    </section>
  );
}
