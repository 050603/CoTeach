import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Dialog } from "radix-ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAYBACK_MODAL_BLOCK_EVENT } from "@/lib/openmaic/playback/activity-events";

const policy = vi.hoisted(() => ({ issue: null as { kind: "phone" } | { kind: "zoom"; percent: number } | null }));
vi.mock("@/lib/browser/learning-display-policy", () => ({ getLearningDisplayIssue: () => policy.issue }));
import { isStudentLearningPath, LearningDisplayGuard } from "./learning-display-guard";

beforeEach(() => {
  policy.issue = null;
  window.sessionStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => window.setTimeout(() => callback(0), 0));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => window.clearTimeout(id));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
function measure() { act(() => { vi.advanceTimersByTime(1); }); }

describe("learning display interruption", () => {
  it("keeps later teacher video updates paused while the display reminder remains open", () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const view = render(<LearningDisplayGuard><video aria-label="教师视频" /></LearningDisplayGuard>);
    measure();
    const video = screen.getByLabelText("教师视频");
    policy.issue = { kind: "zoom", percent: 125 };
    fireEvent.resize(window); measure();
    pause.mockClear();
    fireEvent.play(video);
    expect(pause).toHaveBeenCalledOnce();
    policy.issue = null;
    fireEvent.click(screen.getByRole("button", { name: "已调整，重新检测" }));
    pause.mockClear();
    fireEvent.play(video);
    expect(pause).not.toHaveBeenCalled();
    view.unmount();
  });
  it("shows a phone recommendation before entering and lets the student close it to learn", () => {
    policy.issue = { kind: "phone" };
    const mounted = vi.fn();
    function Classroom() { mounted(); return <p>真实课堂</p>; }
    render(<LearningDisplayGuard><Classroom /></LearningDisplayGuard>);
    expect(mounted).not.toHaveBeenCalled();
    measure();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("建议使用电脑或平板学习");
    expect(screen.queryByText("真实课堂")).toBeNull();
    expect(mounted).not.toHaveBeenCalled();
    expect(document.body).toHaveAttribute("data-scroll-locked");
    expect(screen.getByRole("link", { name: "返回我的课程" })).toHaveAttribute("href", "/student?all=1");
    fireEvent.click(screen.getByRole("button", { name: "关闭提醒，继续学习" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("真实课堂")).toBeVisible();
    expect(screen.getByText("真实课堂").closest("[inert]")).toBeNull();
    expect(mounted).toHaveBeenCalled();
    fireEvent.resize(window); fireEvent.focus(window); measure();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a live draft mounted while zoom blocks interaction, then restores it without autoplay", () => {
    let mounts = 0;
    const events: unknown[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent).detail);
    window.addEventListener(PLAYBACK_MODAL_BLOCK_EVENT, listener);
    function Draft() {
      const [value, setValue] = useState(() => { mounts++; return "原草稿"; });
      return <input aria-label="草稿" value={value} onChange={event => setValue(event.target.value)} />;
    }
    render(<LearningDisplayGuard><Draft /></LearningDisplayGuard>);
    measure();
    fireEvent.change(screen.getByLabelText("草稿"), { target: { value: "学生正在写的内容" } });
    policy.issue = { kind: "zoom", percent: 125 };
    fireEvent.resize(window); measure();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("建议将浏览器缩放恢复到 100%");
    expect(screen.getByLabelText("草稿")).toHaveValue("学生正在写的内容");
    expect(screen.getByLabelText("草稿").closest("[inert]")).not.toBeNull();
    expect(events).toContainEqual({ blocked: true, source: "learning-display", restorePlayback: false });
    policy.issue = null;
    fireEvent.click(screen.getByRole("button", { name: "已调整，重新检测" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("草稿")).toHaveValue("学生正在写的内容");
    expect(screen.getByLabelText("草稿").closest("[inert]")).toBeNull();
    expect(mounts).toBe(1);
    expect(events.at(-1)).toEqual({ blocked: false, source: "learning-display", restorePlayback: false });
    expect(document.body.style.overflow).toBe("");
    window.removeEventListener(PLAYBACK_MODAL_BLOCK_EVENT, listener);
  });

  it("lets Escape dismiss the reminder even if retry still detects the same zoom", () => {
    policy.issue = { kind: "zoom", percent: 90 };
    render(<LearningDisplayGuard>课堂</LearningDisplayGuard>); measure();
    const retry = screen.getByRole("button", { name: "已调整，重新检测" });
    fireEvent.click(retry);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    const back = screen.getByRole("link", { name: "返回我的课程" });
    back.focus(); fireEvent.keyDown(back, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("课堂").closest("[inert]")).toBeNull();
  });

  it.each(["phone", "zoom"] as const)("remembers a dismissed %s reminder after remount in the same tab", kind => {
    policy.issue = kind === "phone" ? { kind } : { kind, percent: 125 };
    const first = render(<LearningDisplayGuard>第一间课堂</LearningDisplayGuard>); measure();
    fireEvent.click(screen.getByRole("button", { name: "关闭提醒，继续学习" }));
    first.unmount();
    render(<LearningDisplayGuard>第二间课堂</LearningDisplayGuard>); measure();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("第二间课堂").closest("[inert]")).toBeNull();
  });

  it("dismisses zoom without replacing a draft or automatically resuming playback", () => {
    const listener = vi.fn();
    window.addEventListener(PLAYBACK_MODAL_BLOCK_EVENT, listener);
    render(<LearningDisplayGuard><input aria-label="草稿" defaultValue="" /></LearningDisplayGuard>); measure();
    const input = screen.getByLabelText("草稿");
    fireEvent.change(input, { target: { value: "编辑中的草稿" } });
    policy.issue = { kind: "zoom", percent: 125 };
    fireEvent.resize(window); measure();
    fireEvent.click(screen.getByRole("button", { name: "关闭提醒，继续学习" }));
    expect(screen.getByLabelText("草稿")).toBe(input);
    expect(input).toHaveValue("编辑中的草稿");
    expect(input.closest("[inert]")).toBeNull();
    expect((listener.mock.calls.at(-1)![0] as CustomEvent).detail).toEqual({ blocked: false, source: "learning-display", restorePlayback: false });
    policy.issue = { kind: "zoom", percent: 80 };
    fireEvent.resize(window); measure();
    expect(screen.queryByRole("dialog")).toBeNull();
    window.removeEventListener(PLAYBACK_MODAL_BLOCK_EVENT, listener);
  });

  it("keeps the close choice for subsequent measurements when session storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    policy.issue = { kind: "phone" };
    render(<LearningDisplayGuard>课堂</LearningDisplayGuard>); measure();
    fireEvent.click(screen.getByRole("button", { name: "关闭提醒，继续学习" }));
    fireEvent.resize(window); measure();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("课堂")).toBeVisible();
  });

  it("only suppresses the dismissed kind and ignores malformed stored preferences", () => {
    window.sessionStorage.setItem("openpbl.learning-display.dismissed.v1", "broken json");
    policy.issue = { kind: "phone" };
    render(<LearningDisplayGuard>课堂</LearningDisplayGuard>); measure();
    fireEvent.click(screen.getByRole("button", { name: "关闭提醒，继续学习" }));
    policy.issue = { kind: "zoom", percent: 125 };
    fireEvent.resize(window); measure();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("建议将浏览器缩放恢复到 100%");
  });

  it("takes modal focus above an already open Radix portal and restores that dialog after correction", () => {
    render(<LearningDisplayGuard><Dialog.Root open><Dialog.Portal><Dialog.Content aria-describedby={undefined}><Dialog.Title>已打开的课程工具</Dialog.Title><button type="button">原弹窗操作</button></Dialog.Content></Dialog.Portal></Dialog.Root></LearningDisplayGuard>);
    measure();
    const original = screen.getByRole("button", { name: "原弹窗操作" });
    original.focus();
    policy.issue = { kind: "zoom", percent: 125 };
    fireEvent.resize(window); measure();
    const top = screen.getByRole("dialog", { name: "建议将浏览器缩放恢复到 100%" });
    expect(top).toHaveFocus();
    const retry = screen.getByRole("button", { name: "已调整，重新检测" });
    retry.focus();
    expect(retry).toHaveFocus();
    expect(top.style.pointerEvents).toBe("auto");
    fireEvent.click(screen.getByRole("button", { name: "关闭提醒，继续学习" }));
    expect(screen.queryByRole("dialog", { name: "建议将浏览器缩放恢复到 100%" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "已打开的课程工具" })).toBeInTheDocument();
  });
});

describe("learning-only coverage", () => {
  it.each(["/student/classroom/example", "/student/ai-learning/example", "/student/ai-collaboration/example", "/student/activities/activity", "/student/activities/activity/assessments/one/pretest", "/student/micro-lesson/one", "/student/participations/one"])("checks %s", path => {
    expect(isStudentLearningPath(path)).toBe(true);
  });
  it.each(["/student", "/student/register", "/student/login", "/student/profile", "/student/courses/example", "/teacher/teach/example/classroom"])("leaves browsing and teachers available: %s", path => {
    expect(isStudentLearningPath(path)).toBe(false);
  });
});
