import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/teacher/prepare/course-1/verify", useRouter: () => ({ replace: vi.fn() }) }));

const sessionMocks = vi.hoisted(() => ({
  courses: [] as Array<Record<string, unknown>>,
  studentId: "student-1",
}));

vi.mock("@/lib/session/store", () => ({
  useSession: () => ({
    activityLog: [],
    courses: sessionMocks.courses,
    lastSavedAt: null,
    retrySave: vi.fn(),
    saveState: "saved",
    setUser: vi.fn(),
    studentId: sessionMocks.studentId,
    studentName: "学生",
    user: { name: "学生" },
  }),
}));

import { DashboardShell } from "./dashboard-shell";
import { DEFAULT_STAGES, type Course } from "@/lib/session/types";

describe("DashboardShell immersive mode", () => {
  it("returns to the current course and sends personal-center navigation to the profile", () => {
    sessionMocks.courses = [{ id: "classroom", platformContext: { offeringId: "offering" } }];
    render(<DashboardShell role="student" currentCourse={{ id: "classroom", name: "课程", status: "teaching" }}>学习</DashboardShell>);
    expect(screen.getByRole("link", { name: "返回课程" })).toHaveAttribute("href", "/student/courses/offering");
    fireEvent.click(screen.getByRole("button", { name: "个人信息" }));
    expect(screen.getByRole("link", { name: "个人中心" })).toHaveAttribute("href", "/student/profile");
  });
  beforeEach(() => {
    sessionMocks.courses = [];
    sessionMocks.studentId = "student-1";
    localStorage.clear();
  });
  it("removes permanent product chrome while preserving the learning surface", () => {
    const { container } = render(<DashboardShell immersive role="student"><div>沉浸课堂</div></DashboardShell>);
    expect(screen.getByText("沉浸课堂")).toBeTruthy();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(container.firstElementChild?.className).toContain("h-dvh");
    expect(container.firstElementChild?.className).toContain("overflow-hidden");
    expect(container.querySelector("main")?.className).toContain("h-full");
    expect(container.querySelector("main")?.className).toContain("overflow-hidden");
    expect(container.querySelector("main")?.firstElementChild?.className).toContain("h-full");
  });

  it("keeps normal product chrome outside immersive mode", () => {
    render(<DashboardShell role="student"><div>任务页面</div></DashboardShell>);
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByText("任务页面")).toBeTruthy();
    expect(screen.getByText("已保存")).toBeInTheDocument();
  });

  it("follows classroom stages with a read-only progress bar and a trailing exit", () => {
    const course = { stages: DEFAULT_STAGES, currentStageIndex: 0, content: {}, uiState: {} } as Course;
    const view = render(<DashboardShell role="student" hideCourseSwitcher studentClassroomCourse={course}>学习</DashboardShell>);
    const progress = screen.getByRole("progressbar", { name: "课堂学习进度" });
    expect(progress).toHaveAttribute("aria-valuenow", "1");
    expect(progress).toHaveAttribute("aria-valuemax", String(DEFAULT_STAGES.length));
    expect(progress).toHaveAttribute("aria-valuetext", "第 1/5 阶段：项目启动");

    const buttons = within(screen.getByRole("banner")).getAllByRole("button");
    expect(buttons.at(-1)).toHaveAccessibleName("离开课堂");
    expect(within(progress).queryByRole("button")).not.toBeInTheDocument();
    fireEvent.click(buttons.at(-1)!);
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName("离开当前课堂？");
    fireEvent.click(screen.getByRole("button", { name: "继续学习" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    view.rerender(<DashboardShell role="student" hideCourseSwitcher studentClassroomCourse={{ ...course, currentStageIndex: 2 }}>学习</DashboardShell>);
    expect(progress).toHaveAttribute("aria-valuenow", "3");
    expect(progress).toHaveAttribute("aria-valuetext", "第 3/5 阶段：项目实践");
    expect(screen.getByRole("timer")).toBeInTheDocument();

    view.rerender(<DashboardShell role="student" hideCourseSwitcher studentClassroomCourse={{ ...course, currentStageIndex: 4 }}>学习</DashboardShell>);
    expect(progress).toHaveAttribute("aria-valuenow", "5");
    expect(progress).toHaveAttribute("aria-valuetext", "第 5/5 阶段：项目评价");
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  });

  it("uses the workspace save state and retry instead of the classroom's saved state", () => {
    const retry = vi.fn();
    const view = render(<DashboardShell role="student" saveStatus={{ state: "unsaved", onRetry: retry }}>文档</DashboardShell>);
    expect(screen.getByText("未保存")).toBeInTheDocument();
    expect(screen.queryByText("已保存")).not.toBeInTheDocument();

    view.rerender(<DashboardShell role="student" saveStatus={{ state: "saving", onRetry: retry }}>文档</DashboardShell>);
    expect(screen.getByText("保存中")).toBeInTheDocument();
    view.rerender(<DashboardShell role="student" saveStatus={{ state: "error", onRetry: retry }}>文档</DashboardShell>);
    expect(screen.getByText("保存失败")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledOnce();

    view.rerender(<DashboardShell role="student" saveStatus={{ state: "saved", onRetry: retry }}>文档</DashboardShell>);
    expect(screen.getAllByText("已保存")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("keeps the header but constrains a student learning page to the viewport", () => {
    const { container } = render(
      <DashboardShell role="student" viewportLocked><div>AI 授知</div></DashboardShell>,
    );

    expect(screen.getByRole("banner")).toBeTruthy();
    expect(container.firstElementChild?.className).toContain("fixed");
    expect(container.firstElementChild?.className).toContain("h-dvh");
    expect(container.querySelector("main")?.className).toContain("overflow-hidden");
    expect(container.querySelector("main")?.firstElementChild?.className).not.toContain("pb-10");
  });

  it("lets a wide AI learning surface grow with the viewport up to a 16:9 frame", () => {
    const { container } = render(
      <DashboardShell role="student" viewportLocked wide><div>宽屏 AI 授知</div></DashboardShell>,
    );

    const learningViewport = container.querySelector("main")?.firstElementChild as HTMLElement;
    expect(learningViewport.style.maxWidth).toContain("177.7778dvh");
    expect(learningViewport.className).not.toContain("max-w-[1600px]");
    expect(learningViewport.className).toContain("pbl-wide-container");
  });

  it("uses the fluid desktop container on regular application pages", () => {
    const { container } = render(
      <DashboardShell role="teacher"><div>教师工作台</div></DashboardShell>,
    );

    expect(container.querySelector("main")?.firstElementChild?.className).toContain(
      "pbl-dashboard-container",
    );
  });

  it("uses the supplied parent route for the teacher workspace return action", () => {
    render(
      <DashboardShell backHref="/teacher/templates" backLabel="返回课程库" role="teacher">
        <div>课程编辑</div>
      </DashboardShell>,
    );

    expect(screen.getByRole("link", { name: "返回课程库" })).toHaveAttribute("href", "/teacher/templates");
  });

  it("places a classroom action on the right while hiding only its extra header entries", () => {
    render(
      <DashboardShell
        headerEndSlot={<button type="button">全屏授课</button>}
        hideAiSettings
        hideNotifications
        role="teacher"
      >
        <div>教师课堂</div>
      </DashboardShell>,
    );

    expect(screen.queryByRole("link", { name: "AI 设置" })).toBeNull();
    expect(screen.queryByRole("button", { name: "通知中心" })).toBeNull();
    expect(screen.getByRole("button", { name: "全屏授课" }).parentElement).toContainElement(
      screen.getByRole("button", { name: "个人信息" }),
    );
  });

  it("anchors the notification menu to its button and clears the unread badge when opened", () => {
    sessionMocks.courses = [{
      id: "course-1",
      activityLog: [
        { id: "activity-2", actor: "教师", action: "发布公告", createdAt: "2026-08-08T10:00:00.000Z" },
        { id: "activity-1", actor: "学生", action: "提交成果", createdAt: "2026-08-08T09:00:00.000Z" },
      ],
    }];
    render(
      <DashboardShell currentCourse={{ id: "course-1", name: "测试课程", status: "teaching" }} role="teacher">
        <div>课堂</div>
      </DashboardShell>,
    );

    const trigger = screen.getByRole("button", { name: "通知中心" });
    expect(within(trigger).getByText("2")).toBeTruthy();
    fireEvent.click(trigger);

    expect(within(trigger).queryByText("2")).toBeNull();
    expect(screen.getByText(/教师 · 发布公告/)).toBeTruthy();
    expect(screen.getByText("通知中心").closest(".pbl-glass")?.className).toContain("absolute");
  });

  it.each(["teacher", "student"] as const)(
    "persists read notifications for the %s dashboard and only alerts for newer activity",
    (role) => {
      sessionMocks.courses = [{
        id: "course-1",
        activityLog: [
          { id: "activity-2", actor: "教师", action: "发布公告", createdAt: "2026-08-08T10:00:00.000Z" },
          { id: "activity-1", actor: "学生", action: "提交成果", createdAt: "2026-08-08T09:00:00.000Z" },
        ],
      }];

      const view = render(
        <DashboardShell currentCourse={{ id: "course-1", name: "测试课程", status: "teaching" }} role={role}>
          <div>课堂</div>
        </DashboardShell>,
      );
      const trigger = screen.getByRole("button", { name: "通知中心" });
      expect(within(trigger).getByText("2")).toBeTruthy();
      fireEvent.click(trigger);
      expect(within(trigger).queryByText("2")).toBeNull();

      view.unmount();
      const reopened = render(
        <DashboardShell currentCourse={{ id: "course-1", name: "测试课程", status: "teaching" }} role={role}>
          <div>课堂</div>
        </DashboardShell>,
      );
      expect(within(screen.getByRole("button", { name: "通知中心" })).queryByText("2")).toBeNull();

      reopened.unmount();
      sessionMocks.courses = [{
        id: "course-1",
        activityLog: [
          { id: "activity-3", actor: "教师", action: "发布新公告", createdAt: "2026-08-08T11:00:00.000Z" },
          { id: "activity-2", actor: "教师", action: "发布公告", createdAt: "2026-08-08T10:00:00.000Z" },
          { id: "activity-1", actor: "学生", action: "提交成果", createdAt: "2026-08-08T09:00:00.000Z" },
        ],
      }];
      render(
        <DashboardShell currentCourse={{ id: "course-1", name: "测试课程", status: "teaching" }} role={role}>
          <div>课堂</div>
        </DashboardShell>,
      );
      expect(within(screen.getByRole("button", { name: "通知中心" })).getByText("1")).toBeTruthy();
    },
  );

  it("keeps teacher and student read state separate", () => {
    sessionMocks.courses = [{
      id: "course-1",
      activityLog: [
        { id: "activity-1", actor: "教师", action: "发布公告", createdAt: "2026-08-08T10:00:00.000Z" },
      ],
    }];

    const teacherView = render(
      <DashboardShell currentCourse={{ id: "course-1", name: "测试课程", status: "teaching" }} role="teacher">
        <div>教师课堂</div>
      </DashboardShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "通知中心" }));
    teacherView.unmount();

    render(
      <DashboardShell currentCourse={{ id: "course-1", name: "测试课程", status: "teaching" }} role="student">
        <div>学生课堂</div>
      </DashboardShell>,
    );
    expect(within(screen.getByRole("button", { name: "通知中心" })).getByText("1")).toBeTruthy();
  });
});
