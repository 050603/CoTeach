import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
const route = vi.hoisted(() => ({ pathname: "/student/courses/demo", search: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useSearchParams: () => new URLSearchParams(route.search) }));
vi.mock("@/lib/session/store", () => ({ SessionProvider: ({ children, search }: { children: React.ReactNode; search?: string }) => <div data-testid="classroom-session" data-session-search={search}>{children}</div> }));
vi.mock("@/components/classroom/student-action-retention", () => ({ StudentActionRetention: () => null }));
vi.mock("@/components/classroom/learning-display-guard", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/classroom/learning-display-guard")>(),
  LearningDisplayGuard: ({ children }: { children: React.ReactNode }) => <div data-testid="learning-display-guard">{children}</div>,
}));
import { PlatformSessionBoundary } from "./platform-session-boundary";
describe("platform session boundary", () => {
  it("renders the empty export canvas without starting a classroom session", () => {
    route.pathname = "/internal/slide-export";
    const { container } = render(<PlatformSessionBoundary>导出画布</PlatformSessionBoundary>);
    expect(screen.queryByTestId("classroom-session")).not.toBeInTheDocument();
    expect(container.querySelector(".pbl-platform-theme")).not.toBeInTheDocument();
  });
  it("applies platform styles to the student profile without loading classroom state", () => {
    route.pathname = "/student/profile";
    const { container } = render(<PlatformSessionBoundary>个人中心</PlatformSessionBoundary>);
    expect(container.querySelector(".pbl-platform-theme")).toBeInTheDocument();
    expect(screen.queryByTestId("classroom-session")).not.toBeInTheDocument();
  });
  it("does not request retired classroom session APIs on course pages", () => {
    route.pathname = "/student/courses/demo";
    render(<PlatformSessionBoundary>课程主页</PlatformSessionBoundary>);
    expect(screen.queryByTestId("classroom-session")).not.toBeInTheDocument();
  });
  it("keeps the regular action feedback on the activity page before classroom entry", () => {
    route.pathname = "/student/activities/detail";
    const { container } = render(<PlatformSessionBoundary>进入课堂</PlatformSessionBoundary>);
    expect(screen.getByTestId("learning-display-guard")).toBeInTheDocument();
    expect(container.querySelector('[data-pbl-control-feedback="classroom"]')).not.toBeInTheDocument();
  });
  it("themes settings while retaining its identity session", () => {
    route.pathname = "/teacher/settings";
    const { container } = render(<PlatformSessionBoundary>设置</PlatformSessionBoundary>);
    expect(screen.getByTestId("classroom-session")).toBeInTheDocument();
    expect(container.querySelector(".pbl-platform-theme")).toBeInTheDocument();
  });
  it("keeps survey dashboards inside the teacher platform theme", () => {
    route.pathname = "/teacher/surveys/activity";
    const { container } = render(<PlatformSessionBoundary>问卷看板</PlatformSessionBoundary>);
    expect(container.querySelector(".pbl-platform-theme")).toBeInTheDocument();
    expect(screen.queryByTestId("classroom-session")).not.toBeInTheDocument();
  });
  it("themes assessment results without starting a classroom session", () => {
    route.pathname = "/teacher/activities/assessment/results";
    const { container } = render(<PlatformSessionBoundary>后测结果</PlatformSessionBoundary>);
    expect(container.querySelector(".pbl-platform-theme")).toBeInTheDocument();
    expect(screen.queryByTestId("classroom-session")).not.toBeInTheDocument();
  });
  it.each(["/teacher/textbooks/book-1", "/teacher/organizations", "/teacher/assignments/new", "/teacher/assignments/work/grading", "/teacher/assignments/work/present"])("uses the teacher platform theme on %s", (pathname) => {
    route.pathname = pathname;
    const { container } = render(<PlatformSessionBoundary>教师平台</PlatformSessionBoundary>);
    expect(container.querySelector(".pbl-platform-theme")).toBeInTheDocument();
    expect(screen.queryByTestId("classroom-session")).not.toBeInTheDocument();
  });
  it("keeps teaching and preparation outside the platform theme", () => {
    route.pathname = "/teacher/teach/demo/classroom";
    const { container } = render(<PlatformSessionBoundary>授课</PlatformSessionBoundary>);
    expect(container.querySelector(".pbl-platform-theme")).not.toBeInTheDocument();
    expect(container.querySelector('[data-pbl-control-feedback="classroom"]')).toBeInTheDocument();
  });
  it("preserves the session provider for classroom implementation", () => {
    route.pathname = "/teacher/prepare/demo/verify";
    render(<PlatformSessionBoundary>备课</PlatformSessionBoundary>);
    expect(screen.getByTestId("classroom-session")).toBeInTheDocument();
  });
  it("preserves the teaching session across the classroom, workbench and browser Back", () => {
    const classroom = "/teacher/teach/demo/classroom";
    route.pathname = classroom;
    const view = render(<PlatformSessionBoundary>授课</PlatformSessionBoundary>);
    const session = screen.getByTestId("classroom-session");
    const feedback = '[data-pbl-control-feedback="classroom"]';
    expect(view.container.querySelector(feedback)).toBeInTheDocument();
    route.pathname = "/teacher/teach/demo/setup";
    view.rerender(<PlatformSessionBoundary>开课设置</PlatformSessionBoundary>);
    expect(screen.getByTestId("classroom-session")).toBe(session);
    expect(view.container.querySelector(feedback)).not.toBeInTheDocument();
    route.pathname = classroom;
    view.rerender(<PlatformSessionBoundary>授课</PlatformSessionBoundary>);
    expect(screen.getByTestId("classroom-session")).toBe(session);
    expect(view.container.querySelector(feedback)).toBeInTheDocument();
  });
  it("updates the standalone player's session scope when its course query changes", () => {
    route.pathname = "/student/ai-learning/native-player";
    route.search = "courseId=course-1";
    const view = render(<PlatformSessionBoundary>播放器</PlatformSessionBoundary>);
    expect(screen.getByTestId("classroom-session")).toHaveAttribute("data-session-search", "courseId=course-1");
    expect(screen.getByTestId("learning-display-guard")).toBeInTheDocument();
    expect(view.container.querySelector('[data-pbl-control-feedback="classroom"]')).toBeInTheDocument();
    route.search = "courseId=course-2";
    view.rerender(<PlatformSessionBoundary>播放器</PlatformSessionBoundary>);
    expect(screen.getByTestId("classroom-session")).toHaveAttribute("data-session-search", "courseId=course-2");
    route.pathname = "/student/courses/demo";
    view.rerender(<PlatformSessionBoundary>课程详情</PlatformSessionBoundary>);
    expect(view.container.querySelector('[data-pbl-control-feedback="classroom"]')).not.toBeInTheDocument();
  });
});
