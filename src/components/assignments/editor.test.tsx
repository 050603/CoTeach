import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssignmentEdit, AssignmentInfo } from "@/lib/assignments/contract";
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
      return Response.json({ activity: { id: "task" } });
    }
    return Response.json(activity ? { activity, students: [] } : {
      offering: { name: "设计思维", status: "open", chapters: [{ id: "chapter", title: "发现问题" }] },
    });
  }));
  return requests;
}

afterEach(() => { cleanup(); replace.mockClear(); vi.unstubAllGlobals(); });

describe("作业配置", () => {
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

  it("locks submitted rules but still lets teachers change the deadline with optimistic concurrency", async () => {
    const activity: AssignmentInfo = {
      id: "task", title: "观察报告", description: "观察社区", offeringId: "course", offeringName: "设计思维", chapterId: "chapter", chapterTitle: "发现问题",
      version: 7, locked: true, readOnly: false, isOpen: true, opensAt: "2026-12-01T08:30:00Z", files: [],
      config: { schemaVersion: 2, maxScore: 100, dueAt: null, materials: [], fields: [{ id: "answer", type: "long", required: true, label: "作业内容", maxLength: 30000 }] },
    };
    const requests = backend(activity);
    render(<AssignmentEditor activityId="task" />);
    expect(await screen.findByLabelText("作业满分")).toBeDisabled();
    expect(screen.getByLabelText("名称")).toBeDisabled();
    expect(screen.getByLabelText("开放时间")).toHaveValue("2026-12-01T16:30");
    fireEvent.change(screen.getByLabelText("截止时间"), { target: { value: "2026-12-18T20:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ url: "/api/platform/activities/task/manage", body: { version: 7, isOpen: true,
      config: { ...activity.config, dueAt: "2026-12-18T12:00:00.000Z" } } });
  });
});
