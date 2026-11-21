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

const MAX_BOOKS = 5;
const MAX_SECTION_IDS = 200;

function sectionBranch(roots: readonly string[], children: Map<string, string[]>) {
  const ids = new Set<string>();
  const pending = [...roots];
  while (pending.length) {
    const id = pending.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    for (const childId of children.get(id) ?? []) pending.push(childId);
  }
  return ids;
}

function sectionScope(items: SectionOption[], selection: CourseTextbookSelection | undefined) {
  const children = new Map<string, string[]>();
  const parents = new Map(items.map((item) => [item.id, item.parentId]));
  for (const { id, parentId } of items) {
    if (!parentId) continue;
    const childIds = children.get(parentId);
    if (childIds) childIds.push(id);
    else children.set(parentId, [id]);
  }
  const checked = sectionBranch(selection?.sectionIds ?? [], children);
  if (selection?.sectionIds.length === 0) for (const item of items) checked.add(item.id);

  const mixed = new Set<string>();
  for (const id of checked) {
    let parent = parents.get(id);
    while (parent && !checked.has(parent) && !mixed.has(parent)) {
      mixed.add(parent);
      parent = parents.get(parent);
    }
  }
  return { children, parents, checked, mixed };
}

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
  const [overflowRevision, setOverflowRevision] = useState<string | null>(null);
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
    setOverflowRevision(null);
    const next = value.filter((item) => item.revisionId !== revisionId);
    if (byRevision.get(revisionId)?.primary && next.length) next[0] = { ...next[0], primary: true };
    onChange(next);
  }

  function setPrimary(revisionId: string) {
    onChange(value.map((item) => ({ ...item, primary: item.revisionId === revisionId })));
  }

  function setBookScope(revisionId: string, sectionIds: string[]) {
    setOverflowRevision(null);
    if (byRevision.has(revisionId)) {
      onChange(value.map((item) => item.revisionId === revisionId ? { ...item, sectionIds } : item));
    } else {
      onChange([...value, { revisionId, primary: value.length === 0, sectionIds }]);
    }
  }

  function toggleSection(revisionId: string, sectionId: string, scope: ReturnType<typeof sectionScope>, items: SectionOption[]) {
    const next = new Set(scope.checked);
    const branch = sectionBranch([sectionId], scope.children);
    if (next.has(sectionId)) {
      for (const id of branch) next.delete(id);
      // Keeping a selected ancestor would put this branch back into the server's search scope.
      let parent = scope.parents.get(sectionId);
      while (parent && next.delete(parent)) parent = scope.parents.get(parent);
    } else {
      for (const id of branch) next.add(id);
    }
    const selectedSections = items.filter(({ id }) => next.has(id));
    // A branch can be represented by its root when the expanded IDs exceed the request limit.
    const sectionIds = (selectedSections.length <= MAX_SECTION_IDS ? selectedSections
      : selectedSections.filter(({ parentId }) => !parentId || !next.has(parentId))).map(({ id }) => id);
    if (sectionIds.length > MAX_SECTION_IDS) {
      setOverflowRevision(revisionId);
    } else if (sectionIds.length) {
      setBookScope(revisionId, sectionIds);
    } else {
      removeBook(revisionId);
    }
  }

  if (loading) return <div className={styles.loading}><LoaderCircle className="animate-spin" size={16} />正在读取教材库…</div>;
  if (error) return <p className={styles.error} role="alert">{error}</p>;

  return <section className={styles.selector} aria-labelledby={headingId}>
    <header className={styles.header}>
      <span className={styles.headerIcon} aria-hidden="true"><BookMarked size={19} /></span>
      <div className={styles.headerCopy}>
        <h3 id={headingId}>教材引用范围</h3>
      </div>
      <Link className={styles.manageLink} href={returnTo ? `/teacher/textbooks?returnTo=${encodeURIComponent(returnTo)}` : "/teacher/textbooks"}>管理教材库</Link>
    </header>
    {books.length === 0 ? <div className={styles.empty}><p>暂无已就绪教材</p><span>先到教材库导入 DOCX、PDF 或 Markdown，完成解析后即可在这里选用。</span></div> : <ul className={styles.bookList}>
      {books.map((book) => {
        const revision = book.currentRevision;
        const selected = revision ? byRevision.get(revision.id) : undefined;
        const open = Boolean(revision && expanded === revision.id);
        const bookSections = revision ? sections[revision.id] : undefined;
        const items = bookSections?.items;
        const scope = items && (open || selected?.sectionIds.length) ? sectionScope(items, selected) : undefined;
        const wholeBook = selected?.sectionIds.length === 0;
        const canSelectBook = !disabled && (Boolean(selected) || value.length < MAX_BOOKS);
        const scopeLabel = selected && (wholeBook ? "已引用整本" : scope ? `已选 ${scope.checked.size} 节` : "已选章节");
        return <li className={styles.bookItem} data-selected={Boolean(selected) || undefined} key={book.id}>
          <div className={styles.bookRow}>
            <button aria-expanded={open} className={styles.bookIdentity} disabled={!revision} onClick={() => {
              if (!revision) return;
              setExpanded(open ? null : revision.id);
              if (!open) void loadSections(book.id, revision.id);
            }} type="button">
              <span><strong>{book.title}</strong>{revision && <small>{[scopeLabel, `版本 ${revision.version}`, book.author].filter(Boolean).join(" · ")}</small>}</span>
              {revision ? <ChevronDown aria-hidden="true" className={styles.chevron} data-open={open || undefined} size={16} /> : null}
            </button>
            {revision && <button aria-label={`整本引用《${book.title}》`} className={styles.wholeBookAction} disabled={!canSelectBook || wholeBook} onClick={() => setBookScope(revision.id, [])} type="button">整本引用</button>}
            {selected ? <label className={styles.primaryChoice}><input aria-label={`设为主参考：${book.title}`} checked={selected.primary} disabled={disabled} name={`${headingId}-primary`} onChange={() => setPrimary(selected.revisionId)} type="radio"/><span>{selected.primary ? "主参考" : "补充参考"}</span></label> : null}
          </div>
          {open && revision ? <div className={styles.sectionPanel}>
            <div className={styles.sectionToolbar}>
              <p className={styles.sectionHint}>{wholeBook ? "在整本教材中按课题检索。" : "选择上级章节会同时选中其所有子章节。"}</p>
              {selected && <button aria-label={`清空《${book.title}》的选择`} className={styles.sectionAction} disabled={disabled} onClick={() => removeBook(revision.id)} type="button">清空本书选择</button>}
            </div>
            {overflowRevision === revision.id && <p className={styles.sectionHint} role="status">所选范围过于分散。请减少单独选中的章节，或整本引用。</p>}
            {bookSections?.error ? <div className={styles.sectionStatus}><span className={styles.error} role="alert">{bookSections.error}</span><button className={styles.sectionAction} onClick={() => void loadSections(book.id, revision.id)} type="button">重试</button></div>
              : !items || !scope ? <p className={styles.sectionStatus} role="status">正在读取章节…</p>
              : items.length ? <div className={styles.sectionList}>
                {items.map((section) => {
                  const mixed = scope.mixed.has(section.id);
                  return <label className={styles.sectionChoice} key={section.id} style={{ paddingLeft: `${Math.min(3, section.level ?? 0) * 12 + 8}px` }}>
                    <input
                      checked={scope.checked.has(section.id)} disabled={!canSelectBook}
                      onChange={(event) => {
                        event.currentTarget.indeterminate = mixed;
                        toggleSection(revision.id, section.id, scope, items);
                      }}
                      ref={(input) => { if (input) input.indeterminate = mixed; }} type="checkbox"
                    />
                    <span>{section.title}</span>
                  </label>;
                })}</div> : <p className={styles.sectionStatus}>暂无可选章节</p>}
          </div> : null}
        </li>;
      })}
    </ul>}
    {value.length > 0 && <footer className={styles.selectionSummary}>
      <strong>已选 {value.length} / {MAX_BOOKS} 本</strong>
      <button className={styles.sectionAction} disabled={disabled} onClick={() => { setOverflowRevision(null); onChange([]); }} type="button">清空全部选择</button>
    </footer>}
  </section>;
}
