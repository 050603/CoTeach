"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import styles from "./upload-progress.module.css";

/** 100 means that the browser sent the last byte. Only the caller's receipt
 * can end this indicator and announce a successful upload. */
export function UploadProgress({ name, percent, onCancel }: {
  name: string;
  percent?: number;
  onCancel?: () => void;
}) {
  const [seconds, setSeconds] = useState(0);
  const [delayedAt, setDelayedAt] = useState<number | undefined | null>(null);
  const confirming = percent === 100;
  const measured = percent !== undefined && !confirming;
  useEffect(() => {
    const start = Date.now();
    const clock = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(clock);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayedAt(percent), 15_000);
    return () => window.clearTimeout(timer);
  }, [percent]);

  const hint = confirming
    ? delayedAt === percent ? "服务器尚未确认，请勿刷新或重复上传。" : "文件已发送，请保持页面打开。"
    : measured && delayedAt === percent ? "进度暂未更新，请检查网络，先不要刷新。"
      : "请保持页面打开，等待上传完成。";
  return <div className={styles.upload}>
    <div className={styles.row}>
      <div role="status" className={styles.phase}>
        <LoaderCircle aria-hidden="true" size={17} className="motion-safe:animate-spin" />
        {confirming ? "等待服务器确认" : "上传中"}
        {measured && <span aria-hidden="true"> {percent}%</span>}
      </div>
      <span className={styles.time}>已用时 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>
    <div className={styles.track} role="progressbar" aria-label={confirming ? "等待服务器确认" : "文件上传进度"}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={measured ? percent : undefined}>
      <span style={measured ? { transform: `scaleX(${percent / 100})` } : undefined} />
    </div>
    <div className={styles.row}>
      <div className="min-w-0">
        <p className={styles.name} title={name}>{name}</p>
        <p aria-live="polite">{hint}</p>
      </div>
      {onCancel && <button type="button" onClick={onCancel}>取消上传</button>}
    </div>
  </div>;
}
