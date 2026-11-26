import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("@/components/platform/teacher-shell", () => ({
  TeacherPlatformHeader: ({ backHref, backLabel }: { backHref?: string; backLabel?: string }) => backHref ? <a href={backHref}>{backLabel}</a> : <header/>,
  TeacherPlatformPage: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
import TeacherReviewsPage from "./page";

const fetcher = vi.fn();
const application = { id: "application-1", version: 3, status: "PENDING", username: "teacher.one", displayName: "王老师", school: "示例学校", contact: "teacher@example.test", createdAt: "2026-10-29T01:00:00.000Z", updatedAt: "2026-10-29T01:00:00.000Z", history: [] };
function json(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
beforeEach(() => {
  window.history.replaceState(null, "", "/teacher/reviews");
  fetcher.mockReset();
  fetcher.mockImplementation(async (url: string, init?: RequestInit) => url === "/api/auth/me" ? json({ user: { role: "admin" } }) : init?.method === "PATCH" ? json({ application: { ...application, status: "APPROVED" } }) : json({ applications: [application] }));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe("teacher application review", () => {
  it("shows application details and approves the exact version that was reviewed", async () => {
    const events = vi.spyOn(window, "dispatchEvent");
    render(<TeacherReviewsPage/>);
    expect(await screen.findByText("示例学校")).toBeTruthy();
    expect(screen.getByText("teacher@example.test")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "通过申请" }));
    expect(await screen.findByRole("status")).toHaveTextContent("王老师的申请已通过");
    expect(fetcher).toHaveBeenCalledWith("/api/platform/admin/teacher-applications/application-1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ version: 3, decision: "APPROVED" }) }));
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "workspace-todos-updated" }));
    events.mockRestore();
  });

  it("requires a rejection reason and sends it with the current version", async () => {
    render(<TeacherReviewsPage/>);
    fireEvent.click(await screen.findByRole("button", { name: "拒绝申请" }));
    expect(screen.getByRole("button", { name: "确认拒绝" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("拒绝原因"), { target: { value: "请补充学校名称" } });
    fireEvent.click(screen.getByRole("button", { name: "确认拒绝" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/admin/teacher-applications/application-1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ version: 3, decision: "REJECTED", reason: "请补充学校名称" }) })));
  });

  it("reloads a changed application after a version conflict and keeps the conflict visible", async () => {
    fetcher.mockImplementation(async (url: string, init?: RequestInit) => url === "/api/auth/me" ? json({ user: { role: "admin" } }) : init?.method === "PATCH" ? json({ message: "申请已更新，请重新审核" }, 409) : json({ applications: [application] }));
    render(<TeacherReviewsPage/>);
    fireEvent.click(await screen.findByRole("button", { name: "通过申请" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("申请已更新，请重新审核");
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url === "/api/platform/admin/teacher-applications?status=PENDING")).toHaveLength(2));
  });

  it("does not request teacher applications for an ordinary teacher", async () => {
    fetcher.mockResolvedValue(json({ user: { role: "teacher" } }));
    render(<TeacherReviewsPage/>);
    expect(await screen.findByRole("alert")).toHaveTextContent("仅管理员");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("returns to pending applications from a reminder on the same review page", async () => {
    const view = render(<TeacherReviewsPage/>);
    await screen.findByText("示例学校");
    fireEvent.click(screen.getByRole("button", { name: "已通过" }));
    expect(window.location.search).toBe("?status=APPROVED");
    view.rerender(<TeacherReviewsPage/>);
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/admin/teacher-applications?status=APPROVED", expect.anything()));
    window.history.pushState(null, "", "/teacher/reviews?status=PENDING");
    view.rerender(<TeacherReviewsPage/>);
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url === "/api/platform/admin/teacher-applications?status=PENDING")).toHaveLength(2));
    expect(screen.getByRole("button", { name: "待审核" })).toHaveAttribute("aria-pressed", "true");
  });

  it("reloads the current pending list when the matching reminder is opened", async () => {
    render(<TeacherReviewsPage/>);
    await screen.findByText("示例学校");
    fireEvent(window, new CustomEvent("workspace-todo-opened", { detail: { href: "/teacher/reviews?status=PENDING" } }));
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url === "/api/platform/admin/teacher-applications?status=PENDING")).toHaveLength(2));
  });

  it("changes organization scope on client navigation and returns to that organization", async () => {
    window.history.replaceState(null, "", "?organizationId=north");
    const view = render(<TeacherReviewsPage/>);
    await screen.findByText("示例学校");
    expect(fetcher).toHaveBeenCalledWith("/api/platform/admin/teacher-applications?status=PENDING&organizationId=north", expect.anything());

    window.history.pushState(null, "", "?organizationId=south");
    view.rerender(<TeacherReviewsPage/>);
    expect(screen.getByRole("link", { name: "返回组织管理" })).toHaveAttribute("href", "/teacher/organizations?organizationId=south");
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/admin/teacher-applications?status=PENDING&organizationId=south", expect.anything()));
  });
});
