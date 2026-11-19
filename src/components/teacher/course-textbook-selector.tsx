"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { BookMarked, ChevronDown, LoaderCircle } from "lucide-react";
import Link from "next/link";
import type { CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import styles from "./course-textbook-selector.module.css";

type TextbookOption = {
  id: string;
  title: string;
  author?: string | null;
  currentRevision?: { id: string; version: number; status: string } | null;
};

type SectionOption = { id: string; title: string; level?: number; parentId?: string | null };
type SectionList = { items?: SectionOption[]; error?: string };

function listFromPayload(payload: unknown): TextbookOption[] {
  if (!payload || typeof payload !== "object") return [];
  const value = payload as { textbooks?: unknown };
  return Array.isArray(value.textbooks) ? value.textbooks.filter((item): item is TextbookOption => Boolean(
    item && typeof item === "object" && typeof (item as TextbookOption).id === "string",
  )) : [];
}

export function CourseTextbookSelector({
  value,
  onChange,
  disabled,
  returnTo,
}: {
  value: CourseTextbookSelection[];
  onChange: (value: CourseTextbookSelection[]) => void;
  disabled?: boolean;
  returnTo?: string;
}) {
  const [books, setBooks] = useState<TextbookOption[]>([]);
  const [sections, setSections] = useState<Record<string, SectionList>>({});
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState("");
  const headingId = useId();

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/textbooks?status=USABLE", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error("无法加载教材库");
        setBooks(listFromPayload(payload));
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "无法加载教材库");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  const byRevision = useMemo(() => new Map(value.map((item) => [item.revisionId, item])), [value]);

  async function loadSections(bookId: string, revisionId: string) {
    const cached = sections[revisionId];
    if (cached && !cached.error) return;
    setSections((current) => ({ ...current, [revisionId]: {} }));
    try {
      const response = await fetch(`/api/textbooks/${encodeURIComponent(bookId)}?view=sections&revisionId=${encodeURIComponent(revisionId)}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !Array.isArray(payload?.sections)) throw new Error("无法读取教材章节");
      setSections((current) => ({ ...current, [revisionId]: { items: payload.sections } }));
    } catch {
      setSections((current) => ({ ...current, [revisionId]: { error: "无法读取教材章节" } }));
    }
  }

  function removeBook(revisionId: string) {
    const next = value.filter((item) => item.revisionId !== revisionId);
    if (byRevision.get(revisionId)?.primary && next.length) next[0] = { ...next[0], primary: true };
    onChange(next);
  }

  function setPrimary(revisionId: string) {
    onChange(value.map((item) => ({ ...item, primary: item.revisionId === revisionId })));
  }

  function selectBook(revisionId: string, sectionIds: string[]) {
    onChange([...value, { revisionId, primary: value.length === 0, sectionIds }]);
  }

  function toggleSection(revisionId: string, sectionId: string) {
    const selected = byRevision.get(revisionId);
    if (!selected) {
      selectBook(revisionId, [sectionId]);
      return;
    }
    const sectionIds = selected.sectionIds.includes(sectionId)
      ? selected.sectionIds.filter((id) => id !== sectionId)
      : [...selected.sectionIds, sectionId];
    if (sectionIds.length) onChange(value.map((item) => item.revisionId === revisionId ? { ...item, sectionIds } : item));
    else removeBook(revisionId);
  }

  if (loading) return <div className={styles.loading}><LoaderCircle className="animate-spin" size={16} />正在读取教材库…</div>;
  if (error) return <p className={styles.error} role="alert">{error}</p>;

  return <section className={styles.selector} aria-labelledby={headingId}>
    <header className={styles.header}>
      <span className={styles.headerIcon} aria-hidden="true"><BookMarked size={19} /></span>
      <div className={styles.headerCopy}>
        <h3 id={headingId}>选用教材章节</h3>
      </div>
      <Link className={styles.manageLink} href={returnTo ? `/teacher/textbooks?returnTo=${encodeURIComponent(returnTo)}` : "/teacher/textbooks"}>管理教材库</Link>
    </header>
    {books.length === 0 ? <div className={styles.empty}><p>暂无已就绪教材</p><span>先到教材库导入 DOCX、PDF 或 Markdown，完成解析后即可在这里选用。</span></div> : <ul className={styles.bookList}>
      {books.map((book) => {
        const revision = book.currentRevision;
        const selected = revision ? byRevision.get(revision.id) : undefined;
        const open = Boolean(revision && expanded === revision.id);
        const bookSections = revision ? sections[revision.id] : undefined;
        return <li className={styles.bookItem} data-selected={Boolean(selected) || undefined} key={book.id}>
          <div className={styles.bookRow}>
            <button aria-expanded={open} className={styles.bookIdentity} disabled={!revision} onClick={() => {
              if (!revision) return;
              setExpanded(open ? null : revision.id);
              if (!open) void loadSections(book.id, revision.id);
            }} type="button">
              <span><strong>{book.title}</strong>{revision && <small>{[book.author, `版本 ${revision.version}`, selected && (selected.sectionIds.length ? `已选 ${selected.sectionIds.length} 节` : "按主题检索")].filter(Boolean).join(" · ")}</small>}</span>
              {revision ? <ChevronDown aria-hidden="true" className={styles.chevron} data-open={open || undefined} size={16} /> : null}
            </button>
            {selected ? <label className={styles.primaryChoice}><input aria-label={`设为主参考：${book.title}`} checked={selected.primary} disabled={disabled} name={`${headingId}-primary`} onChange={() => setPrimary(selected.revisionId)} type="radio"/><span>{selected.primary ? "主参考" : "补充参考"}</span></label> : null}
          </div>
          {open && revision ? <div className={styles.sectionPanel}>
            {bookSections?.error ? <div className={styles.sectionStatus}><span className={styles.error} role="alert">{bookSections.error}</span><button className={styles.sectionAction} onClick={() => void loadSections(book.id, revision.id)} type="button">重试</button></div>
              : !bookSections?.items ? <p className={styles.sectionStatus} role="status">正在读取章节…</p>
              : bookSections.items.length ? <div className={styles.sectionList}>
                {bookSections.items.some((section) => section.parentId) && <p className={styles.sectionHint}>选择上级章节时会一并检索下级小节。</p>}
                {bookSections.items.map((section) => {
                  const checked = selected?.sectionIds.includes(section.id) ?? false;
                  return <label className={styles.sectionChoice} key={section.id} style={{ paddingLeft: `${Math.min(3, section.level ?? 0) * 12 + 8}px` }}>
                    <input checked={checked} disabled={disabled || (!selected && value.length >= 5) || (!checked && (selected?.sectionIds.length ?? 0) >= 200)} onChange={() => toggleSection(revision.id, section.id)} type="checkbox"/>
                    <span>{section.title}</span>
                  </label>;
                })}</div> : <p className={styles.sectionStatus}>暂无可选章节</p>}
            {selected ? <button className={styles.sectionAction} disabled={disabled} onClick={() => removeBook(revision.id)} type="button">取消选用此教材</button>
              : <button className={styles.sectionAction} disabled={disabled || value.length >= 5} onClick={() => selectBook(revision.id, [])} type="button">在本书中按主题检索</button>}
          </div> : null}
        </li>;
      })}
    </ul>}
    {value.length ? <footer className={styles.selectionSummary}><strong>已选 {value.length} / 5 本</strong></footer> : null}
  </section>;
}
