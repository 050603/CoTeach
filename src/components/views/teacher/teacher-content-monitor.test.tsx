import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import type { ContentMonitorEvent } from "@/lib/project-practice/content-monitor-contract";
import { TeacherContentMonitor } from "./teacher-content-monitor";

const fetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/browser/bounded-fetch", () => ({ boundedFetch: fetch }));
vi.mock("@/components/teacher/document-content-monitor-setting", () => ({ DocumentContentMonitorSetting: () => <div>本场课堂设置</div> }));
vi.mock("@/components/classroom/teacher-operation-details", () => ({ teacherOperationStyles: {},
  TeacherOperationDrawer: ({ open, children, title }: { open: boolean; children: ReactNode; title: string }) => open ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));
const event: ContentMonitorEvent = {
  id: "event-1", studentId: "student-1", studentName: "小明", createdAt: "2026-10-25T02:00:00Z", pastedCharacters: 460,
  excerpt: "可核实的作品核心结论", requirementQuote: "结合实际数据分析", reason: "这段内容包含直接回答任务的完整结论", status: "pending",
  studentSource: "own-draft", studentExplanation: "这是我离线完成的草稿", contentState: "unknown", history: [],
};
const course = createPblTemplateCourse("instance");
const response = (events = [event], extra: Record<string, unknown> = {}) => Response.json({ events, pendingCount: events.filter(item => item.status === "pending").length, ...extra });

describe("teacher content monitoring", () => {
  beforeEach(() => { fetch.mockReset(); fetch.mockImplementation(async () => response()); });
  afterEach(() => vi.useRealTimers());

  it("reads historical reminders even when the classroom switch is off and exposes evidence only on demand", async () => {
    render(<TeacherContentMonitor course={course} />);
    await screen.findByRole("button", { name: "外部内容提醒（1 待核实）" });
    expect(screen.queryByText(event.excerpt)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "外部内容提醒（1 待核实）" }));
    expect(await screen.findByText(event.excerpt)).toBeTruthy();
    expect(screen.getByText(/这是我离线完成的草稿/)).toBeTruthy();
    expect(screen.getByText(/尚未核对保存稿/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/api/project-practice/content-monitor/events?courseId=instance", expect.objectContaining({ headers: { "X-OpenPBL-Role": "teacher" } }));
  });

  it("saves a teacher dismissal with its explanation and refreshes the durable record", async () => {
    let current = event;
    fetch.mockImplementation(async (_url: string, options: RequestInit) => {
      if (options.method === "PATCH") { current = { ...event, status: "dismissed" }; return Response.json({ event: current }); }
      return response([current]);
    });
    render(<TeacherContentMonitor course={course} />);
    fireEvent.click(await screen.findByRole("button", { name: "外部内容提醒（1 待核实）" }));
    fireEvent.change(screen.getByRole("textbox", { name: "核实备注（可选）" }), { target: { value: "已查看离线草稿，来源解释合理" } });
    fireEvent.click(screen.getByRole("button", { name: "排除这条提醒" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/project-practice/content-monitor/events/event-1", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ courseId: "instance", action: "review", status: "dismissed", note: "已查看离线草稿，来源解释合理" }),
    })));
    await screen.findByText("当前筛选下暂无提醒记录。");
    fireEvent.change(screen.getByRole("combobox", { name: "核实状态" }), { target: { value: "all" } });
    expect(screen.getByRole("heading", { name: "小明 · 已排除" })).toBeTruthy();
  });

  it("keeps the review note when saving fails", async () => {
    fetch.mockImplementation(async (_url: string, options: RequestInit) => options.method === "PATCH" ? Response.json({ message: "保存失败" }, { status: 503 }) : response());
    render(<TeacherContentMonitor course={course} />);
    fireEvent.click(await screen.findByRole("button", { name: "外部内容提醒（1 待核实）" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "需要保留的核实备注" } });
    fireEvent.click(screen.getByRole("button", { name: "标记已核实" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    expect(screen.getByRole("textbox")).toHaveValue("需要保留的核实备注");
  });

  it("does not present a failed read as zero reminders", async () => {
    fetch.mockImplementation(async () => Response.json({ message: "服务暂时不可用" }, { status: 503 }));
    render(<TeacherContentMonitor course={course} />);
    fireEvent.click(await screen.findByRole("button", { name: "外部内容提醒 · 同步失败" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("服务暂时不可用");
    expect(screen.queryByText("当前筛选下暂无提醒记录。")).toBeNull();
  });

  it("loads later pages while preserving the first page", async () => {
    fetch.mockImplementation(async (url: string) => url.includes("cursor=")
      ? response([{ ...event, id: "event-2", studentName: "小红", studentId: "student-2" }])
      : response([event], { pendingCount: 2, nextCursor: "next-page" }));
    render(<TeacherContentMonitor course={course} />);
    fireEvent.click(await screen.findByRole("button", { name: "外部内容提醒（2 待核实）" }));
    fireEvent.click(await screen.findByRole("button", { name: "加载更多记录" }));
    expect(await screen.findByRole("heading", { name: "小红 · 待核实" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "小明 · 待核实" })).toBeTruthy();
  });

  it("recovers new reminders through its polling fallback", async () => {
    vi.useFakeTimers();
    fetch.mockImplementation(async () => response([]));
    render(<TeacherContentMonitor course={course} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    fetch.mockImplementation(async () => response());
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(screen.getByRole("button", { name: "外部内容提醒（1 待核实）" })).toBeTruthy();
  });
});
