import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StudentEntryPage from "./student-course-list";
const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const query = vi.hoisted(() => ({ all: false }));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/student",
  useSearchParams: () => ({ get: () => (query.all ? "1" : null) }),
}));
const course = {
  id: "series-1",
  name: "城市生态",
  description: null,
  coverImageUrl: null,
  startsAt: null,
  term: "秋季",
  teacher: { displayName: "李老师" },
  chapters: [],
};
describe("student learning entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.all = false;
  });
  afterEach(() => vi.unstubAllGlobals());
  it("takes an unauthenticated visitor directly to the login page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 401, ok: false }),
    );
    render(<StudentEntryPage />);
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith("/student/login"),
    );
    expect(screen.queryByLabelText("姓名")).toBeNull();
  });
  it("displays server-rendered cards without refetching the course list on mount", async () => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ user: null }) }));
    vi.stubGlobal("fetch", fetcher);
    query.all = true;
    render(<StudentEntryPage initialCards={[{ ...course, status: "open", chapterCount: 1, activityCount: 3, completedCount: 2, classroomStatus: "正在上课" }]} />);
    expect(screen.getByRole("heading", { name: "城市生态" })).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
    expect(fetcher.mock.calls.filter(([url]: unknown[]) => String(url).includes("/api/platform/courses"))).toHaveLength(0);
  });
  it("opens the single enrolled course automatically", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({
          ok: true,
          json: async () => ({ courses: [course] }),
        }),
    );
    render(<StudentEntryPage />);
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        "/student/courses/series-1",
      ),
    );
  });
  it("allows returning to the course list even with a single enrollment", async () => {
    query.all = true;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({
          ok: true,
          json: async () => ({ courses: [course] }),
        }),
    );
    render(<StudentEntryPage />);
    expect(
      await screen.findByRole("heading", { name: "城市生态" }),
    ).toBeTruthy();
    expect(screen.queryByText("把好奇变成发现，让每一次学习都有收获。")).toBeNull();
    expect(navigation.replace).not.toHaveBeenCalled();
  });
  it("offers a choice when multiple course series are enrolled", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({
          ok: true,
          json: async () => ({
            courses: [
              course,
              { ...course, id: "series-2", name: "可持续校园" },
            ],
          }),
        }),
    );
    render(<StudentEntryPage />);
    expect(
      await screen.findByRole("heading", { name: "可持续校园" }),
    ).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
  });
  it("joins a course using the authenticated enrollment response", async () => {
    query.all = true;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ courses: [] }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ enrollment: { offeringId: "joined-course" } }),
      });
    const requests = fetcher;
    vi.stubGlobal("fetch", (url: string, options?: RequestInit) => url === "/api/platform/auth/student-profile" ? Promise.resolve({ ok: true, json: async () => ({ user: null }) }) : requests(url, options));
    render(<StudentEntryPage />);
    fireEvent.change(await screen.findByLabelText("课程邀请码"), {
      target: { value: "ABC123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "加入并查看课程" }));
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/student/courses/joined-course",
      ),
    );
  });
  it("shows courses directly without a recent-learning summary", async () => {
    query.all = true;
    const task = (id: string, lastAccessedAt: string, isOpen = true) => ({ id, title: id, isOpen, progress: { status: "in_progress", lastAccessedAt } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ courses: [
      { ...course, status: "open", chapters: [{ isOpen: true, activities: [task("older", "2026-09-01"), task("latest", "2026-09-08"), task("locked", "2026-09-09", false)] }] },
      { ...course, id: "ended", status: "finished", chapters: [{ isOpen: true, activities: [task("ended-task", "2026-09-09")] }] },
    ] }) }));
    render(<StudentEntryPage />);
    expect((await screen.findAllByRole("link", { name: /城市生态/ })).length).toBe(2);
    expect(screen.queryByRole("region", { name: "学习概况" })).toBeNull();
    expect(screen.queryByRole("link", { name: "继续学习" })).toBeNull();
  });

  it("filters courses by keyword and clears an empty result", async () => {
    query.all = true;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ courses: [course] }) }));
    render(<StudentEntryPage />);
    const input = await screen.findByRole("textbox", { name: "搜索课程" });
    fireEvent.change(input, { target: { value: "不存在" } });
    expect(screen.getByText("没有找到匹配的课程")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByRole("link", { name: /城市生态/ })).toHaveAttribute("href", "/student/courses/series-1");
    fireEvent.click(screen.getByRole("button", { name: "已结课" }));
    expect(screen.getByText("没有找到匹配的课程")).toBeInTheDocument();
  });

  it("refreshes the classroom badge independently of the course and student progress", async () => {
    query.all = true;
    const classroom = { type: "Classroom", isOpen: true, classroomStatus: "teaching", progress: { status: "in_progress" } };
    const learningCourse = { ...course, status: "open", chapters: [{ activities: [classroom, { type: "Form", isOpen: true, progress: { status: "not_started" } }] }] };
    const closedCourse = { ...course, id: "ended", name: "可持续校园", status: "finished" };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => url === "/api/platform/courses?view=cards" ? { courses: [learningCourse, closedCourse] } : { user: null },
    })));
    render(<StudentEntryPage />);

    const openCard = within(await screen.findByRole("link", { name: /城市生态/ }));
    expect(openCard.getByText("正在上课 · 课程开放")).toBeVisible();

    classroom.classroomStatus = "finished";
    fireEvent(window, new Event("focus"));
    expect(await openCard.findByText("课堂已结束 · 课程开放")).toBeVisible();
    expect(openCard.getByText("进入课程")).toBeVisible();
    expect(openCard.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");

    classroom.classroomStatus = "scheduled";
    fireEvent(window, new Event("focus"));
    expect(await openCard.findByText("等待开课 · 课程开放")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "已结课" }));
    expect(screen.queryByRole("link", { name: /城市生态/ })).toBeNull();
    const closedCard = within(screen.getByRole("link", { name: /可持续校园/ }));
    expect(closedCard.getByText("已结课")).toBeVisible();
    expect(closedCard.getByText("回顾课程")).toBeVisible();
  });
});
