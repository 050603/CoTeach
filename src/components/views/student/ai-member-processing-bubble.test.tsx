import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiMemberProcessingBubble } from "./ai-member-processing-bubble";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("AI member processing bubble", () => {
  it("keeps the confirmed request state until the caller reports another state", () => {
    vi.useFakeTimers();
    const { unmount, rerender } = render(<AiMemberProcessingBubble phase="sending" />);
    expect(screen.getByRole("status")).toHaveTextContent("正在发送请求并等待回答…");
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("status")).toHaveTextContent("正在发送请求并等待回答…");
    rerender(<AiMemberProcessingBubble phase="queued" />);
    expect(screen.getByRole("status")).toHaveTextContent("请求已排队…");
    rerender(<AiMemberProcessingBubble phase="running" />);
    expect(screen.getByRole("status")).toHaveTextContent("正在等待 AI 回答…");
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps recovery and reduced-motion states still", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { rerender } = render(<AiMemberProcessingBubble />);
    expect(screen.getByRole("status")).toHaveTextContent("正在等待 AI 回答…");
    rerender(<AiMemberProcessingBubble recovering />);
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.getByRole("status")).toHaveTextContent("正在查询已保存的回答…");
    expect(screen.getByRole("status").querySelectorAll("i")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
