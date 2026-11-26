import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceReminderMenu } from "./workspace-reminder-menu";

afterEach(() => vi.unstubAllGlobals());

it("counts pending applications and opens the selected student's account in the right class", async () => {
  let reminders = {
    teacherApplicationCount: 2,
    passwordResets: [{ id: "reset", studentName: "李明", offeringName: "科学一班", offeringId: "science", enrollmentId: "member+1" }],
  };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(reminders)));
  render(<WorkspaceReminderMenu/>);
  fireEvent.click(await screen.findByRole("button", { name: "待办提醒，3 项待处理" }));
  expect(await screen.findByRole("link", { name: /李明申请重置密码，科学一班/ })).toHaveAttribute("href", "/teacher/classes/science/students?student=member%2B1&tab=account");
  expect(screen.getByRole("link", { name: /教师注册申请，2 份待审核/ })).toHaveAttribute("href", "/teacher/reviews?status=PENDING");
  reminders = { teacherApplicationCount: 0, passwordResets: [] };
  window.dispatchEvent(new Event("workspace-todos-updated"));
  expect(await screen.findByText("暂无待办")).toBeVisible();
  expect(screen.getByRole("button", { name: "待办提醒" })).toBeVisible();
});

it("shows a retry action when the reminder service is unavailable", async () => {
  const read = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", read);
  render(<WorkspaceReminderMenu/>);
  fireEvent.click(screen.getByRole("button", { name: "待办提醒" }));
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(screen.queryByText("暂无待办")).toBeNull();
  read.mockResolvedValue(Response.json({ teacherApplicationCount: 0, passwordResets: [] }));
  fireEvent.click(retry);
  expect(await screen.findByText("暂无待办")).toBeVisible();
});
