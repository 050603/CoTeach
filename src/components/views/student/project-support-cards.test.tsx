import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { linkedProjectSourceIds, ProjectMemoryPanel, ProjectReplyContent, ProjectSupportCard, projectSourceAnchorId } from "./project-support-cards";

describe("project support cards", () => {
  it("collects sources in one disclosure and gives old suggestions a neutral label", () => {
    render(<ProjectSupportCard support={{
      sources: [
        { id: "book", type: "textbook", title: "课程教材", locator: "第二章", excerpt: "教材片段" },
        { id: "web", type: "web", title: "官方资料", url: "https://example.com", excerpt: "网页片段" },
      ],
      knowledgePointIds: ["kp-1"],
      knowledgePoints: [{ id: "kp-1", label: "控制变量" }],
      nextStep: "只改变一个变量并记录结果。",
      retrievalStatus: "web-supplemented",
      retrievalNote: "教材不足后补充联网资料。",
    }} />);

    expect(screen.getByText("参考资料")).toBeInTheDocument();
    expect(screen.queryByText("本轮关联知识")).not.toBeInTheDocument();
    expect(screen.queryByText("控制变量")).not.toBeInTheDocument();
    expect(screen.getByText("可以先做：")).toBeInTheDocument();
    expect(screen.queryByText("下一步验证：")).not.toBeInTheDocument();
    expect(screen.getByText(/只改变一个变量/)).toBeInTheDocument();
  });

  it("renders structured and legacy sections without duplicate next steps", () => {
    const support = {
      sources: [], knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "not-needed" as const,
      nextStep: "对比结果。",
      replyBlocks: [
        { type: "answer" as const, content: "先确定变量。", sourceIds: [] },
        { type: "next-step" as const, content: "对比结果。", sourceIds: [] },
      ],
    };
    const { rerender } = render(<><ProjectReplyContent content="兼容文本" support={support} /><ProjectSupportCard replyContent="兼容文本" support={support} /></>);
    expect(screen.getByText("可以先做：")).toBeInTheDocument();
    expect(screen.getAllByText("对比结果。")).toHaveLength(1);
    rerender(<ProjectReplyContent content={"观察：先记录现象。\n可执行支架：试两组输入。"} />);
    expect(screen.getByText("现状分析")).toBeInTheDocument();
    expect(screen.getByText("建议做法")).toBeInTheDocument();
    expect(screen.queryByText(/观察：/)).not.toBeInTheDocument();
  });

  it("renders v2 as natural prose regardless of obsolete metadata or old heading words", () => {
    const support = {
      responseVersion: 2 as const, sources: [], knowledgePointIds: ["kp-1"], knowledgePoints: [{ id: "kp-1", label: "控制变量" }], retrievalStatus: "not-needed" as const,
      replyBlocks: [{ type: "answer" as const, content: "过期摘要", sourceIds: [] }],
      nextStep: "过期步骤",
    };
    render(<><ProjectReplyContent content={"观察：两组材料相同。\n建议：只调整光照。"} support={support} /><ProjectSupportCard support={support} /></>);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.getByText(/观察：两组材料相同/)).toBeInTheDocument();
    expect(screen.queryByText("过期摘要")).not.toBeInTheDocument();
    expect(screen.queryByText("过期步骤")).not.toBeInTheDocument();
    expect(screen.queryByText("本轮关联知识")).not.toBeInTheDocument();
  });

  it("shows the last line of a long chat draft when earlier reply blocks exist", () => {
    const draft = `正文\n\n${"这是原文材料。".repeat(2200)}\n\n最后一项核对结束。`;
    const support = { responseVersion: 2 as const, sources: [], knowledgePointIds: [], knowledgePoints: [],
      retrievalStatus: "not-needed" as const, replyBlocks: [{ type: "answer" as const, content: "旧摘要", sourceIds: [] }] };
    render(<ProjectReplyContent completeContent content={draft} support={support} />);
    expect(screen.getByText("最后一项核对结束。")).toBeVisible();
    expect(screen.queryByText("旧摘要")).not.toBeInTheDocument();
  });

  it("shows an optional action as one plain line and omits it when the body already gives it", () => {
    const support = {
      responseVersion: 2 as const, sources: [], knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "not-needed" as const,
      nextAction: "列出两组实验的材料。",
    };
    const { rerender } = render(<ProjectSupportCard replyContent="比较两组实验条件。" support={support} />);
    expect(screen.getByText(/列出两组实验的材料/).closest("p")).toHaveTextContent("可以先做：列出两组实验的材料。");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(<ProjectSupportCard replyContent={"先做以下两项：\n1. 列出两组实验的材料。\n2. 比较操作时间。"} support={support} />);
    expect(screen.queryByText("可以先做：")).not.toBeInTheDocument();
  });

  it("keeps an operation failure readable after a saved reply is reopened", () => {
    render(<ProjectSupportCard support={{
      responseVersion: 2, sources: [], knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "not-needed",
      operationError: "这次修改无法定位，尚未应用修改。",
    }} />);
    expect(screen.getByRole("status")).toHaveTextContent("这次修改无法定位，尚未应用修改。");
    expect(screen.queryByText("参考资料")).not.toBeInTheDocument();
  });

  it("reveals lecture and rubric evidence locally without exposing internal IDs", () => {
    const support = {
      responseVersion: 2 as const,
      sources: [
        { id: "lecture:scene-1", type: "lecture" as const, title: "实验设计", locator: "第二小节", excerpt: "保持其他条件一致。", sceneId: "scene-1" },
        { id: "rubric:dimension-1", type: "rubric" as const, title: "证据充分性", locator: "本场评价标准", excerpt: "结论需要记录支持。", fingerprint: "v1" },
      ],
      knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "textbook-supported" as const,
    };
    render(<><ProjectReplyContent citationScope="v2-message" content="这与本课实验设计及证据要求有关。" support={support} /><ProjectSupportCard citationScope="v2-message" support={support} /></>);
    expect(screen.getByText("讲授片段 · 第二小节")).toBeInTheDocument();
    expect(screen.getByText("评价要求 · 本场评价标准")).toBeInTheDocument();
    const source = document.getElementById(projectSourceAnchorId("v2-message", 1));
    const details = source?.closest("details");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(screen.getByRole("link", { name: "查看参考 2：证据充分性" }));
    expect(details).toHaveAttribute("open");
    expect(document.activeElement).toBe(source);
    expect(screen.queryByText(/rubric:|lecture:/)).not.toBeInTheDocument();
  });

  it("formats inline numbered points in document replies, including reply blocks", () => {
    const { rerender } = render(<ProjectReplyContent content="先这样做：1. 记录。2. 比较。" formatDocumentReply />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    rerender(<ProjectReplyContent content="兼容文本" formatDocumentReply support={{
      sources: [], knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "not-needed",
      replyBlocks: [{ type: "answer", content: "可分两步：1. 记录。2. 比较。", sourceIds: [] }],
    }} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("links a known textbook ID to its collapsed source and keeps code intact", () => {
    const source = { id: "textbook:item-123", type: "textbook" as const, title: "软件测试基础", locator: "第三章", excerpt: "边界值分析" };
    const support = {
      sources: [source], knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "textbook-supported" as const,
    };
    render(<><ProjectReplyContent citationScope="message-1" content="依据 textbook:item-123，先检查边界。" support={support} /><ProjectSupportCard citationScope="message-1" support={support} /></>);
    expect(screen.queryByText(/textbook:item-123/)).not.toBeInTheDocument();
    const citation = screen.getByRole("button", { name: "1" });
    expect(citation.querySelector("sup")).toBeInTheDocument();
    const sourceCard = document.getElementById(projectSourceAnchorId("message-1", 0));
    const details = sourceCard?.closest("details");
    const scrollIntoView = vi.fn();
    Object.defineProperty(sourceCard, "scrollIntoView", { value: scrollIntoView });
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(citation);
    expect(details).toHaveAttribute("open");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "nearest" });
    expect(linkedProjectSourceIds("```text\ntextbook:item-123\n```\ntextbook:invented", [source], "message-1"))
      .toBe("```text\ntextbook:item-123\n```\ntextbook:invented");
    expect(linkedProjectSourceIds("textbook:item-1234", [source], "message-1")).toBe("textbook:item-1234");
    expect(linkedProjectSourceIds("参见 web:0:https://example.com/a?x=1", [{ id: "web:0:https://example.com/a?x=1", title: "网页" }], "message-1"))
      .toContain(`[<sup>1</sup>](#${projectSourceAnchorId("message-1", 0)})`);
  });

  it("adds a compact citation link when a reply block uses a source without printing its ID", () => {
    const support = {
      sources: [{ id: "textbook:one", type: "textbook" as const, title: "课程教材", excerpt: "教材片段" }],
      knowledgePointIds: [], knowledgePoints: [], retrievalStatus: "textbook-supported" as const,
      replyBlocks: [{ type: "answer" as const, content: "先记录两个边界输入。", sourceIds: ["textbook:one"] }],
    };
    render(<><ProjectReplyContent citationScope="message-2" content="先记录两个边界输入。" support={support} /><ProjectSupportCard citationScope="message-2" support={support} /></>);
    const citation = screen.getByRole("link", { name: "查看参考 1：课程教材" });
    expect(citation).toHaveAttribute("href", `#${projectSourceAnchorId("message-2", 0)}`);
    fireEvent.click(citation);
    expect(document.getElementById(projectSourceAnchorId("message-2", 0))?.closest("details")).toHaveAttribute("open");
  });

  it("lets the student correct a remembered item", () => {
    const onUpdate = vi.fn();
    render(<ProjectMemoryPanel
      memories={[{
        id: "memory-1",
        kind: "student-decision",
        content: "先采用方案 A。",
        stageKey: "make",
        sourceMessageIds: ["message-1"],
        createdAt: "2026-09-22T00:00:00.000Z",
        updatedAt: "2026-09-22T00:00:00.000Z",
      }]}
      onClear={vi.fn()}
      onDelete={vi.fn()}
      onUpdate={onUpdate}
    />);

    fireEvent.click(screen.getByRole("button", { name: "修改这条项目记忆" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "先采用方案 B，并保留 A 作为对照。" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    expect(onUpdate).toHaveBeenCalledWith("memory-1", "先采用方案 B，并保留 A 作为对照。");
  });
});
