import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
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

  it("keeps the form on creation failure and continues to the new class after a confirmed save", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ message: "暂时无法创建" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ offering: { id: "new-class", name: "新教学班" } }, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    render(<TeacherClassesPage initialOfferings={[offering]} admin={false} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索教学班" }), { target: { value: "找不到这个班" } });
    fireEvent.click(screen.getByRole("button", { name: "新建教学班" }));
    const dialog = within(screen.getByRole("dialog", { name: "新建教学班" }));
    const name = dialog.getByRole("textbox", { name: /课程名称/ });
    fireEvent.change(name, { target: { value: "新教学班" } });
    fireEvent.click(dialog.getByRole("button", { name: "创建并继续" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("暂时无法创建");
    expect(name).toHaveValue("新教学班");
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "创建并继续" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/teacher/classes/new-class"));
    expect(fetcher.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      ["/api/platform/offerings", "POST"], ["/api/platform/offerings", "POST"],
    ]);
  });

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
