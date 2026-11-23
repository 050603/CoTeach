"use client";

import { useEffect, useId, useState } from "react";
import type { TextbookRecommendation, TextbookRecommendations } from "@/app/teacher/textbooks/textbook-view-types";
import type { CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import { CourseTextbookCover } from "./course-textbook-cover";
import styles from "./course-textbook-selector.module.css";

export function CourseTextbookRecommendations({ query, value, disabled, paused, onOpen }: {
  query: string;
  value: CourseTextbookSelection[];
  disabled: boolean;
  paused: boolean;
  onOpen: (recommendation: TextbookRecommendation, trigger: HTMLButtonElement) => void;
}) {
  const [result, setResult] = useState<TextbookRecommendations>();
  const headingId = useId();
  const topic = query.trim().slice(0, 240);

  useEffect(() => {
    if (paused) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch("/api/textbooks/recommendations", {
        cache: "no-store", signal: controller.signal,
        ...(topic ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: topic }) } : {}),
      }).then(async (response) => {
        if (!response.ok) return;
        const payload = await response.json() as TextbookRecommendations;
        if (!controller.signal.aborted && Array.isArray(payload?.items)) setResult(payload);
      }).catch(() => { /* The course and full textbook library stay available. */ });
    }, topic ? 400 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [paused, topic]);

  if (!result?.items.length) return null;
  return <section className={styles.recommendations} aria-labelledby={headingId}>
    <h3 id={headingId}>{result.related ? "相关教材" : "最近入库教材"}</h3>
    <ul className={styles.recommendationGrid}>
      {result.items.map((recommendation, index) => {
        const { book, section } = recommendation;
        const adopted = value.some((selection) => selection.revisionId === book.currentRevision?.id);
        return <li key={book.id}>
          <CourseTextbookCover book={book} index={index} action="预览并引用" chapterTitle={section?.title}
            status={adopted ? "已引用" : undefined} disabled={disabled} onClick={(event) => onOpen(recommendation, event.currentTarget)} />
        </li>;
      })}
    </ul>
  </section>;
}
