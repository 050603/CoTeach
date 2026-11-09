import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEARNING_INTRODUCTION_STORAGE_PREFIX, LearningIntroduction, LearningIntroductionButton } from "./learning-introduction";
import { readPlaybackModalBlock } from "@/lib/openmaic/playback/activity-events";

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });
const key = (id: string) => `${LEARNING_INTRODUCTION_STORAGE_PREFIX}:${id}`;

describe("learning introduction", () => {
  it("automatically presents real operation videos without headings, tabs or practice tasks", async () => {
    const mounted = vi.fn();
    function Lesson() { useEffect(mounted, []); return <p>正式课堂</p>; }
    render(<LearningIntroduction studentId="first" enabled><Lesson /></LearningIntroduction>);
    const dialog = await screen.findByRole("dialog", { name: "课堂功能演示" });
    expect(mounted).not.toHaveBeenCalled();
    expect(dialog.querySelector("iframe, input, textarea, [contenteditable=true], nav, ol")).toBeNull();
    expect(screen.queryByText("轻松开始课堂学习")).toBeNull();
    const video = dialog.querySelector("video")!;
    expect(video).toHaveAttribute("src", "/learning-introduction/question.mp4");
    expect(video).toHaveAttribute("autoplay");
    expect(video).toHaveAttribute("playsinline");
    expect(video.muted).toBe(true);
    // No practice or completion action is required before entering the lesson.
    fireEvent.click(screen.getByRole("button", { name: "关闭学习说明" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("正式课堂")).toBeInTheDocument();
    expect(mounted).toHaveBeenCalledOnce();
    expect(localStorage.getItem(key("first"))).toBe("seen");
  });

  it("closes immediately and remembers the choice for this student without affecting another student", async () => {
    const view = render(<LearningIntroduction studentId="dismissed" enabled>课堂正文</LearningIntroduction>);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "关闭学习说明" }));
    expect(screen.getByText("课堂正文")).toBeInTheDocument();
    view.unmount();
    const next = render(<LearningIntroduction studentId="dismissed" enabled>课堂正文</LearningIntroduction>);
    await screen.findByText("课堂正文");
    expect(screen.queryByRole("dialog")).toBeNull();
    next.rerender(<LearningIntroduction studentId="different" enabled>另一账号课堂</LearningIntroduction>);
    await screen.findByRole("dialog");
    expect(localStorage.getItem(key("different"))).toBeNull();
  });

  it("automatically follows the three demonstrations and allows pausing or skipping", async () => {
    render(<LearningIntroduction studentId="videos" enabled>课堂</LearningIntroduction>);
    const dialog = await screen.findByRole("dialog");
    fireEvent.ended(dialog.querySelector("video")!);
    const reference = dialog.querySelector("video")!;
    expect(reference).toHaveAttribute("src", "/learning-introduction/reference.mp4");
    expect(dialog.querySelector("[data-learning-caption]")).toHaveTextContent("点击“引用页面内容”");
    reference.currentTime = 1.8;
    fireEvent.timeUpdate(reference);
    expect(dialog.querySelector("[data-learning-caption]")).toHaveTextContent("选中材料，完成选择");
    fireEvent.click(screen.getByRole("button", { name: "暂停演示" }));
    fireEvent.pause(reference);
    expect(screen.getByRole("button", { name: "播放演示" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一页介绍" }));
    const member = dialog.querySelector("video")!;
    expect(member).toHaveAttribute("src", "/learning-introduction/collaboration.mp4");
    expect(member).not.toHaveAttribute("autoplay");
    fireEvent.click(screen.getByRole("button", { name: "播放演示" }));
    fireEvent.play(member);
    expect(member).toHaveAttribute("autoplay");
    fireEvent.ended(member);
    expect(dialog.querySelector("video")).toHaveAttribute("src", "/learning-introduction/question.mp4");
  });

  it("jumps through three page indicators and supports previous/next and arrow keys", async () => {
    render(<LearningIntroduction studentId="pages" enabled>课堂</LearningIntroduction>);
    const dialog = await screen.findByRole("dialog");
    const third = screen.getByRole("button", { name: "第 3 页：AI 组员协作" });
    fireEvent.click(third);
    expect(third).toHaveAttribute("aria-current", "step");
    expect(dialog.querySelector("video")).toHaveAttribute("src", "/learning-introduction/collaboration.mp4");
    fireEvent.click(screen.getByRole("button", { name: "上一页介绍" }));
    expect(screen.getByRole("button", { name: "第 2 页：选中材料提问" })).toHaveAttribute("aria-current", "step");
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(dialog.querySelector("video")).toHaveAttribute("src", "/learning-introduction/question.mp4");
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(dialog.querySelector("video")).toHaveAttribute("src", "/learning-introduction/reference.mp4");
    fireEvent.click(screen.getByRole("button", { name: "第 1 页：随课答疑" }));
    fireEvent.click(screen.getByRole("button", { name: "上一页介绍" }));
    expect(third).toHaveAttribute("aria-current", "step");
  });

  it("respects reduced motion while keeping the real first frame and a play control available", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    render(<LearningIntroduction studentId="reduced" enabled>课堂</LearningIntroduction>);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector("video")).not.toHaveAttribute("autoplay");
    expect(dialog.querySelector("video")).toHaveAttribute("poster", "/learning-introduction/question.png");
    expect(screen.getByRole("button", { name: "播放演示" })).toBeInTheDocument();
  });

  it("never opens automatically outside the active AI learning gate", () => {
    render(<LearningIntroduction studentId="outside" enabled={false}>项目启动、实践或已结束的回看</LearningIntroduction>);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("项目启动、实践或已结束的回看")).toBeInTheDocument();
    expect(localStorage.getItem(key("outside"))).toBeNull();
  });

  it("reopens as an overlay and preserves the live workspace and input", async () => {
    const mount = vi.fn();
    function Workspace() { useEffect(mount, []); return <textarea aria-label="已有课堂草稿" defaultValue="我的原有问题" />; }
    render(<><Workspace /><LearningIntroductionButton studentId="manual" /></>);
    const draft = screen.getByRole("textbox", { name: "已有课堂草稿" });
    fireEvent.click(screen.getByRole("button", { name: "学习说明" }));
    await screen.findByRole("dialog");
    expect(readPlaybackModalBlock("learning-introduction")?.blocked).toBe(true);
    expect(draft).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(readPlaybackModalBlock("learning-introduction")).toBeUndefined();
    expect(screen.getByRole("textbox", { name: "已有课堂草稿" })).toBe(draft);
    expect(draft).toHaveValue("我的原有问题");
    expect(mount).toHaveBeenCalledOnce();
  });

  it("still lets the student enter learning when preference storage is unavailable", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Unavailable"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Unavailable"); });
    render(<LearningIntroduction studentId="private" enabled>可用课堂</LearningIntroduction>);
    await screen.findByRole("dialog");
    act(() => fireEvent.click(screen.getByRole("button", { name: "关闭学习说明" })));
    expect(screen.getByText("可用课堂")).toBeInTheDocument();
  });
});
