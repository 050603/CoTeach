import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course, CourseUiState, StudentAiProgress } from "@/lib/session/types";
import { TeacherKnowledgeReview } from "./teacher-knowledge-review";

const session = vi.hoisted(() => ({ setUiState: vi.fn(), addActivity: vi.fn() }));
vi.mock("@/lib/session/store", () => ({ useSession: () => session }));
vi.mock("@/lib/realtime/projection-controller", () => ({ ownsProjection: (state?: CourseUiState) => state?.projectionController?.clientId === "mine", projectionClientId: () => "mine" }));
vi.mock("@openmaic/components/slide-renderer/SlideThumbnail", () => ({ SlideThumbnail: () => <span>课件缩略图</span> }));
vi.mock("@/components/openmaic-bridge/openmaic-resource-player", () => ({ OpenMaicResourcePlayer: ({ sceneId, onPlaybackStateChange }: { sceneId: string; onPlaybackStateChange?: (state: unknown) => void }) => <div data-testid="resource-player">页面 {sceneId}<button onClick={() => onPlaybackStateChange?.({ engineMode: "idle", snapshot: { sceneId, actionIndex: 1, sceneIndex: 0, consumedDiscussions: [] } })}>课件交互</button></div> }));

const outlines = ["p1", "p1", "p0", "p2", "p3", "p4", "p5"].map((pointId, index) => ({ id: `outline-${index}`, type: "slide", title: `讲解页${index + 1}`, stageKey: "ai-learning", audience: "student" as const, knowledgePointIds: [pointId], order: index }));
const scenes = outlines.map((outline, index) => ({ id: `scene-${index}`, outlineId: outline.id, title: outline.title, type: "slide", content: { type: "slide", canvas: { elements: [] } } }));

function courseFixture(): Course {
  const students = Array.from({ length: 5 }, (_, index) => ({ id: `s${index}`, name: `学生${index}`, stageProgress: {} }));
  const progress = Object.fromEntries(students.slice(0, 3).map((student, studentIndex) => [student.id, {
    classroomId: "classroom", studentId: student.id, currentSceneIndex: 0, totalScenes: 7, completedScenes: [], lastActiveAt: "2026-10-19", masteryLevel: "in-progress",
    knowledgeLectureAttempts: [{ id: `attempt-${student.id}`, quizOutlineId: "quiz", sectionId: "section", runtimeSceneId: "quiz-scene", score: studentIndex === 0 ? 22 : 20, maxScore: studentIndex === 0 ? 70 : 60, submittedAt: "2026-10-19", gradingSource: "server", gradingStatus: "graded", knowledgePointIds: [],
      questions: Array.from({ length: studentIndex === 0 ? 7 : 6 }, (_, index) => ({ questionId: `q${index}`, prompt: "解释概念", answer: "回答", points: 10, earned: index === 0 ? 10 : 2, gradingStatus: "graded", correct: index === 0, feedback: index ? "概念混淆" : "正确", knowledgePointIds: [`p${index}`] })),
    }],
  } as StudentAiProgress]));
  return { id: "course", status: "teaching", aiLearningClassroomId: "classroom", students, aiLearningProgress: progress,
    content: { knowledgePoints: Array.from({ length: 8 }, (_, index) => ({ id: `p${index}`, name: `知识点${index}`, description: `重点${index}` })), _openmaicSceneOutlines: outlines,
      knowledgeLectureSections: [{ id: "chapter-a", title: "第一章", order: 0, knowledgePointIds: ["p0", "p1"] }, { id: "chapter-b", title: "第二章", order: 1, knowledgePointIds: ["p2", "p3"] }] },
  } as unknown as Course;
}

function mount(initial = courseFixture()) {
  let current = initial;
  function Host() {
    const [course, setCourse] = useState(initial);
    current = course;
    session.setUiState.mockImplementation((_id, patch: Partial<CourseUiState>) => setCourse((previous) => ({ ...previous, uiState: { ...previous.uiState, ...patch, projectionController: { clientId: "mine", teacherId: "teacher" } } })));
    return <TeacherKnowledgeReview course={course} active />;
  }
  const view = render(<Host />);
  return { ...view, course: () => current };
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ classroom: { scenes } })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("知识点补讲选讲", () => {
  it("shows every point and all five recommendations, with honest missing-data states", () => {
    render(<TeacherKnowledgeReview course={courseFixture()} active />);
    const list = screen.getByRole("complementary", { name: "全班知识点掌握情况" });
    expect(within(list).getAllByRole("button", { name: /^知识点/ })).toHaveLength(8);
    expect(within(list).getAllByRole("button", { name: /^知识点/ }).map((button) => button.getAttribute("aria-label"))).toEqual(["知识点1", "知识点2", "知识点3", "知识点4", "知识点5", "知识点0", "知识点6", "知识点7"]);
    expect(screen.getByRole("button", { name: "知识点1" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "知识点7" })).toHaveTextContent("—");
    expect(screen.getByRole("button", { name: "知识点6" })).toHaveTextContent("样本不足");
    fireEvent.click(screen.getByRole("button", { name: "优先补讲" }));
    expect(within(list).getAllByRole("button", { name: /^知识点/ })).toHaveLength(5);
  });

  it("combines search and chapter filters without altering the selected point", () => {
    render(<TeacherKnowledgeReview course={courseFixture()} active />);
    fireEvent.change(screen.getByRole("combobox", { name: "按章节筛选" }), { target: { value: "chapter-b" } });
    fireEvent.change(screen.getByRole("textbox", { name: "搜索知识点" }), { target: { value: "知识点3" } });
    expect(screen.queryByRole("button", { name: "知识点2" })).toBeNull();
    expect(screen.getByRole("button", { name: "知识点3" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "知识点1" })).toBeTruthy();
    expect(session.setUiState).not.toHaveBeenCalled();
  });

  it("preserves selection and row order across live updates and hidden views", () => {
    const course = courseFixture();
    const view = render(<TeacherKnowledgeReview course={course} active />);
    fireEvent.click(screen.getByRole("button", { name: "知识点0" }));
    const updated = structuredClone(course);
    for (const entry of Object.values(updated.aiLearningProgress!)) entry.knowledgeLectureAttempts![0].questions[0].earned = 0;
    view.rerender(<TeacherKnowledgeReview course={updated} active={false} />);
    view.rerender(<TeacherKnowledgeReview course={updated} active />);
    expect(screen.getByRole("button", { name: "知识点0" })).toHaveAttribute("aria-pressed", "true");
    const list = screen.getByRole("complementary", { name: "全班知识点掌握情况" });
    expect(within(list).getAllByRole("button", { name: /^知识点/ })[0]).toHaveAttribute("aria-label", "知识点1");
  });

  it("chooses the current highest priority when the teacher first opens a previously hidden view", () => {
    const course = courseFixture();
    const view = render(<TeacherKnowledgeReview course={{ ...course, aiLearningProgress: {} }} active={false} />);
    view.rerender(<TeacherKnowledgeReview course={course} active />);
    expect(screen.getByRole("button", { name: "知识点1" })).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("complementary", { name: "全班知识点掌握情况" })).getAllByRole("button", { name: /^知识点/ })[0]).toHaveAttribute("aria-label", "知识点1");
  });

  it("clears the old preview when selecting a point without associated pages", async () => {
    render(<TeacherKnowledgeReview course={courseFixture()} active />);
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "知识点7" }));
    expect(screen.queryByTestId("resource-player")).toBeNull();
    expect(screen.getByRole("button", { name: "开始补讲并同步" })).toBeDisabled();
    expect(screen.getByText(/此知识点暂无关联课件/)).toBeTruthy();
    expect(session.setUiState).not.toHaveBeenCalled();
  });

  it("allows all-course manual selection even when no knowledge points are configured", async () => {
    const course = courseFixture();
    course.content.knowledgePoints = [];
    render(<TeacherKnowledgeReview course={course} active />);
    fireEvent.click(screen.getByRole("button", { name: "查看全部课件" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "预览第 3 页：讲解页3" }));
    await waitFor(() => expect(screen.getByTestId("resource-player")).toHaveTextContent("scene-2"));
    expect(screen.getByRole("button", { name: "开始补讲并同步" })).toBeEnabled();
    expect(session.setUiState).not.toHaveBeenCalled();
  });

  it("retries failed classroom loading and cancels requests on removal", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
    const view = render(<TeacherKnowledgeReview course={courseFixture()} active />);
    await screen.findByText("课件加载失败（HTTP 503）");
    fireEvent.click(screen.getByRole("button", { name: "重试加载课件" }));
    await screen.findByTestId("resource-player");
    view.unmount();
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
    const pending = render(<TeacherKnowledgeReview course={courseFixture()} active />);
    const signal = fetchMock.mock.calls.at(-1)![1]!.signal;
    pending.unmount();
    expect(signal!.aborted).toBe(true);
  });
});

describe("人工补讲与学生投屏隔离", () => {
  it.each(["forced", "optional"] as const)("starts %s projection only on explicit action, turns related pages and preserves progress", async (mode) => {
    const course = courseFixture();
    const initialProgress = structuredClone(course.aiLearningProgress);
    const view = mount(course);
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "预览第 2 页：讲解页2" }));
    fireEvent.click(screen.getByRole("button", { name: "课件交互" }));
    expect(session.setUiState).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "学生端展示方式" }), { target: { value: mode } });
    fireEvent.click(screen.getByRole("button", { name: "开始补讲并同步" }));
    expect(view.course().uiState?.teacherResourceProjection).toMatchObject({ sceneId: "scene-1", mode, engineMode: "idle", playback: { actionIndex: 0 } });
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(view.course().uiState?.teacherResourceProjection?.sceneId).toBe("scene-0");
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "返回选讲" }));
    fireEvent.click(screen.getByRole("button", { name: "知识点0" }));
    expect(screen.getByTestId("resource-player")).toHaveTextContent("scene-2");
    expect(view.course().uiState?.teacherResourceProjection?.sceneId).toBe("scene-1");
    fireEvent.click(screen.getByRole("button", { name: "结束补讲" }));
    expect(view.course().uiState?.teacherResourceProjection).toBeNull();
    expect(view.course().aiLearningProgress).toEqual(initialProgress);
  });

  it("uses the full original course order when starting from all pages", async () => {
    const view = mount();
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "查看全部课件" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "预览第 2 页：讲解页2" }));
    fireEvent.click(screen.getByRole("button", { name: "开始补讲并同步" }));
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(view.course().uiState?.teacherResourceProjection?.sceneId).toBe("scene-2");
    expect(screen.getByText("全部知识讲授课件")).toBeTruthy();
  });

  it("returns to selection if the ordinary workspace replaces the lecture with a page outside its range", async () => {
    const view = mount();
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "开始补讲并同步" }));
    act(() => session.setUiState("course", { teacherResourceProjection: {
      ...view.course().uiState!.teacherResourceProjection!, sceneId: "scene-2", title: "全班补讲 · 讲解页3",
    } }));
    expect(screen.queryByRole("button", { name: "返回选讲" })).toBeNull();
    expect(screen.getByRole("heading", { name: "知识点1" })).toBeTruthy();
    expect(screen.getByText("当前投屏：讲解页3")).toBeTruthy();
  });

  it("requests explicit takeover and never stops another controller's projection", async () => {
    const course = courseFixture();
    course.uiState = { projectionController: { clientId: "other", teacherId: "teacher" } };
    render(<TeacherKnowledgeReview course={course} active />);
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "接管并开始补讲" }));
    expect(session.setUiState).toHaveBeenCalledWith("course", { teacherResourceProjection: expect.objectContaining({ sceneId: "scene-0" }) }, { takeover: true });
    expect(screen.queryByRole("button", { name: "结束补讲" })).toBeNull();
  });

  it("confirms the authoritative projection receipt instead of treating preview as synchronized", async () => {
    const view = mount();
    vi.mocked(fetch).mockImplementation(async (input) => String(input).endsWith("/projection")
      ? Response.json({ courseId: "course", projectionVersion: 1, projectionController: { clientId: "mine", teacherId: "teacher" }, teacherResourceProjection: view.course().uiState?.teacherResourceProjection })
      : Response.json({ classroom: { scenes } }));
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "开始补讲并同步" }));
    expect(screen.getByText("正在确认投屏同步…")).toBeTruthy();
    await screen.findByText("投屏已提交 · 强制全屏");
  });

  it("does not retry an old confirmed lecture after projection is stopped outside this view", async () => {
    const course = courseFixture();
    const view = render(<TeacherKnowledgeReview course={course} active />);
    await screen.findByTestId("resource-player");
    fireEvent.click(screen.getByRole("button", { name: "开始补讲并同步" }));
    const projected = session.setUiState.mock.calls.at(-1)![1].teacherResourceProjection;
    const projectedCourse = { ...course, uiState: { teacherResourceProjection: projected, projectionVersion: 1, projectionController: { clientId: "mine", teacherId: "teacher" } } };
    vi.mocked(fetch).mockImplementation(async () => Response.json({ courseId: "course", projectionVersion: 1,
      projectionController: projectedCourse.uiState.projectionController, teacherResourceProjection: projected }));
    view.rerender(<TeacherKnowledgeReview course={projectedCourse} active />);
    await screen.findByText("投屏已提交 · 强制全屏");
    const reads = vi.mocked(fetch).mock.calls.length;
    vi.useFakeTimers();
    const stopped = { ...course, uiState: { teacherResourceProjection: null, projectionVersion: 2 } };
    view.rerender(<TeacherKnowledgeReview course={stopped} active={false} />);
    view.rerender(<TeacherKnowledgeReview course={stopped} active />);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(reads);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "重试投屏同步" })).toBeNull();
  });

  it("bounds failed receipt reads and offers a retry without reporting success", async () => {
    mount();
    await screen.findByTestId("resource-player");
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(async () => Response.json({ courseId: "wrong-course" }));
    fireEvent.click(screen.getByRole("button", { name: "开始补讲并同步" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("投屏状态所属课堂不匹配，请重试");
    expect(screen.getByRole("button", { name: "重试投屏同步" })).toBeTruthy();
    expect(screen.queryByText("投屏已提交 · 强制全屏")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试投屏同步" }));
    expect(screen.getByText("正在确认投屏同步…")).toBeTruthy();
  });

  it("rejects a slow response from a previous classroom", async () => {
    let resolve!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    const course = courseFixture();
    const view = render(<TeacherKnowledgeReview course={course} active />);
    view.rerender(<TeacherKnowledgeReview course={{ ...course, aiLearningClassroomId: "new-classroom" }} active />);
    await screen.findByTestId("resource-player");
    await act(async () => resolve(Response.json({ classroom: { scenes: [] } })));
    expect(screen.getByTestId("resource-player")).toHaveTextContent("scene-0");
  });
});
