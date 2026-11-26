import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const navigation = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(navigation.query) }));

vi.mock("@/components/platform/teacher-shell", () => ({
  TeacherPlatformHeader: ({ active, backHref, backLabel }: { active: string; backHref?: string; backLabel?: string }) => <div data-testid="teacher-header" data-active={active}>{backHref && <a href={backHref}>{backLabel}</a>}</div>,
  TeacherPlatformPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

import TeacherTextbooksPage from "./textbook-library";

describe("TeacherTextbooksPage", () => {
  let fetcher: ReturnType<typeof vi.fn>;
  let uploadedBody: FormData | null;
  let uploadRequest: { status: number; responseText: string; upload: { onprogress?: (event: ProgressEvent) => void }; onload?: () => void };
  let completeUpload: boolean;

  it("preserves the preparation return link while opening a textbook", async () => {
    navigation.query = "returnTo=" + encodeURIComponent("/teacher/prepare/course/verify");
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");
    expect(screen.getByTestId("teacher-header")).toHaveAttribute("data-active", "textbooks");
    expect(screen.getByRole("link", { name: "返回备课" })).toHaveAttribute("href", "/teacher/prepare/course/verify");
    expect(screen.getAllByRole("link", { name: "查看教材" })[0]).toHaveAttribute("href", "/teacher/textbooks/book-1?returnTo=%2Fteacher%2Fprepare%2Fcourse%2Fverify");
  });

  beforeEach(() => {
    navigation.query = "";
    uploadedBody = null;
    completeUpload = true;
    vi.stubGlobal("XMLHttpRequest", class {
      status = 200;
      responseText = JSON.stringify({ textbook: { id: "book-3" }, deduplicated: false });
      upload = {};
      onload?: () => void;
      open = vi.fn();
      send(body: FormData) { uploadedBody = body; uploadRequest = { upload: this.upload, get status() { return 200; }, get responseText() { return JSON.stringify({ deduplicated: false }); }, onload: () => this.onload?.() }; if (completeUpload) queueMicrotask(() => this.onload?.()); }
    });
    fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/me") return Response.json({ user: { role: "teacher" } });
      if (url === "/api/textbooks" && init?.method === "POST") {
        return Response.json({ textbook: { id: "book-3" }, deduplicated: false });
      }
      if (url === "/api/textbooks/book-1" && init?.method === "PATCH") {
        return Response.json({ textbook: { id: "book-1", archivedAt: "2026-09-21T01:00:00.000Z" } });
      }
      if (url.startsWith("/api/textbooks?")) {
        return Response.json({
          items: [
            {
              id: "book-1",
              title: "人工智能学科教师素养提升",
              author: "张老师",
              status: "ACTIVE",
              currentRevision: { id: "revision-1", version: 1, status: "READY", progress: 1 },
              updatedAt: "2026-09-21T00:00:00.000Z",
            },
            {
              id: "book-2",
              title: "具身智能教学设计",
              author: "李老师",
              status: "ACTIVE",
              currentRevision: { id: "revision-2", version: 1, status: "PARSING", progress: 1 },
              updatedAt: "2026-09-21T00:00:00.000Z",
            },
          ],
          total: 2,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("displays the server-provided shelf without a second list read", () => {
    render(<TeacherTextbooksPage initialItems={[{ id: "ready-book", title: "首屏教材", currentRevision: { id: "ready-version", status: "READY" } }]} admin={false} />);
    expect(screen.getByRole("heading", { name: "首屏教材" })).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("lets administrators view all教材 or only their own with teacher ownership", async () => {
    fetcher.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/me") return Response.json({ user: { role: "admin" } });
      return Response.json({ items: url.includes("scope=mine") ? [] : [{
        id: "other-book", title: "跨教师教材", currentRevision: { id: "revision", status: "READY" },
        owner: { id: "teacher-2", displayName: "林老师", username: "lin" },
      }] });
    });
    render(<TeacherTextbooksPage />);
    await screen.findByRole("heading", { name: "跨教师教材" });
    expect(screen.getByRole("button", { name: "全站" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("所属教师：林老师")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith("/api/auth/me", expect.objectContaining({ headers: { "X-OpenPBL-Role": "teacher" } }));
    fireEvent.click(screen.getByRole("button", { name: "我的" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/textbooks?includeArchived=true&view=cards&scope=mine", expect.objectContaining({ cache: "no-store" })));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "跨教师教材" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "我的" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows reusable教材 with its parsing status and supports search", async () => {
    render(<TeacherTextbooksPage />);

    expect(await screen.findByRole("heading", { name: "人工智能学科教师素养提升" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "教材范围" })).not.toBeInTheDocument();
    const summary = screen.getByLabelText("教材库概况");
    expect(summary.querySelectorAll("dt")).toHaveLength(2);
    expect(within(summary).getByText("在库教材")).toBeInTheDocument();
    expect(within(summary).getByText("已就绪")).toBeInTheDocument();
    expect(within(summary).getByText("2")).toBeInTheDocument();
    expect(within(summary).getByText("1")).toBeInTheDocument();
    expect(within(summary).queryByText("处理中")).not.toBeInTheDocument();
    expect(screen.getAllByText("可用于课程")).toHaveLength(2);
    expect(screen.getByText("章节、图谱和检索索引已就绪")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "查看教材" })[0]).toHaveAttribute("href", "/teacher/textbooks/book-1");
    const processingRow = screen.getByRole("heading", { name: "具身智能教学设计" }).closest("article");
    expect(processingRow).not.toBeNull();
    expect(within(processingRow!).getByText("正在解析")).toBeInTheDocument();
    expect(within(processingRow!).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(within(processingRow!).queryByText(/%/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "搜索教材" }), { target: { value: "不匹配" } });
    expect(screen.getByText("没有找到匹配的教材")).toBeInTheDocument();
  });

  it("keeps partially recognized PDFs selectable and reports the measured pages awaiting OCR", async () => {
    fetcher.mockImplementation(async (input: RequestInfo | URL) => String(input) === "/api/auth/me" ? Response.json({ user: { role: "teacher" } }) : Response.json({ items: [{ id: "pdf", title: "混合教材", currentRevision: { id: "r-pdf", status: "WAITING_EMBEDDING", format: "PDF", pageCount: 12, metadata: { waitingForOcr: true, processedPages: 8, needsReviewCount: 4, usableBlockCount: 20 } } }] }));
    render(<TeacherTextbooksPage />);
    await screen.findByRole("heading", { name: "混合教材" });
    expect(screen.getByText("部分内容可用于课程")).toBeInTheDocument();
    expect(screen.getByText("已处理 8 / 12 页 · 4 处待核对")).toBeInTheDocument();
    expect(screen.getByText("已识别正文可检索与选课；扫描页等待识别配置")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("教材状态"), { target: { value: "ready" } });
    expect(screen.getByRole("heading", { name: "混合教材" })).toBeInTheDocument();
  });

  it("shows index failure while keeping parsed material available for courses", async () => {
    fetcher.mockImplementation(async (input: RequestInfo | URL) => String(input) === "/api/auth/me"
      ? Response.json({ user: { role: "teacher" } })
      : Response.json({ items: [{ id: "book", title: "已解析教材", currentRevision: {
        id: "revision", status: "WAITING_EMBEDDING", error: "batch size is invalid",
      } }] }));
    render(<TeacherTextbooksPage />);

    expect(await screen.findByText("关键词检索已可用，语义索引构建失败")).toBeInTheDocument();
    expect(within(screen.getByRole("article")).getByText("可用于课程")).toBeInTheDocument();
  });

  it("switches layout and sorts or filters without losing the selected search", async () => {
    render(<TeacherTextbooksPage />);
    await screen.findByRole("heading", { name: "人工智能学科教师素养提升" });
    expect(screen.getByRole("button", { name: "封面网格" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "紧凑列表" }));
    expect(screen.getByRole("button", { name: "紧凑列表" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("教材排序"), { target: { value: "title" } });
    expect(screen.getAllByRole("article")[0]).toHaveTextContent("具身智能教学设计");
    fireEvent.change(screen.getByLabelText("搜索教材"), { target: { value: "张老师" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("教材状态"), { target: { value: "working" } });
    expect(screen.getByText("没有找到匹配的教材")).toBeInTheDocument();
  });

  it("uploads a DOCX as multipart form data and reports background parsing", async () => {
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");

    const file = new File(["docx"], "人工智能教学.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    fireEvent.change(screen.getByLabelText("上传 DOCX、PDF 或 Markdown 教材"), { target: { files: [file] } });

    await waitFor(() => expect(uploadedBody?.get("file")).toBe(file));
    expect(await screen.findByRole("status")).toHaveTextContent("系统正在提取章节、知识和插图");
  });

  it("accepts a scanned PDF and shows only actual upload byte progress", async () => {
    completeUpload = false;
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");
    const input = screen.getByLabelText("上传 DOCX、PDF 或 Markdown 教材");
    expect(input).toHaveAttribute("accept", expect.stringContaining("application/pdf"));
    const file = new File(["%PDF-1.7"], "扫描教材.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(uploadedBody?.get("file")).toBe(file);
    expect(screen.getByRole("progressbar", { name: "教材上传进度" })).not.toHaveAttribute("value");
    uploadRequest.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 } as ProgressEvent);
    await waitFor(() => expect(screen.getByRole("progressbar", { name: "教材上传进度" })).toHaveAttribute("value", "25"));
    uploadRequest.onload?.();
    expect(await screen.findByRole("status")).toHaveTextContent("教材已上传");
  });

  it("rejects oversized PDFs before starting the upload", async () => {
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");
    const file = new File(["pdf"], "超限.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: 200_000_001 });
    fireEvent.change(screen.getByLabelText("上传 DOCX、PDF 或 Markdown 教材"), { target: { files: [file] } });
    expect(await screen.findByText("PDF 文件不能超过 200 MB，最多支持 600 页。")).toBeInTheDocument();
    expect(uploadedBody).toBeNull();
  });

  it("archives a textbook without deleting its existing references", async () => {
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");

    fireEvent.click(screen.getByLabelText("更多操作 人工智能学科教师素养提升"));
    fireEvent.click(screen.getByRole("button", { name: "归档 人工智能学科教师素养提升" }));
    expect(await screen.findByText(/已有课程引用、教材原文和解析结果会继续保留/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/textbooks/book-1", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ archived: true }),
    })));
  });

  it.each(["资料.md", "资料.MARKDOWN"])("uploads Markdown through the existing background ingestion flow (%s)", async name => {
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");
    const file = new File(["# 原文资料\n\n关键概念。"], name, { type: "text/plain" });
    const input = screen.getByLabelText("上传 DOCX、PDF 或 Markdown 教材");
    expect(input).toHaveAttribute("accept", expect.stringContaining(".md,.markdown"));
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(uploadedBody?.get("file")).toBe(file));
    expect(await screen.findByRole("status")).toHaveTextContent("系统正在提取章节");
  });

  it("rejects oversized Markdown before starting the upload", async () => {
    render(<TeacherTextbooksPage />);
    await screen.findByText("人工智能学科教师素养提升");
    const file = new File(["# 教材"], "超限.md");
    Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 + 1 });
    fireEvent.change(screen.getByLabelText("上传 DOCX、PDF 或 Markdown 教材"), { target: { files: [file] } });
    expect(await screen.findByText("Markdown 文件不能超过 20 MiB。")).toBeInTheDocument();
    expect(uploadedBody).toBeNull();
  });
});
