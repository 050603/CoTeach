import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TeachingBlueprint } from "@/lib/session/types";
import type { SceneOutline } from "@/lib/openmaic/types/generation";

vi.mock("@/components/openmaic/generation/outlines-editor", async () => {
  const { useI18n } = await import("@/lib/openmaic/hooks/use-i18n");
  return {
    OutlinesEditor: ({ hideFooter, readOnly, outlines, onChange, visibleOutlineIds }: { hideFooter: boolean; readOnly?: boolean; outlines: SceneOutline[]; onChange: (outlines: SceneOutline[]) => void; visibleOutlineIds?: string[] }) => {
      useI18n();
      const visible = outlines.filter((outline) => !visibleOutlineIds || visibleOutlineIds.includes(outline.id));
      return <div>
        大纲编辑器已加载
        <span data-testid="editor-footer-state">{hideFooter ? "footer-hidden" : "footer-visible"}</span>
        <span data-testid="editor-page-titles">{visible.map((outline) => outline.title).join("、")}</span>
        <button disabled={readOnly} onClick={() => onChange(outlines.map((outline) => outline.id === visible[0]?.id ? { ...outline, title: "" } : outline))} type="button">清空标题</button>
      </div>;
    },
  };
});

import { QuickOutlineReviewDialog } from "./quick-outline-review-dialog";

describe("QuickOutlineReviewDialog", () => {
  it("inspects the default first section without requesting a test selection", () => {
    render(<QuickOutlineReviewDialog initialOutlines={[{ id: "first", title: "第一小节" } as SceneOutline]}
      readOnly testMode testLessonPlanning="first-section-v1" onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "查看首小节大纲与教学蓝图" })).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText("尚未选择测试小节")).toBeNull();
    expect(screen.queryByRole("button", { name: "生成所选小节" })).toBeNull();
    expect(screen.getByRole("button", { name: "清空标题" })).toBeDisabled();
  });

  it("can reopen saved outlines without offering a confirmation or test selection", () => {
    const onClose = vi.fn();
    const outline = { id: "page-1", title: "课程导入" } as SceneOutline;
    const { rerender } = render(<QuickOutlineReviewDialog initialOutlines={[outline]} readOnly testMode onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "查看课程大纲与教学蓝图" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "清空标题" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "生成所选小节" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText("快速生成已暂停")).toBeNull();
    rerender(<QuickOutlineReviewDialog initialOutlines={[{ ...outline, title: "最新页面安排" }]} readOnly onClose={onClose} />);
    expect(screen.getByTestId("editor-page-titles")).toHaveTextContent("最新页面安排");
    fireEvent.click(screen.getByRole("button", { name: "教学蓝图" }));
    expect(screen.getByText(/教学蓝图尚未生成/)).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lets an open settings panel handle Escape before closing the outline window", () => {
    const onClose = vi.fn();
    render(<QuickOutlineReviewDialog initialOutlines={[]} onClose={onClose} />);
    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reads spoken preview paragraphs from canonical references rather than compatibility copies", () => {
    const outline = { id: "page-1", title: "课程导入", type: "slide", lectureSectionId: "section",
      teachingBrief: { manuscript: { sectionId: "section", segmentIds: ["second", "first"] },
        teachingPlan: { newContent: "过时的正文副本" } },
    } as SceneOutline;
    const blueprint = { sections: [{ id: "section", contentMode: "spoken", units: [{ explanationNodes: [
      { id: "first", content: "第一个原始段落。" }, { id: "second", content: "教师调整到前面的段落。" },
    ] }] }] } as TeachingBlueprint;
    render(<QuickOutlineReviewDialog initialOutlines={[outline]} blueprint={blueprint} readOnly onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("讲授内容与理解标准"));
    expect(screen.queryByText("过时的正文副本")).toBeNull();
    const paragraphs = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(paragraphs.slice(0, 2)).toEqual(["教师调整到前面的段落。", "第一个原始段落。"]);
  });

  it("provides OpenMAIC i18n context while expanding the outline editor", () => {
    expect(() => render(
      <QuickOutlineReviewDialog initialOutlines={[]} onClose={vi.fn()} onConfirm={vi.fn()} />,
    )).not.toThrow();
    expect(screen.getByText("大纲编辑器已加载")).toBeTruthy();
  });

  it("keeps confirmation outside the scroll area and reports save failures for retry", async () => {
    const outline = { id: "page-1", title: "课程导入" } as SceneOutline;
    const onConfirm = vi.fn()
      .mockRejectedValueOnce(new Error("保存失败，请重试"))
      .mockResolvedValueOnce(undefined);
    render(<QuickOutlineReviewDialog initialOutlines={[outline]} onClose={vi.fn()} onConfirm={onConfirm} />);

    const button = screen.getByRole("button", { name: "确认大纲并继续生成" });
    expect(screen.getByTestId("outline-review-scroll-area").contains(button)).toBe(false);
    expect(screen.getByTestId("editor-footer-state").textContent).toBe("footer-hidden");
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败，请重试");
    expect(onConfirm).toHaveBeenCalledWith([outline]);

    fireEvent.click(button);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("keeps confirmation disabled when a page has no title", () => {
    const onConfirm = vi.fn();
    render(<QuickOutlineReviewDialog initialOutlines={[{ id: "page-1", title: "课程导入" } as SceneOutline]} onClose={vi.fn()} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "清空标题" }));
    expect(screen.getByRole("button", { name: "1 个页面缺少标题，点击定位" })).toBeTruthy();
    const button = screen.getByRole("button", { name: "确认大纲并继续生成" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("waits for the teacher to choose exactly one complete test section", async () => {
    const outlines = [
      { id: "a-slide", title: "训练数据", lectureSectionId: "a", lectureSectionTitle: "训练数据", type: "slide", targetDurationSec: 120 },
      { id: "a-quiz", title: "训练数据检测", lectureSectionId: "a", lectureSectionTitle: "训练数据", type: "quiz", targetDurationSec: 60 },
      { id: "b-slide", title: "模型评估", lectureSectionId: "b", lectureSectionTitle: "模型评估", type: "slide", targetDurationSec: 120 },
      { id: "b-quiz", title: "模型评估检测", lectureSectionId: "b", lectureSectionTitle: "模型评估", type: "quiz", targetDurationSec: 60 },
    ] as SceneOutline[];
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<QuickOutlineReviewDialog initialOutlines={outlines} testMode onClose={vi.fn()} onConfirm={onConfirm} />);

    const confirm = screen.getByRole("button", { name: "生成所选小节" });
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("请先选择");

    fireEvent.click(screen.getByRole("radio", { name: "模型评估" }));
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(outlines, "b"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("searches a compact directory and keeps browsing separate from the test selection", async () => {
    const outlines = ["a", "b", "c"].flatMap((id) => [
      { id: `${id}-slide`, title: `${id}讲授`, lectureSectionId: id, lectureSectionTitle: `小节${id}`, type: "slide", targetDurationSec: 120 },
      { id: `${id}-quiz`, title: `${id}检测`, lectureSectionId: id, lectureSectionTitle: `小节${id}`, type: "quiz", targetDurationSec: 60 },
    ]) as SceneOutline[];
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<QuickOutlineReviewDialog initialOutlines={outlines} testMode onClose={vi.fn()} onConfirm={onConfirm} />);

    fireEvent.click(screen.getByRole("radio", { name: "小节b" }));
    fireEvent.click(screen.getByRole("button", { name: "查看小节c" }));
    expect(screen.getByRole("radio", { name: "小节b" })).toBeChecked();
    expect(screen.getByTestId("editor-page-titles")).toHaveTextContent("c讲授、c检测");
    expect(screen.getByTestId("editor-page-titles")).not.toHaveTextContent("a讲授");
    expect(screen.getByText("已选：小节b · 2 页 · 约 3 分钟")).toBeTruthy();

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索小节或页面" }), { target: { value: "c检测" } });
    expect(screen.queryByRole("button", { name: "查看小节a" })).toBeNull();
    expect(screen.getByRole("button", { name: "查看小节c" })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "无匹配" } });
    expect(screen.getByText("没有匹配的小节")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "生成所选小节" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(outlines, "b"));
  });

  it("retains edits and locates a blocking page in another section", () => {
    const outlines = [
      { id: "page-a", title: "第一页", lectureSectionId: "a", lectureSectionTitle: "第一小节" },
      { id: "page-b", title: "第二页", lectureSectionId: "b", lectureSectionTitle: "第二小节" },
    ] as SceneOutline[];
    render(<QuickOutlineReviewDialog initialOutlines={outlines} onClose={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "查看第二小节" }));
    fireEvent.click(screen.getByRole("button", { name: "清空标题" }));
    fireEvent.click(screen.getByRole("button", { name: "查看第一小节" }));
    expect(screen.getByTestId("editor-page-titles")).toHaveTextContent("第一页");
    fireEvent.click(screen.getByRole("button", { name: "1 个页面缺少标题，点击定位" }));
    expect(screen.getByRole("button", { name: "查看第二小节" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("editor-page-titles")).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "确认大纲并继续生成" })).toBeDisabled();
  });

  it("allows incomplete sections to be inspected without selecting them for testing", () => {
    render(<QuickOutlineReviewDialog initialOutlines={[
      { id: "page-a", title: "第一页", lectureSectionId: "a", lectureSectionTitle: "未完成小节", type: "slide", targetDurationSec: 60 } as SceneOutline,
    ]} testMode onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "未完成小节" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "查看未完成小节" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "选择此小节测试" })).toBeDisabled();
  });

  it("keeps blueprint sections reachable before their page outlines have arrived", () => {
    const blueprint = { sections: [
      { id: "a", title: "第一小节", units: [], pages: [] },
      { id: "b", title: "第二小节", units: [], pages: [] },
    ] } as unknown as TeachingBlueprint;
    render(<QuickOutlineReviewDialog initialOutlines={[]} blueprint={blueprint} readOnly onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "查看第二小节" }));
    expect(screen.getByText(/当前小节的页面大纲尚未生成/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "教学蓝图" }));
    expect(screen.getByRole("heading", { name: "2. 第二小节" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "1. 第一小节" })).toBeNull();
  });
});
