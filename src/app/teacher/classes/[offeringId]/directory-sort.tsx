"use client";

import { GripVertical, Layers, FileText, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { DirectoryMove } from "@/lib/platform/directory-order";
import styles from "./directory-sort.module.css";

type Item = { id: string; title: string; version?: number; isOpen: boolean };
type Chapter = Item & { activities: Item[] };
type Source = { chapter: Chapter; activity?: Item };
type Slot = { chapter: Chapter; beforeId: string | null };

function originalSlot(chapters: Chapter[], { chapter, activity }: Source): Slot {
  const rows = activity ? chapter.activities : chapters;
  const index = rows.findIndex(row => row.id === (activity ?? chapter).id);
  return { chapter, beforeId: rows[index + 1]?.id ?? null };
}

function moveFor(chapters: Chapter[], source: Source, slot: Slot): DirectoryMove | null {
  const { chapter, activity } = source;
  const item = activity ?? chapter;
  const original = originalSlot(chapters, source);
  if (slot.beforeId === item.id || (original.beforeId === slot.beforeId && original.chapter.id === slot.chapter.id)) return null;
  const common = { id: item.id, version: item.version ?? 1, beforeId: slot.beforeId };
  return activity
    ? { ...common, kind: "activity", sourceBeforeId: original.beforeId, fromChapterId: chapter.id, toChapterId: slot.chapter.id }
    : { ...common, kind: "chapter" };
}

function insert<T extends Item>(rows: T[], item: T, beforeId: string | null) {
  const result = rows.filter(row => row.id !== item.id);
  result.splice(beforeId === null ? result.length : result.findIndex(row => row.id === beforeId), 0, item);
  return result;
}

export function reordered<C extends Chapter>(chapters: C[], move: DirectoryMove): C[] {
  if (move.kind === "chapter") {
    const chapter = chapters.find(row => row.id === move.id)!;
    return insert(chapters, chapter, move.beforeId);
  }
  const item = chapters.find(row => row.id === move.fromChapterId)!.activities.find(row => row.id === move.id)!;
  return chapters.map(chapter => {
    if (chapter.id === move.toChapterId) return { ...chapter, activities: insert(chapter.activities, item, move.beforeId) };
    if (chapter.id === move.fromChapterId) return { ...chapter, activities: chapter.activities.filter(row => row.id !== item.id) };
    return chapter;
  });
}

function dropAt(list: HTMLElement, chapters: Chapter[], source: Source, x: number, y: number) {
  const bounds = list.getBoundingClientRect();
  if (x < bounds.left - 12 || x > bounds.right + 12 || y < bounds.top - 16 || y > bounds.bottom + 16) return null;
  const articles = Array.from(list.querySelectorAll<HTMLElement>("[data-chapter]"));
  if (!source.activity) {
    // Grabbing the next chapter by its heading should work even if its content spans several screens.
    const sourceIndex = chapters.indexOf(source.chapter);
    const index = articles.findIndex((article, i) => {
      const rect = article.getBoundingClientRect();
      return y < rect.top + (i > sourceIndex ? Math.min(32, rect.height / 2) : rect.height / 2);
    });
    const top = index < 0 ? articles.at(-1)!.getBoundingClientRect().bottom + 16
      : articles[index].getBoundingClientRect().top - (index ? 22 : 6);
    return { chapter: source.chapter, beforeId: chapters[index]?.id ?? null, top, left: bounds.left, width: bounds.width };
  }

  const index = articles.findIndex((article, i) => i === articles.length - 1 || y < article.getBoundingClientRect().bottom + 22);
  const chapter = chapters[index];
  const article = articles[index];
  const rows = Array.from(article.querySelectorAll<HTMLElement>("[data-activity]"));
  const before = rows.find(row => {
    const rect = row.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  // A closed chapter accepts an append. An expanded, empty chapter has no rows either.
  const content = article.querySelector('[role="list"]')?.getBoundingClientRect();
  const top = before ? before.getBoundingClientRect().top - 3
    : (rows.at(-1)?.getBoundingClientRect().bottom ?? content?.top ?? article.getBoundingClientRect().bottom) + 3;
  return { chapter, beforeId: before?.dataset.activity ?? null, top, left: content?.left ?? bounds.left, width: content?.width ?? bounds.width };
}

function visibilityHint({ activity, chapter }: Source, target: Chapter) {
  if (!activity?.isOpen || target.id === chapter.id || chapter.isOpen === target.isOpen) return "";
  return target.isOpen ? "目标章节已解锁，移入后学生可见" : "目标章节已锁定，移入后学生不可见";
}

function MoveDialog({ chapters, source, close, save }: {
  chapters: Chapter[]; source: Source; close: () => void; save: (move: DirectoryMove) => void;
}) {
  const [slot, setSlot] = useState(() => originalSlot(chapters, source));
  const item = source.activity ?? source.chapter;
  const rows = (source.activity ? slot.chapter.activities : chapters).filter(row => row.id !== item.id);
  const move = moveFor(chapters, source, slot);
  const hint = visibilityHint(source, slot.chapter);
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className={`pbl-platform-theme pbl-platform-dialog ${styles.dialog}`}>
        <DialogHeader>
          <DialogTitle>{source.activity ? "移动学习内容" : "移动章节"}</DialogTitle>
          <DialogDescription>{item.title}{!source.activity && `（含 ${source.chapter.activities.length} 项学习内容）`}</DialogDescription>
        </DialogHeader>
        {source.activity && <label>目标章节
          <select value={slot.chapter.id} onChange={event => setSlot({ chapter: chapters.find(row => row.id === event.target.value)!, beforeId: null })}>
            {chapters.map((chapter, i) => <option key={chapter.id} value={chapter.id}>{i + 1}. {chapter.title}</option>)}
          </select>
        </label>}
        <label>放置位置
          <select value={slot.beforeId ?? ""} onChange={event => setSlot({ ...slot, beforeId: event.target.value || null })}>
            {rows.map((row, i) => <option key={row.id} value={row.id}>第 {i + 1} 位 · 在“{row.title}”之前</option>)}
            <option value="">{rows.length ? `第 ${rows.length + 1} 位 · 末尾` : "第 1 位"}</option>
          </select>
        </label>
        {hint && <p className="text-sm text-[var(--pbl-warning)]">{hint}</p>}
        <div className="flex justify-end gap-2">
          <button className="pbl-dialog-secondary" onClick={close}>取消</button>
          <button className="pbl-dialog-primary" disabled={!move} onClick={() => { if (move) save(move); }}>确认移动</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function InsertChapter({ chapter, disabled, onInsert }: { chapter: Chapter; disabled: boolean; onInsert: () => void }) {
  return (
    <button type="button" className={`pbl-flat-button ${styles.insert}`} disabled={disabled}
      aria-label={`在“${chapter.title}”前添加章节`} onClick={onInsert}>
      <span><Plus size={15} />添加章节</span>
    </button>
  );
}

export function useDirectorySort(chapters: Chapter[], disabled: boolean, onMove: (move: DirectoryMove) => void) {
  const list = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Source | null>(null);
  const [dialog, setDialog] = useState<Source | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const pending = useRef<{ move: DirectoryMove; positions: Map<string, number> } | null>(null);

  useEffect(() => () => cancel.current?.(), []);
  useEffect(() => { if (disabled) cancel.current?.(); }, [disabled]);

  function commit(move: DirectoryMove) {
    const positions = new Map<string, number>();
    list.current?.querySelectorAll<HTMLElement>(move.kind === "chapter" ? "[data-chapter]" : "[data-activity]").forEach(row => {
      positions.set(row.dataset[move.kind]!, row.getBoundingClientRect().top);
    });
    pending.current = { move, positions };
    setDialog(null);
    onMove(move);
  }

  useLayoutEffect(() => {
    const change = pending.current;
    if (!change || !list.current) return;
    pending.current = null;
    const { move, positions } = change;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    list.current.querySelectorAll<HTMLElement>(move.kind === "chapter" ? "[data-chapter]" : "[data-activity]").forEach(row => {
      const id = row.dataset[move.kind]!;
      const old = positions.get(id);
      const offset = old === undefined ? 0 : old - row.getBoundingClientRect().top;
      if (!reduce && offset && Math.abs(offset) < window.innerHeight) {
        row.animate?.([{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }], { duration: 200, easing: "ease-out" });
      }
      if (id === move.id) {
        const handle = row.querySelector<HTMLElement>("[data-grip]");
        handle?.focus({ preventScroll: true });
        handle?.scrollIntoView?.({ block: "nearest" });
        row.animate?.([{ backgroundColor: "var(--pbl-teacher-soft)" }, { backgroundColor: "transparent" }], { duration: reduce ? 0 : 700 });
      }
    });
  }, [chapters]);

  function start(event: ReactPointerEvent<HTMLButtonElement>, source: Source) {
    if (!event.isPrimary || event.button !== 0 || cancel.current || disabled) return;
    const root = list.current!;
    const grip: HTMLButtonElement = event.currentTarget;
    const id = event.pointerId;
    const originX = event.clientX, originY = event.clientY;
    let x = originX, y = originY, frame = 0;
    let dragging = false;
    let dirty = true;
    suppressClick.current = false;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    grip.setPointerCapture(id);

    function paint() {
      const ghost = preview.current, line = marker.current;
      if (ghost && line && dirty) {
        dirty = false;
        const slot = dropAt(root, chapters, source, x, y);
        const move = slot && moveFor(chapters, source, slot);
        let text = slot ? "保留原位" : "松开取消";
        if (slot && move) {
          const rows = (source.activity ? slot.chapter.activities : chapters).filter(row => row.id !== move.id);
          const position = 1 + (slot.beforeId ? rows.findIndex(row => row.id === slot.beforeId) : rows.length);
          text = source.activity
            ? `第 ${chapters.indexOf(slot.chapter) + 1} 章 · 第 ${position} 项`
            : `移至第 ${position} 章 · 含 ${source.chapter.activities.length} 项内容`;
          const hint = visibilityHint(source, slot.chapter);
          if (hint) text += " · " + hint;
        }
        const caption = ghost.querySelector("small")!;
        if (caption.textContent !== text) caption.textContent = text;
        const left = Math.max(8, Math.min(x + 16, innerWidth - ghost.offsetWidth - 8));
        const top = y > ghost.offsetHeight + 28 ? y - ghost.offsetHeight - 16 : y + 16;
        ghost.style.transform = `translate3d(${left}px,${top}px,0)`;
        line.hidden = !move;
        if (move && slot) {
          line.style.width = slot.width + "px";
          line.style.transform = `translate3d(${slot.left}px,${slot.top}px,0)`;
        }
      }
      const edge = Math.min(80, innerHeight / 5);
      const speed = Math.max(0, y - innerHeight + edge) - Math.max(0, edge - y);
      if (speed && x >= 0 && x <= innerWidth) window.scrollBy(0, Math.sign(speed) * Math.ceil(Math.abs(speed) / 5));
      frame = requestAnimationFrame(paint);
    }

    function stop() {
      controller.abort();
      cancelAnimationFrame(frame);
      cancel.current = null;
      if (dragging) setDrag(null);
      if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    }
    cancel.current = stop;
    grip.addEventListener("pointermove", e => {
      if (e.pointerId !== id) return;
      x = e.clientX;
      y = e.clientY;
      dirty = true;
      if (dragging || Math.hypot(x - originX, y - originY) < 6) return;
      dragging = true;
      suppressClick.current = true;
      setDrag(source);
      frame = requestAnimationFrame(paint);
    }, options);
    grip.addEventListener("pointerup", e => {
      if (e.pointerId !== id) return;
      stop();
      const slot = dragging && dropAt(root, chapters, source, e.clientX, e.clientY);
      const move = slot && moveFor(chapters, source, slot);
      if (move) commit(move);
    }, options);
    grip.addEventListener("lostpointercapture", stop, options);
    grip.addEventListener("pointercancel", stop, options);
    window.addEventListener("scroll", () => { dirty = true; }, options);
    window.addEventListener("resize", () => { dirty = true; }, options);
    window.addEventListener("blur", stop, options);
    window.addEventListener("keydown", e => { if (e.key === "Escape") stop(); }, options);
  }

  function handle(chapter: Chapter, activity?: Item) {
    const source = { chapter, activity };
    const item = activity ?? chapter;
    const kind = activity ? "内容" : "章节";
    const onlyItem = chapters.length === 1 && (!activity || chapter.activities.length === 1);
    return (
      <button type="button" data-grip="" className={`pbl-flat-button ${styles.handle}`}
        title={`拖动${activity ? "调整内容顺序或跨章移动" : "移动整章及其内容"}，点击选择位置`}
        aria-label={`移动${kind}“${item.title}”`} aria-haspopup="dialog"
        disabled={onlyItem} aria-disabled={disabled || onlyItem} onPointerDown={event => start(event, source)}
        onClick={event => { if (!disabled && (!suppressClick.current || event.detail === 0)) setDialog(source); }}>
        <GripVertical size={18} />
      </button>
    );
  }

  const feedback = <>
    {dialog && <MoveDialog chapters={chapters} source={dialog} close={() => setDialog(null)} save={commit} />}
    {drag && createPortal(<div className="pbl-platform-theme" aria-hidden="true">
      <div className={styles.marker} ref={marker} hidden />
      <div className={styles.preview} ref={preview}>
        {drag.activity ? <FileText size={18} /> : <Layers size={18} />}
        <div><strong>{(drag.activity ?? drag.chapter).title}</strong><small /></div>
      </div>
    </div>, document.body)}
  </>;
  return { list, handle, feedback, className: styles.directory, drag };
}
