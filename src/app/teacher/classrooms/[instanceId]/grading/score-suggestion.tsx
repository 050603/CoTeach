"use client";

import { useEffect, useRef, useState } from "react";
import { gradingRequest } from "./grading-api";
import styles from "./grading.module.css";

type Suggestion = {
  artifactVersionId: string;
  score: number | null;
  rationale: string;
  evidence: Array<{ location: string; quote: string }>;
  coverage: "full" | "sampled" | "none";
};

export function ScoreSuggestion({ endpoint, versionId }: { endpoint: string; versionId: string }) {
  const [result, setResult] = useState<Suggestion | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function generate() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true); setError("");
    try {
      const data = await gradingRequest<Suggestion>(endpoint, {
        method: "POST", signal: controller.signal, body: JSON.stringify({ artifactVersionId: versionId }),
      });
      if (data.artifactVersionId !== versionId) throw new Error("建议与当前作品版本不符，请重试。");
      if (!controller.signal.aborted) setResult(data);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "建议生成失败，请重试。");
    } finally {
      if (!controller.signal.aborted) setPending(false);
      request.current = null;
    }
  }
  return <section className={styles.section} aria-label="AI 评分建议">
    <div className={styles.previewHeading}><h2>AI 评分建议</h2>{!result && <button className={styles.action} type="button" disabled={pending} onClick={() => void generate()}>
      {pending ? "正在分析作品…" : error ? "重试" : "获取建议"}
    </button>}</div>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {result && <div aria-live="polite">
      <strong>{result.score == null ? "现有证据不足以建议分数" : `建议 ${result.score} 分`}</strong>
      {result.coverage === "sampled" && <p className={styles.muted}>依据部分作品内容</p>}
      <p className={styles.message}>{result.rationale}</p>
      {result.evidence?.length > 0 && <details><summary>查看引用依据（{result.evidence.length}）</summary>
        <ul className={styles.list}>{result.evidence.map((item, index) => <li key={index}><strong>{item.location}</strong> · {item.quote}</li>)}</ul></details>}
    </div>}
  </section>;
}
