import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CodeAiMemberWorkspace } from "./code-ai-member-workspace";

vi.mock("./project-support-cards", () => ({
  ProjectMemoryPanel: () => null,
  ProjectReplyContent: ({ content }: { content: string }) => <p>{content}</p>,
  ProjectSupportCard: () => null,
}));

describe("code AI member workspace", () => {
  it("shows a separate AI processing bubble while a response is pending", () => {
    const props = {
      busy: true, changeSet: null, draft: "", error: null, historyLoaded: true,
      messages: [{ id: "student-1", role: "user" as const, content: "检查这段代码", createdAt: "2026-09-25T10:00:00.000Z" }],
      memories: [], mode: "discuss" as const, previewChangeIndex: 0, projectTitle: "代码项目", starters: [],
      onAcceptChangeSet: vi.fn(), onChangeDraft: vi.fn(), onClearSelection: vi.fn(), onClose: vi.fn(),
      onDeleteMessage: vi.fn(), onDismissError: vi.fn(), onModeChange: vi.fn(), onNewConversation: vi.fn(),
      onPreviewChange: vi.fn(), onRejectChangeSet: vi.fn(), onSubmit: vi.fn(), onUpdateMemory: vi.fn(),
      onDeleteMemory: vi.fn(), onClearMemories: vi.fn(),
    };
    const { rerender } = render(<CodeAiMemberWorkspace {...props} />);
    expect(screen.getByText("检查这段代码")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "AI 组员正在处理" })).toHaveTextContent("正在等待 AI 回答");
    rerender(<CodeAiMemberWorkspace {...props} streamingText={'  \n'} />);
    expect(screen.getAllByRole('status', { name: 'AI 组员正在处理' })).toHaveLength(1);
    expect(screen.queryByRole('article', { name: 'AI 组员正在回答' })).toBeNull();
    rerender(<CodeAiMemberWorkspace {...props} streamingText="先检查输入格式。" />);
    expect(screen.queryByRole('status', { name: 'AI 组员正在处理' })).toBeNull();
    expect(screen.getByRole('article', { name: 'AI 组员正在回答' })).toHaveTextContent('先检查输入格式。');
    rerender(<CodeAiMemberWorkspace {...props} busy={false} />);
    expect(screen.queryByRole("status", { name: "AI 组员正在处理" })).not.toBeInTheDocument();
  });

  it("keeps the old reading position when a new answer arrives", () => {
    const noop = vi.fn();
    const first = { id: "first", role: "assistant" as const, content: "先前的回答", createdAt: "2026-09-25T10:00:00.000Z" };
    const history = [first, ...Array.from({ length: 30 }, (_, index) => ({ ...first, id: `older-${index}`, content: `记录 ${index}` }))];
    const props = {
      busy: false, changeSet: null, draft: "", error: null, historyLoaded: true,
      messages: history, memories: [], mode: "discuss" as const, previewChangeIndex: 0,
      projectTitle: "代码项目", starters: [], onAcceptChangeSet: noop, onChangeDraft: noop,
      onClearSelection: noop, onClose: noop, onDeleteMessage: noop, onDismissError: noop,
      onModeChange: noop, onNewConversation: noop, onPreviewChange: noop, onRejectChangeSet: noop,
      onSubmit: noop, onUpdateMemory: noop, onDeleteMemory: noop, onClearMemories: noop,
    };
    const { rerender } = render(<CodeAiMemberWorkspace {...props} />);
    const log = screen.getByRole("log", { name: "代码协作消息" });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 200 });
    log.getBoundingClientRect = () => ({ left: 100, right: 500, top: 100, bottom: 500, width: 400, height: 400, x: 100, y: 100, toJSON: () => ({}) });
    log.scrollTop = 100;
    fireEvent.scroll(log);
    rerender(<CodeAiMemberWorkspace {...props} messages={[...history, { ...first, id: "new", content: "新的回答" }]} />);
    expect(log.scrollTop).toBe(100);
    expect(screen.getByText('先前的回答')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回到最新消息" }));
    expect(log.scrollTop).toBe(1000);
  });
});
