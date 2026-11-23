"use client";

import { BookOpen, ChevronRight } from "lucide-react";
import type { MouseEventHandler } from "react";
import type { TextbookListItem } from "@/app/teacher/textbooks/textbook-view-types";
import styles from "./course-textbook-selector.module.css";

export function CourseTextbookCover({ book, index, action, chapterTitle, status, disabled, onClick }: {
  book: TextbookListItem;
  index: number;
  action: string;
  chapterTitle?: string;
  status?: string;
  disabled?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  const format = book.currentRevision?.format === "MARKDOWN" ? "Markdown" : book.currentRevision?.format;
  const detail = chapterTitle || book.author;
  return <button className={styles.bookCover} aria-label={`${book.title} · ${action}`} title={book.title}
    data-palette={index % 4} disabled={disabled || !book.currentRevision} type="button" onClick={onClick}>
    <span className={styles.coverTop}><BookOpen size={21} aria-hidden="true" />{status ?? format}</span>
    <span className={styles.coverTitle}>
      <strong>{book.title}</strong>
      {detail && <small title={detail}>{detail}</small>}
    </span>
    <span className={styles.coverAction}>{action}<ChevronRight size={15} aria-hidden="true" /></span>
  </button>;
}
