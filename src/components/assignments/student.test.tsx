import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignment, StudentAssignmentAction } from "@/lib/assignments/contract";
import { StudentAssignmentPage } from "./student";
import { validateFiles } from "./upload";

vi.mock("@/components/platform/student-shell", () => ({ StudentShell: ({ children }: { children: React.ReactNode }) => children, studentPrimary: "" }));
vi.mock("./viewer", () => ({ AssignmentFileViewer: () => <div>在线预览内容</div> }));

function example(): StudentAssignment {
  return {
    activity: {
      id: "task", chapterId: "chapter", chapterTitle: "制作方案", offeringId: "class", offeringName: "设计思维",
      title: "产品调研", description: "说明设计依据", version: 4, isOpen: true, opensAt: null, readOnly: false, locked: false, files: [],
      config: { schemaVersion: 2, maxScore: 100, materials: [], dueAt: null, fields: [{ id: "report", label: "调研报告", type: "long", required: true }] },
    },
    status: { submittedAt: null, dueAt: null, canSubmit: true, extended: false, expired: false, hasDraft: false, published: false },
    attempts: [], draft: null,
  };
}
const first = { id: "one", sequence: 1, submittedAt: "2026-12-01T04:01:00Z", answers: { report: "第一次报告" }, files: [], grade: null };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("课堂作业收交", () => {
  it("restores a draft independently of a graded attempt and keeps the prior submission available after a failed replacement", async () => {
    const data = example();
    data.attempts.push({ ...first, grade: { score: 0, version: 1, comment: "请补充证据", publishedAt: first.submittedAt } });
    data.status = { ...data.status, submittedAt: first.submittedAt, hasDraft: true, published: true };
    data.draft = { answers: { report: "修订草稿" }, version: 3, files: [] };
    const writes: StudentAssignmentAction[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      writes.push(JSON.parse(String(init.body)));
      if (writes.length === 1) return Response.json({ message: "服务暂不可用" }, { status: 503 });
      return Response.json({ ...data, draft: null, status: { ...data.status, hasDraft: false, published: false },
        attempts: [{ ...first, sequence: 2, id: "two", answers: writes[1].answers }, ...data.attempts] });
    }));
    render(<StudentAssignmentPage initial={data} />);
    expect(screen.getByText("0 / 100 分")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "调研报告" })).toHaveValue("修订草稿");
    fireEvent.click(screen.getByRole("button", { name: "更新提交" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("服务暂不可用");
    expect(screen.getByText(/当前有效/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "更新提交" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("第 2 次提交"));
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0]).toMatchObject({ action: "submit", answers: { report: "修订草稿" }, latestId: "one", draftVersion: 3, version: 4 });
    expect(screen.queryByText(/当前有效/)).toBeNull();
  });

  it("saves the current draft before submitting and preserves edits made while the acknowledgement is in flight", async () => {
    const data = example();
    const writes: StudentAssignmentAction[] = [];
    let resolveDraft!: (response: Response) => void;
    let resolveSubmit!: (response: Response) => void;
    const draft = new Promise<Response>(resolve => { resolveDraft = resolve; });
    const submit = new Promise<Response>(resolve => { resolveSubmit = resolve; });
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      writes.push(JSON.parse(String(init.body)));
      return writes.length === 1 ? draft : submit;
    }));
    vi.useFakeTimers();
    render(<StudentAssignmentPage initial={data} />);
    fireEvent.click(screen.getByRole("button", { name: "提交作业" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请完成“调研报告”");
    const input = screen.getByRole("textbox", { name: "调研报告" });
    fireEvent.change(input, { target: { value: "第一次报告" } });
    await act(() => vi.advanceTimersByTimeAsync(810));
    expect(writes[0]).toMatchObject({ action: "draft", latestId: null, draftVersion: 0 });
    fireEvent.click(screen.getByRole("button", { name: "提交作业" }));
    expect(writes).toHaveLength(1);
    await act(async () => { resolveDraft(Response.json({ ...data, draft: { answers: first.answers, files: [], version: 1 } })); });
    expect(writes[1]).toMatchObject({ action: "submit", draftVersion: 1, answers: first.answers });
    fireEvent.change(input, { target: { value: "第二次报告" } });
    await act(async () => { resolveSubmit(Response.json({ ...data, attempts: [first], status: { ...data.status, submittedAt: first.submittedAt } })); });
    expect(input).toHaveValue("第二次报告");
    expect(screen.getByRole("status")).toHaveTextContent("有未提交的修改");
    expect(screen.getByRole("button", { name: "更新提交" })).toBeEnabled();
  });

  it("opens the student's own submitted file after the personal deadline and omits unpublished feedback", async () => {
    const data = example();
    data.status = { ...data.status, canSubmit: false, submittedAt: first.submittedAt, dueAt: "2026-12-01T11:00:00Z", extended: true, expired: true };
    data.activity.config.fields = [{ id: "report", label: "报告", type: "file", required: true, maxFiles: 1, maxMiB: 10, extensions: ["pdf"] }];
    data.attempts = [{ ...first, answers: { report: ["file-a"] }, files: [{ id: "file-a", name: "最终报告.pdf", mimeType: "application/pdf", size: 100, status: "ready" }],
      grade: { version: 1, comment: "草稿评语", score: 70, publishedAt: null } }];
    render(<StudentAssignmentPage initial={data} />);
    expect(screen.getByText(/个人延期至/)).toHaveTextContent("19:00");
    expect(screen.queryByText("草稿评语")).toBeNull();
    expect(screen.queryByRole("button", { name: "更新提交" })).toBeNull();
    expect(screen.getByRole("link", { name: "下载 最终报告.pdf" })).toHaveAttribute("href", "/api/platform/assignment-files/file-a?role=student&download=1");
    fireEvent.click(screen.getByRole("button", { name: "预览 最终报告.pdf" }));
    expect(await screen.findByText("在线预览内容")).toBeVisible();
  });

  it("shows the submitted answers first when a replacement draft misses the deadline", () => {
    const data = example();
    data.status = { ...data.status, canSubmit: false, expired: true, submittedAt: first.submittedAt, hasDraft: true };
    data.attempts = [first];
    data.draft = { answers: { report: "修订草稿" }, version: 3, files: [] };
    render(<StudentAssignmentPage initial={data} />);
    expect(screen.getByText("第一次报告")).toBeVisible();
    expect(screen.getByText("修订草稿")).not.toBeVisible();
    fireEvent.click(screen.getByText(/未提交的草稿 · 不计入提交记录/));
    expect(screen.getByText("修订草稿")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "更新提交" })).toBeNull();
  });

  it("validates the entire batch before upload", () => {
    const valid = new File(["valid"], "a.PPTX");
    expect(validateFiles([valid], 1, 1, ["pptx"])).toBe("");
    expect(validateFiles([valid, valid], 1, 1, ["pptx"])).toContain("最多");
    expect(validateFiles([valid], 1, 1, ["pdf"])).toContain("格式");
    expect(validateFiles([new File([], "空.pdf")], 1, 1, ["pdf"])).toContain("空文件");
    expect(validateFiles([new File([new Uint8Array(1048577)], "大.pdf")], 1, 1, ["pdf"])).toContain("超过");
  });
});
