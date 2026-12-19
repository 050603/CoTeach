import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssignmentEdit, AssignmentInfo } from "@/lib/assignments/contract";
import { newAssignmentTarget } from "@/lib/assignments/editor-target";
import { AssignmentEditor } from "./editor";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/components/platform/teacher-shell", () => ({
  TeacherPlatformPage: ({ children }: { children: React.ReactNode }) => children, TeacherPlatformHeader: () => null,
}));
vi.mock("./viewer", () => ({ AssignmentFileViewer: () => null }));

type Request = { url: string; body: AssignmentEdit & { version?: number; type?: string } };
function backend(activity?: AssignmentInfo) {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "PATCH" || options?.method === "POST") {
      requests.push({ url, body: JSON.parse(String(options.body)) });
      return Response.json({ activity: { id: "task", version: requests.length } });
    }
    return Response.json(activity ? { activity, students: [] } : {
      offering: { name: "设计思维", status: "open", chapters: [{ id: "chapter", title: "发现问题" }] },
    });
  }));
  return requests;
}

afterEach(() => { cleanup(); replace.mockClear(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

describe("作业配置", () => {
  it("renders server-provided settings immediately without requesting the board again", () => {
    backend();
    const initial = { ...newAssignmentTarget("course", "chapter", "教学班", "第 1 章", "open"), id: "task", version: 3, title: "课前阅读" };
    render(<AssignmentEditor initial={initial} activityId="task" />);
    expect(screen.getByLabelText("作业标题")).toHaveValue("课前阅读");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a live preview outside the editor form on a wide desktop", async () => {
    backend();
    const match = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({ ...match(query), matches: query === "(min-width: 1280px)" }));
    render(<AssignmentEditor offeringId="course" chapterId="chapter" />);
    const preview = await screen.findByRole("complementary", { name: "学生视角预览" });
    expect(preview.closest("form")).toBeNull();
    expect(screen.queryByRole("button", { name: "学生视角预览" })).toBeNull();
    fireEvent.change(screen.getByLabelText("作业标题"), { target: { value: "园区观察" } });
    expect(within(preview).getByRole("heading", { name: "园区观察" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("最多上传（个）"), { target: { value: "4" } });
    expect(within(preview).getByText(/最多 4 个/)).toBeVisible();
  });

  it("inserts naming fields at the selection, rejects unsafe templates and restores the default", async () => {
    const requests = backend();
    render(<AssignmentEditor offeringId="course" chapterId="chapter" />);
    fireEvent.change(await screen.findByLabelText("作业标题"), { target: { value: "调研" } });
    const input = screen.getByLabelText("导出文件名") as HTMLInputElement;
    input.select();
    fireEvent.click(screen.getByRole("button", { name: "插入姓名" }));
    expect(input).toHaveValue("{姓名}");
    expect(screen.getByText(/张同学\.ppt/)).toBeVisible();
    fireEvent.change(input, { target: { value: "{姓名}/{作业名称}" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(screen.getByRole("alert")).toHaveTextContent("分隔符");
    expect(requests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(screen.getByText(/20260001_张同学_调研\.ppt/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.config.exportNameTemplate).toBe("{学号}_{姓名}_{作业名称}");
  });

  it("publishes file limits and the Beijing schedule to the chosen chapter, and previews without submitting", async () => {
    const requests = backend();
    render(<AssignmentEditor offeringId="course" chapterId="chapter" />);
    fireEvent.change(await screen.findByLabelText("作业标题"), { target: { value: "观察报告" } });
    fireEvent.change(screen.getByLabelText("开放时间"), { target: { value: "2026-12-11T08:00" } });
    fireEvent.change(screen.getByLabelText("截止时间"), { target: { value: "2026-12-11T09:30" } });
    fireEvent.change(screen.getByLabelText("最多上传（个）"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("单个文件上限（MiB）"), { target: { value: "90" } });
    fireEvent.click(screen.getByLabelText("PNG"));
    fireEvent.click(screen.getByRole("button", { name: "学生视角预览" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/最多 3 个，每个不超过 90 MiB/)).toHaveTextContent("PNG");
    expect(within(dialog).getByRole("button", { name: "选择文件" })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(requests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "按设置时间发布" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/teacher/assignments/task"));
    expect(requests[0]).toMatchObject({
      url: "/api/platform/offerings/course/chapters/chapter/activities",
      body: { title: "观察报告", isOpen: true, type: "Assignment", opensAt: "2026-12-11T00:00:00.000Z", config: {
        dueAt: "2026-12-11T01:30:00.000Z", schemaVersion: 2, maxScore: 100,
        fields: [{ type: "file", maxFiles: 3, maxMiB: 90, extensions: expect.arrayContaining(["png"]) }],
      } },
    });
  });

  it("rejects invalid windows and duplicate choices, and saves a private draft with the corrected fields in order", async () => {
    const requests = backend();
    render(<AssignmentEditor offeringId="course" chapterId="chapter" />);
    fireEvent.change(await screen.findByLabelText("作业标题"), { target: { value: "调研提纲" } });
    fireEvent.change(screen.getByLabelText("开放时间"), { target: { value: "2026-12-11T08:00" } });
    fireEvent.change(screen.getByLabelText("截止时间"), { target: { value: "2026-12-11T06:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(screen.getByRole("alert")).toHaveTextContent("截止时间应晚于开放时间");
    fireEvent.change(screen.getByLabelText("截止时间"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "文字作业" }));
    fireEvent.click(await screen.findByRole("button", { name: "替换字段" }));
    fireEvent.click(screen.getByRole("button", { name: "添加字段" }));
    const second = within(screen.getByRole("region", { name: "第 2 项" }));
    fireEvent.change(second.getByLabelText("名称"), { target: { value: "调研方式" } });
    fireEvent.change(second.getByRole("combobox"), { target: { value: "multiple" } });
    fireEvent.change(second.getByLabelText("选项（每行一个）"), { target: { value: "访谈\n访谈" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(screen.getByRole("alert")).toHaveTextContent("不同的选项");
    expect(requests).toHaveLength(0);
    fireEvent.change(second.getByLabelText("选项（每行一个）"), { target: { value: "访谈\n 问卷 " } });
    fireEvent.click(second.getByRole("button", { name: /上移/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body).toMatchObject({ isOpen: false, config: {
      fields: [{ type: "multiple", label: "调研方式", options: ["访谈", "问卷"] }, { type: "long", label: "作业内容" }],
    } });
  });

  it("keeps a private draft in the editor, updates it in place and only opens the board on publication", async () => {
    const requests = backend();
    render(<AssignmentEditor offeringId="course" chapterId="chapter" />);
    const title = await screen.findByLabelText("作业标题");
    const save = screen.getByRole("button", { name: "保存草稿" });
    fireEvent.change(title, { target: { value: "调研" } });
    fireEvent.click(save);
    expect(save).toBeDisabled();
    expect(save).toHaveTextContent("保存中");
    expect(await screen.findByText("草稿已保存，未向学生开放")).toBeVisible();
    expect(window.location.pathname).toBe("/teacher/assignments/task/edit");
    expect(replace).not.toHaveBeenCalled();

    fireEvent.change(title, { target: { value: "调研提纲" } });
    expect(screen.queryByText(/草稿已保存/)).toBeNull();
    fireEvent.click(save);
    expect(await screen.findByText(/草稿已保存/)).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "发布作业" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/teacher/assignments/task"));
    expect(requests).toMatchObject([
      { url: "/api/platform/offerings/course/chapters/chapter/activities", body: { isOpen: false, title: "调研" } },
      { url: "/api/platform/activities/task/manage", body: { version: 1, isOpen: false, title: "调研提纲" } },
      { url: "/api/platform/activities/task/manage", body: { version: 2, isOpen: true, title: "调研提纲" } },
    ]);
  });

  it("keeps unsaved changes and the last confirmed version when a draft update fails", async () => {
    const requests = backend();
    render(<AssignmentEditor offeringId="course" chapterId="chapter" />);
    const title = await screen.findByLabelText("作业标题");
    const save = screen.getByRole("button", { name: "保存草稿" });
    fireEvent.change(title, { target: { value: "调研" } });
    fireEvent.click(save);
    await screen.findByText(/草稿已保存/);
    fireEvent.change(title, { target: { value: "补充调研" } });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: "作业已被其他操作更新" }, { status: 409 }));
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("作业已被其他操作更新");
    expect(screen.queryByText(/草稿已保存/)).toBeNull();
    expect(title).toHaveValue("补充调研");
    fireEvent.click(save);
    await screen.findByText(/草稿已保存/);
    expect(requests[1]).toMatchObject({ url: "/api/platform/activities/task/manage", body: { version: 1, isOpen: false } });
    expect(replace).not.toHaveBeenCalled();
  });

  it("only lets teachers expand saved upload limits after submissions, even with group toggles", async () => {
    const requests = backend();
    const target = { ...newAssignmentTarget("course", "chapter", "教学班", "汇报", "open"), id: "task", version: 7, title: "汇报", locked: true };
    target.config.fields[0] = { ...target.config.fields[0], extensions: ["pptx"], maxFiles: 2 };
    render(<AssignmentEditor initial={target} activityId="task" />);
    const count = screen.getByLabelText("最多上传（个）");
    expect(count).toBeEnabled();
    expect(count).toHaveAttribute("min", "2");
    expect(screen.getByLabelText("单个文件上限（MiB）")).toBeDisabled();
    expect(screen.getByLabelText("必填")).toBeDisabled();
    expect(screen.getByLabelText("名称")).toBeDisabled();
    expect(screen.getByLabelText("PPTX")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "添加字段" })).toBeNull();
    fireEvent.change(count, { target: { value: "1" } });
    expect(count).toBeInvalid();
    fireEvent.change(count, { target: { value: "3" } });
    fireEvent.click(screen.getByText("全选文档"));
    fireEvent.click(screen.getByText("取消全选文档"));
    expect(screen.getByLabelText("PPTX")).toBeChecked();
    expect(screen.getByLabelText("PDF")).not.toBeChecked();
    fireEvent.click(screen.getByLabelText("PDF"));
    fireEvent.click(screen.getByText("全选视频"));
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].body.config.fields).toEqual([{ ...target.config.fields[0], maxFiles: 3, extensions: ["pptx", "pdf", "mp4", "mov", "webm"] }]);
  });

  it("keeps file allowances read-only in archived classes", () => {
    const initial = { ...newAssignmentTarget("course", "chapter", "教学班", "汇报", "archived"), id: "task", locked: true };
    render(<AssignmentEditor initial={initial} activityId="task" />);
    expect(screen.getByLabelText("最多上传（个）")).toBeDisabled();
    expect(screen.getByLabelText("MP4")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "保存设置" })).toBeNull();
  });

  it("locks submitted rules but still lets teachers change the deadline with optimistic concurrency", async () => {
    const activity: AssignmentInfo = {
      id: "task", title: "观察报告", description: "观察社区", offeringId: "course", offeringName: "设计思维", chapterId: "chapter", chapterTitle: "发现问题",
      version: 7, locked: true, readOnly: false, isOpen: true, opensAt: "2026-12-01T08:30:00Z", files: [],
      config: { schemaVersion: 2, maxScore: 100, dueAt: null, materials: [], fields: [{ id: "answer", type: "long", required: true, label: "作业内容", maxLength: 30000 }] },
    };
    const requests = backend(activity);
    render(<AssignmentEditor activityId="task" />);
    expect(await screen.findByLabelText("作业满分")).toBeDisabled();
    expect(fetch).toHaveBeenCalledWith("/api/platform/activities/task/assignment?view=settings", expect.objectContaining({ method: "GET" }));
    expect(screen.getByLabelText("名称")).toBeDisabled();
    expect(screen.getByLabelText("开放时间")).toHaveValue("2026-12-01T16:30");
    fireEvent.change(screen.getByLabelText("截止时间"), { target: { value: "2026-12-18T20:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ url: "/api/platform/activities/task/manage", body: { version: 7, isOpen: true,
      config: { ...activity.config, dueAt: "2026-12-18T12:00:00.000Z" } } });
  });
});
