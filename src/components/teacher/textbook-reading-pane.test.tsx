import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextbookDetailPayload, TextbookSourceBlock } from "@/app/teacher/textbooks/textbook-view-types";
import type { BrowseState } from "@/lib/textbook/browse-model";
import { TextbookReadingPane } from "./textbook-reading-pane";

const payload: TextbookDetailPayload = { textbook: { id: "book", title: "教材" }, sections: [{ id: "chapter", title: "第一章" }, { id: "second", title: "第二章" }], sourceBlocks: [{ id: "first", sectionId: "chapter", position: 1, content: "段落一" }, { id: "target", sectionId: "chapter", position: 2, content: "段落二" }, { id: "last", sectionId: "chapter", position: 3, content: "段落三" }] };
const state: BrowseState = { view: "read", sectionId: "chapter", conceptId: null, blockId: null };
let mobile = false;
let frameId = 0;
const frames = new Map<number, FrameRequestCallback>();
const mediaListeners = new Set<() => void>();
const observations: { callback: IntersectionObserverCallback; options: IntersectionObserverInit; disconnect: ReturnType<typeof vi.fn>; observe: ReturnType<typeof vi.fn> }[] = [];
const scrollIntoView = vi.fn();
const scrollTo = vi.fn();
function flushFrames() { act(() => { for (let count = 0; count < 3; count++) { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(0)); } }); }
function emit(items: [string, boolean][]) { act(() => observations.at(-1)!.callback(items.map(([id, isIntersecting]) => ({ target: document.getElementById(`source-${id}`)!, isIntersecting, boundingClientRect: new DOMRect(), intersectionRatio: isIntersecting ? 1 : 0, intersectionRect: new DOMRect(), rootBounds: null, time: 0 })), {} as IntersectionObserver)); }
function tick() { act(() => vi.advanceTimersByTime(400)); }
function setup(blockId: string | null = null) { const onVisibleBlock = vi.fn(); const props = { payload, state: { ...state, blockId }, navigate: vi.fn(), onVisibleBlock }; return { ...render(<TextbookReadingPane {...props} />), props, onVisibleBlock }; }

function continuedBlocks(type: "PARAGRAPH" | "TABLE" = "PARAGRAPH"): TextbookSourceBlock[] {
  const firstBox = { x: .1, y: .7, width: .8, height: .2 };
  const nextBox = { x: .1, y: .1, width: .8, height: .2 };
  const mergedTable = "<table><tbody><tr><th>名称</th><th>值</th></tr><tr><td>甲</td><td>1</td></tr><tr><td>乙</td><td>2</td></tr></tbody></table>";
  return [
    { id: "continued-first", sectionId: "chapter", position: 1, blockType: type, content: type === "TABLE" ? "名称 值 甲 1" : "学习需要25分钟，", metadata: { pageNumber: 1, bbox: firstBox, reviewStatus: "accepted", extractionMethod: "MINERU", continuation: { next: { pageNumber: 2, bbox: nextBox } }, raw: type === "TABLE" ? { table_body: mergedTable } : { text: "学习需要25分钟，不能缩为15分钟。" }, ...(type === "TABLE" ? { tableHtml: "<table><tbody><tr><th>名称</th><th>值</th></tr><tr><td>甲</td><td>1</td></tr></tbody></table>" } : {}) } },
    { id: "page-footer", sectionId: "chapter", position: 2, blockType: "PARAGRAPH", content: "99", metadata: { pageNumber: 1, isHeaderFooter: true } },
    { id: "continued-next", sectionId: "chapter", position: 3, blockType: type, content: type === "TABLE" ? "乙 2" : "不能缩为15分钟。", metadata: { pageNumber: 2, bbox: nextBox, reviewStatus: "accepted", extractionMethod: "MINERU", continuation: { previous: { pageNumber: 1, bbox: firstBox } }, ...(type === "TABLE" ? { tableHtml: "<table><tbody><tr><td>乙</td><td>2</td></tr></tbody></table>" } : {}) } },
  ];
}

describe("textbook responsive reading position", () => {
  beforeEach(() => {
    vi.useFakeTimers(); mobile = false; frames.clear(); observations.length = 0; mediaListeners.clear(); scrollIntoView.mockClear(); scrollTo.mockClear();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal("matchMedia", () => ({ get matches() { return mobile; }, addEventListener: (_: string, fn: () => void) => mediaListeners.add(fn), removeEventListener: (_: string, fn: () => void) => mediaListeners.delete(fn) }));
    vi.stubGlobal("IntersectionObserver", class { constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) { observations.push({ callback, options, disconnect: this.disconnect, observe: this.observe }); } observe = vi.fn(); disconnect = vi.fn(); });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView; delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo; });

  it("uses the desktop scroll container and scrolls new chapters to their top", () => {
    const { rerender, props } = setup(); flushFrames();
    const host = screen.getByLabelText("教材阅读区");
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(scrollTo.mock.contexts[0]).toBe(host);
    expect(observations.at(-1)!.options.root).toBe(host);
    rerender(<TextbookReadingPane {...props} state={{ ...state, sectionId: "second" }} />); flushFrames();
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("uses the viewport on mobile and brings each new chapter into view", () => {
    mobile = true;
    const { rerender, props } = setup(); flushFrames();
    expect(observations.at(-1)!.options.root).toBeNull();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "instant" });
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByLabelText("教材阅读区"));
    rerender(<TextbookReadingPane {...props} state={{ ...state, sectionId: "second" }} />); flushFrames();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each([false, true])("centers evidence and protects restored position before observer settlement (mobile=%s)", (isMobile) => {
    mobile = isMobile;
    const { onVisibleBlock } = setup("target"); flushFrames();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById("source-target"));
    emit([["first", true]]); tick();
    expect(onVisibleBlock).not.toHaveBeenCalled();
    emit([["target", true]]); tick();
    expect(onVisibleBlock).toHaveBeenLastCalledWith("target");
    emit([["first", false], ["target", false], ["last", true]]); tick();
    expect(onVisibleBlock).toHaveBeenLastCalledWith("last");
  });

  it("retains other intersecting blocks when a callback only reports a leaving block", () => {
    const { onVisibleBlock } = setup(); flushFrames();
    emit([["first", true], ["target", true]]); tick();
    expect(onVisibleBlock).toHaveBeenLastCalledWith("first");
    emit([["first", false]]); tick();
    expect(onVisibleBlock).toHaveBeenLastCalledWith("target");
  });

  it("limits knowledge chips, retains a selected concept, and collapses on chapter changes", () => {
    const concepts = Array.from({ length: 25 }, (_, index) => ({ id: `concept-${index}`, name: `知识点${index}`, sectionId: "chapter" }));
    const richPayload = { ...payload, concepts };
    const props = { payload: richPayload, state: { ...state, conceptId: "concept-20" }, navigate: vi.fn(), onVisibleBlock: vi.fn() };
    const { rerender } = render(<TextbookReadingPane {...props} />);
    const strip = () => within(screen.getByLabelText("本节知识点"));
    expect(strip().getAllByRole("button", { pressed: false })).toHaveLength(8);
    expect(strip().getByRole("button", { pressed: true })).toHaveTextContent("知识点20");
    const expand = strip().getByRole("button", { name: "展开全部 25 个知识点" });
    expect(expand).toHaveStyle({ minHeight: "44px" });
    fireEvent.click(expand);
    expect(strip().getAllByRole("button", { pressed: false })).toHaveLength(24);
    fireEvent.click(strip().getByRole("button", { name: "收起知识点" }));
    expect(strip().getAllByRole("button", { pressed: false })).toHaveLength(8);
    fireEvent.click(strip().getByRole("button", { name: "展开全部 25 个知识点" }));
    rerender(<TextbookReadingPane {...props} state={{ ...state, sectionId: "second" }} />);
    rerender(<TextbookReadingPane {...props} />);
    expect(strip().getByRole("button", { name: "展开全部 25 个知识点" })).toHaveAttribute("aria-expanded", "false");
  });

  it("reads a proven cross-page paragraph once, excludes page furniture, and keeps each source fragment", () => {
    const sourceBlocks = [...continuedBlocks(), { id: "directory", sectionId: "chapter", position: 4, content: "目录条目", metadata: { isDirectory: true } }];
    const onViewPage = vi.fn();
    render(<TextbookReadingPane payload={{ ...payload, sourceBlocks }} state={state} navigate={vi.fn()} onVisibleBlock={vi.fn()} onViewPage={onViewPage} />);
    const reading = within(screen.getByLabelText("教材阅读区"));
    const paragraph = reading.getByText("学习需要25分钟，不能缩为15分钟。", { exact: true });
    expect(paragraph.tagName).toBe("P");
    expect(reading.queryByText("99", { exact: true })).not.toBeInTheDocument();
    expect(reading.queryByText("目录条目")).not.toBeInTheDocument();
    expect(reading.getByText("0 个知识点 · 1 段原文")).toBeInTheDocument();
    for (const id of ["continued-first", "continued-next"]) expect(document.getElementById(`source-${id}`)).toHaveAttribute("data-block-id", id);
    fireEvent.click(reading.getByRole("button", { name: "查看原页 · 第 1 页" }));
    expect(onViewPage).toHaveBeenLastCalledWith(sourceBlocks[0]);
    fireEvent.click(reading.getByRole("button", { name: "查看原页 · 第 2 页" }));
    expect(onViewPage).toHaveBeenLastCalledWith(sourceBlocks[2]);
  });

  it("restores and observes the second physical fragment inside a logical paragraph", () => {
    const onVisibleBlock = vi.fn();
    render(<TextbookReadingPane payload={{ ...payload, sourceBlocks: continuedBlocks() }} state={{ ...state, blockId: "continued-next" }} navigate={vi.fn()} onVisibleBlock={onVisibleBlock} />);
    flushFrames();
    const target = document.getElementById("source-continued-next")!;
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(target);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
    expect(target.closest("section")).toHaveAttribute("data-highlighted", "true");
    expect(observations.at(-1)!.observe).toHaveBeenCalledWith(target);
    emit([["continued-next", true]]); tick();
    expect(onVisibleBlock).toHaveBeenLastCalledWith("continued-next");
  });

  it("does not combine uncertain fragments and deduplicates a physical block's figures", () => {
    const sourceBlocks = continuedBlocks();
    sourceBlocks[2] = { ...sourceBlocks[2], metadata: { ...sourceBlocks[2].metadata, reviewStatus: "needs_review" } };
    const figure = { id: "figure", sectionId: "chapter", sourceBlockId: "continued-first", caption: "合成示意图", url: "/api/uploads/synthetic-figure" };
    render(<TextbookReadingPane payload={{ ...payload, sourceBlocks, figures: [figure, figure] }} state={state} navigate={vi.fn()} onVisibleBlock={vi.fn()} />);
    expect(screen.getByText("学习需要25分钟，", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("不能缩为15分钟。", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("学习需要25分钟，不能缩为15分钟。", { exact: true })).not.toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "合成示意图" })).toHaveLength(1);
    expect(document.getElementById("source-continued-next")).toHaveAttribute("data-block-id", "continued-next");
  });

  it("shows a complete cross-page table once and keeps the page links without duplicate table crops", () => {
    const sourceBlocks = continuedBlocks("TABLE");
    const figures = [sourceBlocks[0], sourceBlocks[2]].map((block, index) => ({ id: `table-crop-${index}`, sectionId: "chapter", sourceBlockId: block.id, caption: `表格原页裁图${index}`, url: `/api/uploads/synthetic-table-${index}` }));
    const onViewPage = vi.fn();
    render(<TextbookReadingPane payload={{ ...payload, sourceBlocks, figures }} state={state} navigate={vi.fn()} onVisibleBlock={vi.fn()} onViewPage={onViewPage} />);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getByRole("cell", { name: "甲" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "乙" })).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看原页 · 第 2 页" }));
    expect(onViewPage).toHaveBeenLastCalledWith(sourceBlocks[2]);
  });

  it("retains both physical table structures when a corrected chain has no trusted merged HTML", () => {
    const sourceBlocks = continuedBlocks("TABLE");
    sourceBlocks[2] = { ...sourceBlocks[2], metadata: { ...sourceBlocks[2].metadata, reviewStatus: "corrected" } };
    render(<TextbookReadingPane payload={{ ...payload, sourceBlocks }} state={state} navigate={vi.fn()} onVisibleBlock={vi.fn()} />);
    expect(screen.getAllByRole("table")).toHaveLength(2);
    expect(screen.getByRole("cell", { name: "甲" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "乙" })).toBeInTheDocument();
    expect(document.querySelector('[data-source-count="2"]')).toBeInTheDocument();
    expect(document.getElementById("source-continued-first")).toHaveAttribute("data-block-id", "continued-first");
    expect(document.getElementById("source-continued-next")).toHaveAttribute("data-block-id", "continued-next");
  });

  it("rebuilds observation at the responsive breakpoint and removes pending work on unmount", () => {
    const { onVisibleBlock, unmount } = setup(); flushFrames();
    const desktop = observations[0];
    act(() => { mobile = true; mediaListeners.forEach(fn => fn()); }); flushFrames();
    expect(desktop.disconnect).toHaveBeenCalled();
    expect(observations.at(-1)!.options.root).toBeNull();
    emit([["target", true]]);
    unmount(); tick();
    expect(onVisibleBlock).not.toHaveBeenCalled();
    expect(mediaListeners.size).toBe(0);
  });
});
