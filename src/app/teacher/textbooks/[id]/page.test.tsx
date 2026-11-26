import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const routeParams = vi.hoisted(() => ({ id: "book-1" }));
vi.mock("next/navigation", () => ({ useParams: () => routeParams, useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("@/components/platform/teacher-shell", () => ({ TeacherPlatformHeader: () => <div />, TeacherPlatformPage: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("next/dynamic", () => ({ default: () => ({ concepts, onSelect, detail }: { concepts: Array<{ id: string; name: string }>; onSelect: (id: string) => void; detail: ReactNode }) => <div aria-label="教材知识图谱">{concepts.map(c => <button key={c.id} onClick={() => onSelect(c.id)}>{c.name}图谱节点</button>)}{detail}</div> }));
vi.mock("@/lib/browser/pdf-runtime", () => ({ loadPdfRuntime: async () => ({ getDocument: () => ({ promise: new Promise(() => {}), destroy: async () => undefined }) }) }));
import TeacherTextbookDetailPage from "./textbook-reader";
const fixture = {
  textbook: { id: "book-1", title: "人工智能学科教师素养提升", author: "编写组" }, revision: { id: "revision-1", version: 1, status: "READY" },
  sections: [{ id: "section-1", title: "第三章 人工智能教学方法", position: 1 }, { id: "section-2", parentId: "section-1", title: "教学支架", position: 2 }],
  sourceBlocks: [{ id: "block-1", sectionId: "section-2", blockType: "PARAGRAPH", content: "教学支架是教师为学习者提供的暂时性支持，并随着能力提升逐步撤除。" }],
  concepts: [{ id: "concept-1", sectionId: "section-2", name: "教学支架", explanation: "通过阶段性支持帮助学生逐步独立完成任务。", aliases: ["学习支架"], evidence: [{ sourceBlockId: "block-1", quote: "教学支架是教师为学习者提供的暂时性支持" }] }, { id: "concept-2", sectionId: "section-2", name: "项目式学习", explanation: "以真实项目组织学习。" }],
  relations: [{ id: "r1", sourceConceptId: "concept-1", targetConceptId: "concept-2", relationType: "supports" }],
  examples: [{ id: "e1", conceptId: "concept-1", title: "分类游戏", content: "学生观察分类规则。" }],
  figures: [{ id: "f1", conceptId: "concept-1", sectionId: "section-2", sourceBlockId: "block-1", caption: "支架示意图", url: "/api/uploads/a1" }],
};
function mockFetch(data: unknown = fixture) {
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/auth/me") return Response.json({ user: { id: "teacher-1" } });
    if (input.includes("/search?")) return Response.json({ hits: [] });
    if (init?.method === "POST") return Response.json({});
    return Response.json(data);
  }));
}
describe("textbook reading and graph workspace", () => {
  beforeEach(() => {
    routeParams.id = "book-1";
    window.history.replaceState(null, "", "/teacher/textbooks/book-1"); localStorage.clear();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    mockFetch();
  });
  afterEach(() => vi.unstubAllGlobals());
  it("shows Markdown asset warnings while keeping parsed chapters readable", async () => {
    mockFetch({ ...fixture, revision: { ...fixture.revision, format: "MARKDOWN", metadata: { warnings: ["本地图片 images/diagram.png 未随 Markdown 上传，已保留引用。"] } } });
    render(<TeacherTextbookDetailPage />);
    expect(await screen.findByText("解析提示（1）")).toBeInTheDocument();
    expect(screen.getByText(/本地图片 images\/diagram.png/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "从一个章节开始探索" })).toBeInTheDocument();
  });
  it("starts with the complete chapter overview and loads the graph only on request", async () => {
    render(<TeacherTextbookDetailPage />);
    expect(await screen.findByRole("heading", { name: fixture.textbook.title })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "章节阅读" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "从一个章节开始探索" })).toBeInTheDocument();
    expect(screen.queryByLabelText("教材知识图谱")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "知识图谱" }));
    expect(screen.getByLabelText("教材知识图谱")).toBeInTheDocument();
  });
  it("loads the chapter body on selection and reuses it when revisiting that chapter", async () => {
    const fetcher = vi.fn(async (input: string) => {
      if (input === "/api/auth/me") return Response.json({ user: { sub: "teacher" } });
      if (input.includes("view=overview")) return Response.json({
        textbook: fixture.textbook, revision: fixture.revision, concepts: [], sections: fixture.sections,
        reader: { blockSections: { "block-1": "section-2" }, figureCount: 1, reviewCount: 0, firstReviewBlock: null },
      });
      return Response.json({ sourceBlocks: fixture.sourceBlocks, concepts: [], relations: [], figures: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<TeacherTextbookDetailPage />);
    const nav = await screen.findByRole("navigation", { name: "教材章节目录" });
    expect(fetcher.mock.calls.some(([url]) => url.includes("reader-content"))).toBe(false);
    fireEvent.click(within(nav).getByRole("button", { name: /展开目录/ }));
    fireEvent.click(within(nav).getByRole("button", { name: /教学支架/ }));
    await screen.findByText(fixture.sourceBlocks[0].content);
    fireEvent.click(within(nav).getByRole("button", { name: /全书概览/ }));
    fireEvent.click(within(nav).getByRole("button", { name: /教学支架/ }));
    await screen.findByText(fixture.sourceBlocks[0].content);
    const reads = fetcher.mock.calls.filter(([url]) => url.includes("reader-content"));
    expect(reads).toHaveLength(1);
    expect(reads[0][0]).toContain("sectionId=section-2");
    expect(reads[0][0]).not.toContain("graph=1");
  });
  it("opens knowledge evidence and jumps back to the exact source paragraph", async () => {
    window.history.replaceState(null, "", "/teacher/textbooks/book-1?view=read&section=section-2");
    render(<TeacherTextbookDetailPage />);
    await screen.findByRole("region", { name: "本节知识点" });
    fireEvent.click(within(screen.getByRole("region", { name: "本节知识点" })).getByRole("button", { name: "教学支架" }));
    const detail = screen.getByLabelText("知识点详情");
    expect(within(detail).getByText("分类游戏")).toBeInTheDocument();
    expect(within(detail).getByRole("img", { name: "支架示意图" })).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole("button", { name: "查看原文" }));
    expect(screen.queryByLabelText("知识点详情")).not.toBeInTheDocument();
    expect(document.getElementById("source-block-1")).toHaveAttribute("data-highlighted", "true");
    expect(window.location.search).toContain("block=block-1");
  });
  it("keeps a same-name chapter distinct and follows related concepts", async () => {
    window.history.replaceState(null, "", "/teacher/textbooks/book-1?view=read&section=section-2&concept=concept-1");
    render(<TeacherTextbookDetailPage />);
    const detail = await screen.findByLabelText("知识点详情");
    expect(screen.getByRole("navigation", { name: "教材章节目录" })).toHaveTextContent("教学支架");
    fireEvent.click(within(detail).getByRole("button", { name: /支持.*项目式学习/ }));
    expect(within(screen.getByLabelText("知识点详情")).getByRole("heading", { name: "项目式学习" })).toBeInTheDocument();
  });
  it("ignores an older book response after switching textbook routes", async () => {
    let finishOld: (response: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input === "/api/auth/me") return Response.json({ user: { sub: "teacher-1" } });
      if (input.endsWith("book-1?view=overview")) return new Promise<Response>(resolve => { finishOld = resolve; });
      return Response.json({ ...fixture, textbook: { ...fixture.textbook, id: "book-2", title: "第二本教材" } });
    }));
    const view = render(<TeacherTextbookDetailPage />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/textbooks/book-1?view=overview", expect.objectContaining({ signal: expect.any(AbortSignal) })));
    routeParams.id = "book-2";
    view.rerender(<TeacherTextbookDetailPage />);
    await screen.findByRole("heading", { name: "第二本教材" });
    await act(async () => { finishOld(Response.json(fixture)); });
    expect(screen.queryByRole("heading", { name: fixture.textbook.title })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "第二本教材" })).toBeInTheDocument();
  });
  it("opens the source page from a PDF paragraph and exposes measured review counts", async () => {
    mockFetch({ ...fixture, revision: { ...fixture.revision, format: "PDF", pageCount: 8, metadata: { processedPages: 8, needsReviewCount: 1 } }, source: { url: "/api/textbooks/book-1/revisions/revision-1/source", format: "PDF", pageCount: 8 }, canMaintain: true, sourceBlocks: fixture.sourceBlocks.map(block => ({ ...block, metadata: { pageNumber: 3, reviewStatus: "needs_review", bbox: { x: .1, y: .2, width: .5, height: .1 } } })) });
    window.history.replaceState(null, "", "/teacher/textbooks/book-1?view=read&section=section-2");
    render(<TeacherTextbookDetailPage />);
    await screen.findByRole("button", { name: "待核对 1 处" });
    expect(screen.queryByLabelText("PDF 原页与校对")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("已处理 8 / 8 页");
    expect(screen.getByRole("status")).not.toHaveTextContent("%");
    fireEvent.click(screen.getByRole("button", { name: "查看原页 · 第 3 页" }));
    expect(screen.getByLabelText("PDF 原页与校对")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "PDF 页码" })).toHaveValue(3);
    expect(screen.getByTestId("textbook-workbench")).toHaveAttribute("data-pdf-open", "true");
    fireEvent.click(screen.getByRole("button", { name: "关闭原页" }));
    expect(screen.queryByLabelText("PDF 原页与校对")).not.toBeInTheDocument();
  });

  it("shows an entirely uncertain PDF as waiting for correction without a processing spinner", async () => {
    mockFetch({ ...fixture, revision: { ...fixture.revision, format: "PDF", status: "NEEDS_REVIEW", pageCount: 1, metadata: { usableBlockCount: 0, needsReviewCount: 1 } }, job: { status: "completed", step: "review" } });
    render(<TeacherTextbookDetailPage />);
    expect(await screen.findByText(/当前识别内容均待核对/)).toBeInTheDocument();
    expect(screen.getByRole("status").querySelector(".animate-spin")).toBeNull();
    expect(screen.getByRole("status")).not.toHaveTextContent("可用内容已入库");
  });

  it("stops spinning for an unactivated completed candidate and lets the teacher inspect its version", async () => {
    mockFetch({ ...fixture, textbook: { ...fixture.textbook, currentRevision: fixture.revision, revisions: [fixture.revision, { id: "revision-2", version: 2, status: "NEEDS_REVIEW", format: "PDF" }] }, job: { revisionId: "revision-2", status: "completed", step: "review" } });
    render(<TeacherTextbookDetailPage />);
    expect(await screen.findByText(/新版本等待校对/)).toBeInTheDocument();
    expect(screen.getByRole("status").querySelector(".animate-spin")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "教材版本" }), { target: { value: "revision-2" } });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/textbooks/book-1?view=overview&revisionId=revision-2", expect.any(Object)));
  });

  it("shows failed parsing with a retry action", async () => {
    mockFetch({ ...fixture, revision: { ...fixture.revision, status: "FAILED" }, job: { error: "解析中断" } });
    render(<TeacherTextbookDetailPage />);
    expect(await screen.findByText("解析中断")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新解析" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/textbooks/book-1/retry", { method: "POST" }));
  });

  it("offers an index retry after a failed embedding job without hiding the parsed textbook", async () => {
    mockFetch({ ...fixture, canMaintain: true,
      revision: { ...fixture.revision, status: "WAITING_EMBEDDING" },
      job: { revisionId: fixture.revision.id, status: "failed", step: "embedding" },
    });
    render(<TeacherTextbookDetailPage />);

    expect(await screen.findByText("语义索引构建失败，正文与关键词检索仍可用。")).toBeInTheDocument();
    expect(screen.getByRole("status").querySelector(".animate-spin")).toBeNull();
    expect(screen.getByRole("heading", { name: "从一个章节开始探索" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试语义索引" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/textbooks/book-1/retry", { method: "POST" }));
  });
});
