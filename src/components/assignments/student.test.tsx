import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignment, StudentAssignmentAction } from "@/lib/assignments/contract";
import { StudentAssignmentPage } from "./student";
import { validateFiles } from "./upload";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/platform/student-shell", () => ({
  StudentShell: ({ children, backHref }: { children: React.ReactNode; backHref: string }) =>
    <><a href={backHref}>返回课程</a>{children}</>, studentPrimary: "",
}));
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
afterEach(() => { cleanup(); push.mockClear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("课堂作业收交", () => {
  it("waits for both the pending ACK and the newest edit before returning to the course", async () => {
    vi.useFakeTimers();
    const data = example();
    const writes: StudentAssignmentAction[] = [];
    let accept!: () => void;
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      writes.push(request);
      return new Promise<Response>(resolve => {
        accept = () => resolve(Response.json({ ...data, lastRequestId: request.requestId,
          draft: { answers: request.answers, version: request.draftVersion + 1, files: [] } }));
      });
    }));
    render(<StudentAssignmentPage initial={data} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "初稿" } });
    await act(() => vi.advanceTimersByTimeAsync(810));
    fireEvent.change(input, { target: { value: "修改稿" } });
    expect(fireEvent.click(screen.getByRole("link", { name: "返回课程" }))).toBe(false);
    expect(writes).toHaveLength(1);
    await act(async () => { accept(); });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(writes[1]).toMatchObject({ action: "draft", draftVersion: 1, answers: { report: "修改稿" } });
    expect(push).not.toHaveBeenCalled();
    await act(async () => { accept(); });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(push).toHaveBeenCalledExactlyOnceWith("/student/courses/class");
    expect(writes).toHaveLength(2);
  });

  it("blocks an immediate exit after a save failure and only discards by explicit choice", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("连接中断")));
    render(<StudentAssignmentPage initial={example()} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "保留本地修改" } });
    const back = screen.getByRole("link", { name: "返回课程" });
    expect(fireEvent.click(back)).toBe(false);
    expect(await screen.findByRole("alert")).toHaveTextContent("连接中断");
    expect(input).toHaveValue("保留本地修改");
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "留在本页" }));
    expect(screen.queryByRole("group", { name: "离开作业" })).toBeNull();
    expect(fireEvent.click(back)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "放弃本页修改并离开" }));
    expect(push).toHaveBeenCalledExactlyOnceWith("/student/courses/class");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recovers a lost draft ACK with the original identity before saving newer edits", async () => {
    vi.useFakeTimers();
    const data = example();
    const writes: StudentAssignmentAction[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      if (writes.length === 1) throw new TypeError("回执丢失");
      return Response.json({ ...data, lastRequestId: body.requestId, status: { ...data.status, hasDraft: true },
        draft: { answers: body.answers, files: [], version: body.draftVersion + 1 } });
    }));
    render(<StudentAssignmentPage initial={data} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "第一稿" } });
    await act(() => vi.advanceTimersByTimeAsync(810));
    fireEvent.change(input, { target: { value: "第二稿" } });
    await act(() => vi.advanceTimersByTimeAsync(810));
    expect(writes).toHaveLength(3);
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[2]).toMatchObject({ action: "draft", draftVersion: 1, answers: { report: "第二稿" } });
    expect(writes[2].requestId).not.toBe(writes[0].requestId);
    expect(screen.getByRole("status")).toHaveTextContent("草稿已保存");
  });

  it("keeps both copies on a real conflict until the student chooses a baseline", async () => {
    vi.useFakeTimers();
    const data = example();
    const remote = { ...data, draft: { answers: { report: "另一页" }, files: [], version: 2 } };
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ code: "VERSION_CONFLICT" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(remote)).mockResolvedValueOnce(Response.json({ ...remote, draft: { ...remote.draft, version: 3, answers: { report: "本页" } } }));
    vi.stubGlobal("fetch", fetcher);
    render(<StudentAssignmentPage initial={data} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "本页" } });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(input).toHaveValue("本页");
    expect(screen.getByText("另一页")).toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fireEvent.click(screen.getByRole("link", { name: "返回课程" }))).toBe(false);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "用本页内容保存新草稿" }));
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(push).not.toHaveBeenCalled();
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ action: "draft", draftVersion: 2, answers: { report: "本页" } });
  });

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
