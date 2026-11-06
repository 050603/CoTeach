import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextbookDetailPayload, TextbookSourceBlock } from "@/app/teacher/textbooks/textbook-view-types";
import { textbookBlockBbox } from "@/app/teacher/textbooks/textbook-view-types";
import { TextbookPdfPreview, TextbookPdfReview, TextbookSourceContent } from "./textbook-pdf-review";

it("renders Markdown code as inert text with indentation and keeps ordered list markers", () => {
  const code = 'if (ready) {\n  console.log("<script>literal</script>");\n}';
  const { container } = render(<><TextbookSourceContent block={{ id: "code", blockType: "PARAGRAPH", content: code, metadata: { sourceType: "MARKDOWN", markdownType: "code" } }} /><TextbookSourceContent block={{ id: "list", blockType: "LIST_ITEM", content: "3. 第三步", metadata: { sourceType: "MARKDOWN" } }} /></>);
  expect(screen.getByLabelText("教材代码").textContent).toBe(code);
  expect(screen.getByText("3. 第三步")).toBeInTheDocument();
  expect(container.querySelector("script")).toBeNull();
  expect(container.textContent).not.toContain("• 3.");
});

const pdf = vi.hoisted(() => ({ getDocument: vi.fn(), getPage: vi.fn(), render: vi.fn(), destroy: vi.fn() }));
vi.mock("@/lib/browser/pdf-runtime", () => ({ loadPdfRuntime: async () => ({ getDocument: pdf.getDocument }) }));
const block: TextbookSourceBlock = { id: "b1", blockType: "PARAGRAPH", sectionId: "s1", content: "半径不能为负数。", metadata: { pageNumber: 3, reviewStatus: "needs_review", bbox: { x: .1, y: .2, width: .6, height: .1 } } };
const payload: TextbookDetailPayload = { textbook: { id: "book", title: "测试教材" }, revision: { id: "r1", version: 1, status: "READY", format: "PDF", pageCount: 8 }, source: { url: "/api/textbooks/book/revisions/r1/source", format: "PDF", pageCount: 8 }, canMaintain: true, sections: [{ id: "s1", title: "圆的性质" }, { id: "s2", title: "圆的计算" }], sourceBlocks: [block], pages: [{ pageNumber: 3, status: "NEEDS_REVIEW", diagnostics: ["数字识别存在疑问"] }], figures: [{ id: "f1", sourceBlockId: "b1", caption: "原图注" }] };

beforeEach(() => {
  pdf.getDocument.mockReset(); pdf.getPage.mockReset(); pdf.render.mockReset(); pdf.destroy.mockReset();
  pdf.render.mockReturnValue({ promise: Promise.resolve(), cancel: vi.fn() });
  pdf.getPage.mockResolvedValue({ getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale }), render: pdf.render });
  pdf.destroy.mockResolvedValue(undefined);
  pdf.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 8, getPage: pdf.getPage, destroy: pdf.destroy }), destroy: pdf.destroy });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ revisionId: "r2", job: { id: "job2" } })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function review(overrides: Partial<Parameters<typeof TextbookPdfReview>[0]> = {}) {
  const props = { textbookId: "book", payload, pageNumber: 3, block, onPageChange: vi.fn(), onSelectBlock: vi.fn(), onClose: vi.fn(), onQueued: vi.fn(), ...overrides };
  return { ...render(<TextbookPdfReview {...props} />), props };
}

describe("PDF source review", () => {
  it("loads the selected page through authenticated PDF ranges and highlights its original region", async () => {
    const view = render(<TextbookPdfPreview url={payload.source!.url} pageNumber={3} block={block} />);
    await waitFor(() => expect(pdf.render).toHaveBeenCalledTimes(1));
    expect(pdf.getDocument).toHaveBeenCalledWith(expect.objectContaining({ url: payload.source!.url, withCredentials: true, disableStream: true, disableAutoFetch: true }));
    expect(pdf.getPage).toHaveBeenCalledWith(3);
    expect(screen.getByLabelText("原文对应区域")).toHaveStyle({ left: "10%", top: "20%", width: "60%", height: "10%" });
    view.unmount();
    expect(pdf.destroy).toHaveBeenCalledOnce();
  });

  it("rejects missing or invalid region coordinates instead of making up a highlight", () => {
    expect(textbookBlockBbox({ ...block, metadata: { bbox: { x: .9, y: .1, width: .4, height: .1 } } })).toBeNull();
    expect(textbookBlockBbox({ ...block, metadata: {} })).toBeNull();
  });

  it("renders table structure while discarding scripts, event attributes and external markup", () => {
    const { container } = render(<TextbookSourceContent block={{ ...block, blockType: "TABLE", metadata: { tableHtml: '<table onclick="alert(1)"><tbody><tr><th>条件</th><td colspan="2">不能为负<script>alert(1)</script><img src="x" onerror="alert(2)"></td></tr></tbody></table><iframe src="https://example.com"></iframe>' } }} />);
    expect(screen.getByRole("columnheader", { name: "条件" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "不能为负" })).toHaveAttribute("colspan", "2");
    expect(container.querySelector("script,iframe,img,[onclick],[onerror]")).toBeNull();
    expect(container.textContent).not.toContain("alert");
  });

  it("shows source diagnostics and submits a versioned correction including hierarchy, section and caption", async () => {
    const { props } = review();
    expect(screen.getByText("数字识别存在疑问")).toBeInTheDocument();
    expect(screen.getByText(/确认前不会作为自动生成的文字依据/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "校对此处内容" }));
    const form = screen.getByRole("form", { name: "校对教材原文" });
    fireEvent.change(within(form).getByLabelText("内容类型"), { target: { value: "HEADING" } });
    fireEvent.change(within(form).getByLabelText("标题层级"), { target: { value: "2" } });
    fireEvent.change(within(form).getByLabelText("所属章节"), { target: { value: "s2" } });
    fireEvent.change(within(form).getByLabelText("原文内容"), { target: { value: "圆的半径必须大于零" } });
    fireEvent.change(within(form).getByLabelText("插图图注"), { target: { value: "修正图注" } });
    fireEvent.click(within(form).getByRole("button", { name: "确认校对并保存新版本" }));
    await waitFor(() => expect(props.onQueued).toHaveBeenCalledWith("r2"));
    expect(fetch).toHaveBeenCalledWith("/api/textbooks/book/revisions/r1/corrections", expect.objectContaining({ method: "POST", body: JSON.stringify({ changes: [{ blockId: "b1", content: "圆的半径必须大于零", blockType: "HEADING", sectionId: "s2", headingLevel: 2, reviewStatus: "corrected" }], figures: [{ figureId: "f1", caption: "修正图注" }] }) }));
    expect(screen.getByText(/校对已保存，正在整理新版本/)).toBeInTheDocument();
  });

  it("places the selected recognition before the independently scrolling original page", () => {
    review();
    const result = screen.getByRole("region", { name: "识别结果" });
    const original = screen.getByRole("region", { name: "原页对照" });
    expect(within(result).getByText(block.content)).toBeInTheDocument();
    expect(result.compareDocumentPosition(original) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("黄色框：当前内容区域")).toBeInTheDocument();
  });

  it("explains synthetic empty OCR blocks and defaults uncertain content to the recognition tab", () => {
    const emptyBlocks = Array.from({ length: 13 }, (_, index): TextbookSourceBlock => ({ id: `empty-${index}`, blockType: index % 2 ? "TABLE" : "PARAGRAPH", content: "", metadata: { pageNumber: index + 1, reviewStatus: "needs_review", diagnosticCodes: index % 2 ? ["EMPTY_RECOGNITION", "MISSING_IMAGE_ASSET"] : ["EMPTY_RECOGNITION"], bbox: { x: .1, y: .6, width: .7, height: .2 } } }));
    review({ payload: { ...payload, sourceBlocks: emptyBlocks, figures: [], pages: [] }, pageNumber: 2, block: emptyBlocks[1] });
    const result = screen.getByRole("region", { name: "识别结果" });
    expect(within(result).getByText("识别结果为空", { exact: true })).toBeInTheDocument();
    expect(within(result).getByText("待核对原因")).toBeInTheDocument();
    expect(within(result).getByText("识别服务没有返回此区域的可用文字。")).toBeInTheDocument();
    expect(within(result).getByText("未取得此区域对应的独立图片，仍可查看原页。")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "待核对内容" }).querySelectorAll("option")).toHaveLength(14);
    const tabs = within(screen.getByRole("group", { name: "原页与校对切换" }));
    expect(tabs.getByRole("button", { name: "识别结果" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(tabs.getByRole("button", { name: "原页" }));
    expect(result).toHaveAttribute("data-mobile-hidden", "true");
    fireEvent.click(tabs.getByRole("button", { name: "识别结果" }));
    expect(result).not.toHaveAttribute("data-mobile-hidden");
  });

  it("chooses this page's uncertain block when opening a page without an explicit block", () => {
    const empty: TextbookSourceBlock = { id: "empty", content: "", metadata: { pageNumber: 3, reviewStatus: "needs_review", diagnosticCodes: ["EMPTY_RECOGNITION"] } };
    review({ block: null, payload: { ...payload, sourceBlocks: [{ ...block, metadata: { ...block.metadata, reviewStatus: "accepted" } }, empty] } });
    expect(screen.getByRole("combobox", { name: "待核对内容" })).toHaveValue("empty");
    expect(within(screen.getByRole("region", { name: "识别结果" })).getByText("识别结果为空")).toBeInTheDocument();
  });

  it("reports evidenced cross-page recovery without inventing a cause for an empty result", () => {
    const recovered: TextbookSourceBlock = { ...block, metadata: { ...block.metadata, reviewStatus: "accepted", diagnosticCodes: [], recovery: { status: "succeeded", reasonCodes: ["CROSS_PAGE_MERGE"], method: "MINERU_PAGE_BLOCKS" } } };
    const { props, rerender } = review({ block: recovered, payload: { ...payload, sourceBlocks: [recovered], pages: [] } });
    expect(screen.getByText("跨页合并内容已按原页恢复。")).toBeInTheDocument();
    expect(screen.queryByText(/MINERU_PAGE_BLOCKS/)).not.toBeInTheDocument();
    const stillEmpty = { ...recovered, content: "" };
    rerender(<TextbookPdfReview {...props} block={stillEmpty} payload={{ ...payload, sourceBlocks: [stillEmpty], pages: [] }} />);
    expect(within(screen.getByRole("region", { name: "识别结果" })).getByText("识别结果为空")).toBeInTheDocument();
    expect(screen.getByText("内容恢复处理已完成，当前识别结果仍为空。")).toBeInTheDocument();
    expect(screen.queryByText("跨页合并内容已按原页恢复。")).not.toBeInTheDocument();
  });
  it("does not turn preflight OCR routing criteria into review requests for accepted content", () => {
    const recovered: TextbookSourceBlock = { ...block, metadata: { ...block.metadata, reviewStatus: 'accepted', diagnosticCodes: [], recovery: { status: 'succeeded', reasonCodes: ['CROSS_PAGE_MERGE'] } } };
    review({ block: recovered, payload: { ...payload, sourceBlocks: [recovered], pages: [{ pageNumber: 3, status: 'recognized', diagnostics: ['VECTOR_DIAGRAM_OR_TABLE'] }] } });
    expect(screen.getByText('跨页合并内容已按原页恢复。')).toBeInTheDocument();
    expect(screen.queryByText('本页识别提示')).not.toBeInTheDocument();
    expect(screen.queryByText(/需要核对结构/)).not.toBeInTheDocument();
  });

  it("keeps unsaved corrections and reports version conflicts", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ message: "教材版本已更新，请刷新后核对" }, { status: 409 }));
    review();
    fireEvent.click(screen.getByRole("button", { name: "校对此处内容" }));
    fireEvent.change(screen.getByLabelText("原文内容"), { target: { value: "保留我的校对" } });
    fireEvent.click(screen.getByRole("button", { name: "确认校对并保存新版本" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("教材版本已更新");
    expect(screen.getByLabelText("原文内容")).toHaveValue("保留我的校对");
  });

  it("submits only the selected page for recognition and hides write controls from readers", async () => {
    const { props, rerender } = review();
    fireEvent.click(screen.getByRole("button", { name: "重新识别此页" }));
    await waitFor(() => expect(props.onQueued).toHaveBeenCalledWith("r2"));
    expect(fetch).toHaveBeenCalledWith("/api/textbooks/book/revisions/r1/recognize", expect.objectContaining({ body: JSON.stringify({ pages: [3] }) }));
    await act(async () => rerender(<TextbookPdfReview {...props} payload={{ ...payload, canMaintain: false }} />));
    expect(screen.queryByRole("button", { name: "重新识别此页" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "校对此处内容" })).not.toBeInTheDocument();
  });
});
