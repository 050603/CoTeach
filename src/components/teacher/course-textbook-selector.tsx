"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, LoaderCircle, Search } from "lucide-react";
import Link from "next/link";
import type { TextbookListItem, TextbookRecommendation } from "@/app/teacher/textbooks/textbook-view-types";
import { chapterPath } from "@/lib/textbook/browse-model";
import type { CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import { CourseTextbookCover } from "./course-textbook-cover";
import styles from "./course-textbook-selector.module.css";

type SectionOption = { id: string; title: string; level?: number; parentId?: string | null };
type SectionList = { items?: SectionOption[]; error?: string };
type SectionExcerpt = { id: string; sectionId: string; sectionTitle: string; text: string; truncated: boolean };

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

function listFromPayload(payload: unknown): TextbookListItem[] {
  if (!payload || typeof payload !== "object") return [];
  const value = payload as { textbooks?: unknown };
  return Array.isArray(value.textbooks) ? value.textbooks.filter((item): item is TextbookListItem => Boolean(
    item && typeof item === "object" && typeof (item as TextbookListItem).id === "string",
  )) : [];
}

export function CourseTextbookSelector({
  value,
  onChange,
  disabled,
  returnTo,
  initialRecommendation,
}: {
  value: CourseTextbookSelection[];
  onChange: (value: CourseTextbookSelection[]) => void;
  disabled?: boolean;
  returnTo?: string;
  initialRecommendation?: TextbookRecommendation;
}) {
  const [books, setBooks] = useState<TextbookListItem[]>([]);
  const [sections, setSections] = useState<Record<string, SectionList | undefined>>({});
  const [loading, setLoading] = useState(true);
  const [activeBook, setActiveBook] = useState<TextbookListItem | null>(initialRecommendation?.book ?? null);
  const [search, setSearch] = useState("");
  const [previewSectionId, setPreviewSectionId] = useState<string | null>(initialRecommendation?.section?.id ?? null);
  const [error, setError] = useState("");
  const [overflowRevision, setOverflowRevision] = useState<string | null>(null);
  const headingId = useId();
  const previewId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const chapterHeading = useRef<HTMLHeadingElement>(null);
  const previewPanel = useRef<HTMLElement>(null);
  const focusView = useRef(Boolean(initialRecommendation));
  const activeBookId = activeBook?.id;
  const activeRevision = activeBook?.currentRevision;
  const activeRevisionId = activeRevision?.id;
  const directory = activeRevisionId ? sections[activeRevisionId] : undefined;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/textbooks?status=USABLE&view=cards", { cache: "no-store", signal: controller.signal })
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

  useEffect(() => {
    if (!focusView.current) return;
    focusView.current = false;
    (activeBook ? chapterHeading.current : searchInput.current)?.focus();
  }, [activeBook]);

  useEffect(() => {
    if (!activeBookId || !activeRevisionId || directory) return;
    const controller = new AbortController();
    fetch(`/api/textbooks/${encodeURIComponent(activeBookId)}?view=sections&revisionId=${encodeURIComponent(activeRevisionId)}`,
      { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok || !Array.isArray(payload?.sections)) throw new Error("无法读取教材章节");
        if (!controller.signal.aborted) setSections((current) => ({ ...current, [activeRevisionId]: { items: payload.sections } }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setSections((current) => ({ ...current, [activeRevisionId]: { error: "无法读取教材章节" } }));
      });
    return () => controller.abort();
  }, [activeBookId, activeRevisionId, directory]);

  const byRevision = useMemo(() => new Map(value.map((item) => [item.revisionId, item])), [value]);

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

  function openBook(book: TextbookListItem) {
    focusView.current = true;
    setPreviewSectionId(null);
    setActiveBook(book);
  }

  function bookActions(book: TextbookListItem) {
    const revision = book.currentRevision;
    if (!revision) return null;
    const selected = byRevision.get(revision.id);
    const wholeBook = selected?.sectionIds.length === 0;
    return <>
      <button aria-label={`整本引用《${book.title}》`} className={styles.wholeBookAction}
        disabled={disabled || wholeBook || (!selected && value.length >= MAX_BOOKS)} onClick={() => setBookScope(revision.id, [])} type="button">
        {wholeBook && <Check size={14} aria-hidden="true" />}{wholeBook ? "已引用整本" : "整本引用"}
      </button>
      {selected && <label className={styles.primaryChoice}>
        <input aria-label={`设为主参考：${book.title}`} checked={selected.primary} disabled={disabled} name={`${headingId}-primary`} onChange={() => setPrimary(revision.id)} type="radio" />
        <span>{selected.primary ? "主参考" : "补充参考"}</span>
      </label>}
    </>;
  }

  if (!activeBook && loading) return <div className={styles.loading}><LoaderCircle className="animate-spin" size={16} />正在读取教材库…</div>;
  if (!activeBook && error) return <p className={styles.error} role="alert">{error}</p>;

  const items = directory?.items;
  const activeSelection = activeRevision ? byRevision.get(activeRevision.id) : undefined;
  const scope = items && sectionScope(items, activeSelection);
  const previewSection = items?.find((section) => section.id === previewSectionId) ?? items?.[0];
  const keyword = search.normalize("NFKC").trim().toLocaleLowerCase();
  const displayedBooks = books.filter((book) => `${book.title} ${book.author ?? ""}`.normalize("NFKC").toLocaleLowerCase().includes(keyword));
  const libraryHref = returnTo ? `/teacher/textbooks?returnTo=${encodeURIComponent(returnTo)}` : "/teacher/textbooks";

  return <section className={styles.selector} aria-label="教材引用范围">
    {activeBook && activeRevision ? <>
      <header className={styles.chapterHeader}>
        <button type="button" className={styles.sectionAction} onClick={() => { focusView.current = true; setActiveBook(null); }}><ArrowLeft size={16} aria-hidden="true" />教材库</button>
        <h3 ref={chapterHeading} tabIndex={-1}>{activeBook.title}</h3>
        <div className={styles.bookActions}>
          {bookActions(activeBook)}
          {activeSelection && <button aria-label={`清空《${activeBook.title}》的选择`} className={styles.sectionAction} disabled={disabled} onClick={() => removeBook(activeRevision.id)} type="button">清空本书</button>}
        </div>
      </header>
      {overflowRevision === activeRevision.id && <p className={styles.sectionStatus} role="status">所选范围过于分散。请减少单独选中的章节，或整本引用。</p>}
      {directory?.error ? <div className={styles.sectionStatus}><span className={styles.error} role="alert">{directory.error}</span><button className={styles.sectionAction} onClick={() => setSections((current) => ({ ...current, [activeRevision.id]: undefined }))} type="button">重试</button></div>
        : !items || !scope ? <p className={styles.sectionStatus} role="status">正在读取章节…</p>
        : previewSection ? <div className={styles.chapterLayout}>
          <section className={styles.chapterDirectory} aria-label="章节目录">
            <div className={styles.directoryHeader}><h4>章节目录</h4><p>点标题预览。勾选章节时包含下属章节。</p></div>
            <ul className={styles.sectionList}>
              {items.map((section) => {
                const mixed = scope.mixed.has(section.id);
                const current = previewSection.id === section.id;
                return <li className={styles.sectionRow} data-current={current || undefined} key={section.id} style={{ paddingInlineStart: `${8 + Math.min(3, section.level ?? 0) * 10}px` }}>
                  <label className={styles.sectionCheck}>
                    <input aria-label={section.title} checked={scope.checked.has(section.id)} disabled={disabled || (!activeSelection && value.length >= MAX_BOOKS)}
                      onChange={() => toggleSection(activeRevision.id, section.id, scope, items)}
                      ref={(input) => { if (input) input.indeterminate = mixed; }} type="checkbox" />
                  </label>
                  <button className={styles.previewChoice} aria-controls={previewId} aria-current={current || undefined} onClick={() => {
                    setPreviewSectionId(section.id);
                    if (window.matchMedia("(max-width: 639px)").matches) previewPanel.current?.scrollIntoView({ block: "nearest" });
                  }} type="button">
                    <span>{section.title}</span><ChevronRight size={15} aria-hidden="true" />
                  </button>
                </li>;
              })}
            </ul>
          </section>
          <section ref={previewPanel} id={previewId} className={styles.previewPanel} aria-label="章节预览">
            <TextbookChapterPreview key={previewSection.id} bookId={activeBook.id} revisionId={activeRevision.id} section={previewSection}
              ancestors={chapterPath(items, previewSection.id).slice(0, -1).map(({ title }) => title)} />
            <div className={styles.previewActions}>
              <button type="button" className={styles.wholeBookAction} disabled={disabled || (!activeSelection && value.length >= MAX_BOOKS)}
                onClick={() => toggleSection(activeRevision.id, previewSection.id, scope, items)}>
                {scope.checked.has(previewSection.id) ? "移除此章节" : "引用此章节"}
              </button>
              <Link className={styles.sectionAction} href={`/teacher/textbooks/${encodeURIComponent(activeBook.id)}?view=read&section=${encodeURIComponent(previewSection.id)}`} target="_blank" rel="noreferrer">
                阅读原文<ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </section>
        </div> : <p className={styles.sectionStatus}>暂无可选章节</p>}
    </> : <>
      <header className={styles.header}>
        <h3>教材库</h3>
        <label className={styles.search} data-pbl-focus-surface><Search size={16} aria-hidden="true" /><input ref={searchInput} type="search" aria-label="搜索教材" placeholder="搜索书名或作者" maxLength={200} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <Link className={styles.manageLink} href={libraryHref}>管理教材库<ArrowUpRight size={14} aria-hidden="true" /></Link>
      </header>
      {books.length === 0 ? <div className={styles.empty}><p>暂无已就绪教材</p><span>到教材库导入文件，完成解析后即可在这里引用。</span></div>
        : displayedBooks.length === 0 ? <p className={styles.sectionStatus}>没有匹配的教材。</p>
        : <ul className={styles.bookGrid} aria-label="可引用教材">{displayedBooks.map((book, index) => {
        const revision = book.currentRevision;
        const selected = revision ? byRevision.get(revision.id) : undefined;
        return <li className={styles.bookCard} data-selected={Boolean(selected) || undefined} key={book.id}>
          <CourseTextbookCover book={book} index={index} action="预览章节"
            status={selected?.sectionIds.length ? "已选章节" : undefined} onClick={() => openBook(book)} />
          <div className={styles.bookActions}>{bookActions(book)}</div>
        </li>;
      })}</ul>}
    </>}
    {value.length > 0 && <footer className={styles.selectionSummary}>
      <strong>已选 {value.length} / {MAX_BOOKS} 本</strong>
      <button className={styles.sectionAction} disabled={disabled} onClick={() => { setOverflowRevision(null); onChange([]); }} type="button">清空全部选择</button>
    </footer>}
  </section>;
}

function TextbookChapterPreview({ bookId, revisionId, section, ancestors }: {
  bookId: string;
  revisionId: string;
  section: SectionOption;
  ancestors: string[];
}) {
  const [result, setResult] = useState<{ excerpts: SectionExcerpt[] } | { error: true }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ view: "section-preview", revisionId, sectionId: section.id });
    fetch(`/api/textbooks/${encodeURIComponent(bookId)}?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => null);
        if (!response.ok || !Array.isArray(payload?.excerpts)) throw new Error("无法读取章节预览");
        if (!controller.signal.aborted) setResult({ excerpts: payload.excerpts });
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ error: true }); });
    return () => controller.abort();
  }, [attempt, bookId, revisionId, section.id]);

  return <>
    <header className={styles.previewHeading}>
      <span>原文预览</span>
      {ancestors.length > 0 && <small>{ancestors.join(" / ")}</small>}
      <h4>{section.title}</h4>
    </header>
    <div className={styles.previewText} aria-live="polite">
      {!result ? <p role="status">正在读取章节原文…</p>
        : "error" in result ? <p>暂时无法读取预览。<button className={styles.sectionAction} type="button" onClick={() => { setResult(undefined); setAttempt((value) => value + 1); }}>重试</button></p>
        : result.excerpts.length ? result.excerpts.map((excerpt) => <div key={excerpt.id}>
          {excerpt.sectionId !== section.id && <small>{excerpt.sectionTitle}</small>}
          <p>{excerpt.text.trim()}{excerpt.truncated ? "…" : ""}</p>
        </div>) : <p>本节暂无可预览的正文。</p>}
    </div>
  </>;
}
