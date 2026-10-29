import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ usePathname: () => "/teacher/reviews" }));
import { WorkspaceAccountMenu } from "./workspace-nav";

afterEach(() => vi.unstubAllGlobals());

describe("teacher account menu", () => {
  it("retains the administrator identity and exposes teacher review", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ user: { role: "admin", displayName: "管理员", username: "admin" } }), { status: 200 })));
    render(<WorkspaceAccountMenu role="teacher"/>);
    await screen.findByRole("button", { name: "教师账号：管理员" });
    fireEvent(window, new CustomEvent("teacher-profile-updated", { detail: { displayName: "平台管理员", username: "admin" } }));
    fireEvent.pointerDown(await screen.findByRole("button", { name: "教师账号：平台管理员" }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "教师审核" })).toHaveAttribute("href", "/teacher/reviews");
    expect(screen.queryByRole("menuitem", { name: "创建教师账号" })).toBeNull();
  });

  it("does not offer review or direct account creation to ordinary teachers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ user: { role: "teacher", displayName: "王老师", username: "teacher" } }), { status: 200 })));
    render(<WorkspaceAccountMenu role="teacher"/>);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "教师账号：王老师" }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "个人中心" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "教师审核" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "创建教师账号" })).toBeNull();
  });
});
