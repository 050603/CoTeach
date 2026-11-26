import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@/components/platform/teacher-shell", () => ({
  TeacherPlatformHeader: () => <header />,
  TeacherPlatformPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

import TeacherClassesPage from "./class-library";

const offering = {
  id: "other-offering", name: "跨教师教学班", description: null, term: "2026 秋季",
  status: "OPEN", chapterCount: 1, activityCount: 2, owner: { id: "teacher-2", displayName: "林老师", username: "lin" },
};

describe("teacher class library permissions UI", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the authenticated first page and counts without another list request", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    render(<TeacherClassesPage initialOfferings={[offering]} admin={false} />);
    expect(screen.getByText("1 章 · 2 项学习内容")).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("defaults administrators to all classes and requests their own when switching", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/me") return Response.json({ user: { role: "admin" } });
      return Response.json({ offerings: url.includes("scope=mine") ? [] : [offering] });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<TeacherClassesPage />);

    await screen.findByRole("heading", { name: "跨教师教学班" });
    expect(screen.getByRole("button", { name: "全站" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("所属教师：林老师")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith("/api/platform/offerings?view=cards", expect.objectContaining({ cache: "no-store" }));
    fireEvent.click(screen.getByRole("button", { name: "我的" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/offerings?view=cards&scope=mine", expect.objectContaining({ cache: "no-store" })));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "跨教师教学班" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "我的" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the teacher view free of administrator scope controls and ownership labels", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/auth/me"
      ? Response.json({ user: { role: "teacher" } })
      : Response.json({ offerings: [offering] })));
    render(<TeacherClassesPage />);

    await screen.findByRole("heading", { name: "跨教师教学班" });
    expect(screen.queryByRole("group", { name: "教学班范围" })).not.toBeInTheDocument();
    expect(screen.queryByText("所属教师：林老师")).not.toBeInTheDocument();
  });
});
