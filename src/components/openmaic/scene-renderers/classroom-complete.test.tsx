import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Scene } from "@openmaic/lib/types/stage";
import type { KnowledgeLectureAttempt } from "@/lib/session/types";
import { KnowledgeLectureQuizLockProvider } from "@/components/openmaic-bridge/knowledge-lecture-quiz-lock";
import { StudentCourseReviewContext, StudentLearningCompletionContext } from "@/components/openmaic-bridge/student-course-review-context";
import { I18nProvider } from "@openmaic/lib/hooks/use-i18n";
import { useStageStore } from "@openmaic/lib/store";
import i18n from "@openmaic/lib/i18n/config";
import { ClassroomCompletePage, ClassroomCompletePageConnected } from "./classroom-complete";

const scene = { id: "complete-weighted-quiz", outlineId: "complete-outline", type: "quiz", content: { type: "quiz", questions: [
  { id: "choice", type: "single", points: 15 },
  { id: "blank", type: "short_answer", format: "fill_blank", points: 10 },
] } } as Scene;
const grades = [
  { questionId: "choice", correct: true, status: "correct", earned: 15 },
  { questionId: "blank", correct: null, status: "graded", earned: 10 },
];
const initialStage = useStageStore.getState();

function saveQuiz(results = grades) {
  localStorage.setItem(`quizAnswers:${scene.id}`, JSON.stringify({ choice: "A", blank: "答案" }));
  localStorage.setItem(`quizResults:${scene.id}`, JSON.stringify(results));
}
function metric(label: string) {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling;
}
function serverAttempt(pending = false): KnowledgeLectureAttempt {
  return {
    id: "server-attempt", sectionId: "section", quizOutlineId: scene.outlineId!, runtimeSceneId: "previous-device-scene",
    submittedAt: "2026-10-15T00:00:00Z", gradingSource: "server", gradingStatus: pending ? "pending" : "graded",
    score: pending ? 0 : 25, maxScore: 25, knowledgePointIds: [],
    questions: grades.map((grade, index) => ({
      ...grade, questionType: index ? "short_answer" : "single", prompt: "问题", answer: "答案", points: index ? 10 : 15,
      earned: pending ? 0 : grade.earned, gradingStatus: pending ? "pending" : "graded", feedback: "", knowledgePointIds: [],
    })),
  };
}
function renderConnected(attempt: KnowledgeLectureAttempt) {
  useStageStore.setState({ scenes: [scene], stage: { id: "course", name: "科学观察", createdAt: 1, updatedAt: 1 } });
  return render(<I18nProvider locale="zh-CN"><KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map([[scene.outlineId!, attempt]])}>
    <ClassroomCompletePageConnected />
  </KnowledgeLectureQuizLockProvider></I18nProvider>);
}

beforeEach(async () => { await i18n.changeLanguage("zh-CN"); });
afterEach(() => {
  localStorage.removeItem(`quizAnswers:${scene.id}`);
  localStorage.removeItem(`quizResults:${scene.id}`);
  useStageStore.setState({ scenes: initialStage.scenes, stage: initialStage.stage });
});

describe("classroom completion review", () => {
  it("shows incomplete pages first and lets students check actual playback on every lesson page", () => {
    const pages = [
      { id: "done", type: "slide", title: "观察方法" },
      { id: "partial", type: "slide", title: "观察环境" },
      { id: "activity", type: "interactive", title: "找出变量" },
      { id: "syncing", type: "slide", title: "记录方法" },
      { id: "skipped", type: "slide", title: "比较证据" },
    ] as Scene[];
    const onReviewScene = vi.fn();
    render(<I18nProvider locale="zh-CN"><StudentLearningCompletionContext.Provider value={{
      mainScenes: pages, completedSceneIds: new Set(["done", "syncing"]), savedSceneIds: new Set(["done"]),
      playbackPercentByScene: new Map([["done", 80], ["partial", 79], ["syncing", 96], ["skipped", 0]]),
    }}>
      <ClassroomCompletePage scenes={pages} title="课程" onReviewScene={onReviewScene} />
    </StudentLearningCompletionContext.Provider></I18nProvider>);
    expect(screen.getByText(/已完成 2 \/ 5 页 · 1 页待同步/)).toBeVisible();
    expect(screen.getByText(/累计播放 80%.*倍速/)).toBeVisible();
    const pending = within(screen.getByRole("list", { name: "待完成页面" }));
    expect(pending.getAllByRole("button")).toHaveLength(4);
    expect(pending.getByRole("button", { name: /第 3 页.*找出变量.*继续互动/ })).not.toHaveTextContent("%");
    expect(pending.getByRole("button", { name: /第 4 页.*96%.*待同步/ })).toBeVisible();
    expect(pending.getByRole("button", { name: /第 5 页.*0%.*待补学/ })).toBeVisible();
    fireEvent.click(pending.getByRole("button", { name: /第 2 页.*79%.*待补学/ }));
    expect(onReviewScene).toHaveBeenCalledExactlyOnceWith("partial");
    fireEvent.click(screen.getByRole("button", { name: "查看全部页面" }));
    const all = within(screen.getByRole("list", { name: "全部页面" }));
    expect(all.getAllByRole("button")).toHaveLength(5);
    expect(all.getByRole("button", { name: /第 1 页.*80%.*已完成/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "只看待完成" }));
    expect(screen.queryByRole("button", { name: /第 1 页/ })).toBeNull();
  });

  it("keeps page details after completion without inventing percentages or losing outline-based quiz receipts", () => {
    const pages = [
      { id: "legacy", type: "slide", title: "旧版记录" } as Scene,
      { ...scene, title: "观察小测", lectureSectionId: "section" },
    ];
    const completed = new Set(pages.map(page => page.id));
    useStageStore.setState({ scenes: pages });
    render(<I18nProvider locale="zh-CN"><StudentLearningCompletionContext.Provider value={{
      mainScenes: pages, completedSceneIds: completed, savedSceneIds: completed,
    }}>
      <KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map([[scene.outlineId!, serverAttempt()]])}>
        <ClassroomCompletePageConnected onReviewScene={vi.fn()} />
      </KnowledgeLectureQuizLockProvider>
    </StudentLearningCompletionContext.Provider></I18nProvider>);
    expect(screen.getByRole("heading", { name: "本课学习完成" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看全部页面" }));
    const all = within(screen.getByRole("list", { name: "全部页面" }));
    expect(all.getByRole("button", { name: /旧版记录.*已完成/ })).not.toHaveTextContent("%");
    expect(all.getByRole("button", { name: /观察小测.*已完成/ })).not.toHaveTextContent("%");
    fireEvent.click(screen.getByRole("button", { name: "收起详情" }));
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("locates the quiz with a missing submission receipt even when every page is complete", () => {
    saveQuiz();
    const onReviewScene = vi.fn();
    const intro = { id: "intro", type: "slide", title: "观察方法" } as Scene;
    const quiz = { ...scene, title: "观察小测" };
    const pages = [intro, quiz];
    const completed = new Set(pages.map(page => page.id));
    render(<I18nProvider locale="zh-CN"><StudentLearningCompletionContext.Provider value={{
      mainScenes: pages, completedSceneIds: completed, savedSceneIds: completed,
    }}>
      <ClassroomCompletePage scenes={pages} title="课程" onReviewScene={onReviewScene} unsavedQuizIds={new Set([quiz.id])} />
    </StudentLearningCompletionContext.Provider></I18nProvider>);
    const review = screen.getByRole("region", { name: "学习回顾" });
    expect(review).toHaveTextContent("已完成 2 / 2 页");
    fireEvent.click(screen.getByRole("button", { name: /第 2 页\s*观察小测\s*小测待保存/ }));
    expect(onReviewScene).toHaveBeenCalledExactlyOnceWith(quiz.id);
  });

  it("places the next activity below the saved quiz recap and hides it in read-only review", () => {
    saveQuiz();
    const view = render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene]} title="课程" completionSlot={<button>提前开始项目</button>} /></I18nProvider>);
    const recap = screen.getByRole("group", { name: "小测回顾" });
    const entry = screen.getByRole("button", { name: "提前开始项目" });
    expect(recap.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    view.rerender(<I18nProvider locale="zh-CN"><StudentCourseReviewContext.Provider value={true}><ClassroomCompletePage scenes={[scene]} title="课程" completionSlot={<button>提前开始项目</button>} /></StudentCourseReviewContext.Provider></I18nProvider>);
    expect(screen.queryByRole("button", { name: "提前开始项目" })).toBeNull();
  });
  it("shows the frozen classroom percentage without offering to update it during review", () => {
    const pages = [{ id: "partial", type: "slide", title: "观察方法" }] as Scene[];
    render(<I18nProvider locale="zh-CN"><StudentCourseReviewContext.Provider value={true}>
      <StudentLearningCompletionContext.Provider value={{ mainScenes: pages, completedSceneIds: new Set(),
        savedSceneIds: new Set(), playbackPercentByScene: new Map([["partial", 62]]) }}>
        <ClassroomCompletePage scenes={pages} title="已结束的课" onReviewScene={vi.fn()} />
      </StudentLearningCompletionContext.Provider>
    </StudentCourseReviewContext.Provider></I18nProvider>);
    expect(screen.getByRole("button", { name: /观察方法.*62%.*未完成/ })).toBeVisible();
    expect(screen.getByText(/回看不会更新进度/)).toBeVisible();
  });

  it("keeps ended-course summaries independent of browser answers and grading events", () => {
    saveQuiz();
    useStageStore.setState({ scenes: [scene], stage: { id: "course", name: "科学观察", createdAt: 1, updatedAt: 1 } });
    const before = localStorage.getItem(`quizResults:${scene.id}`);
    render(<I18nProvider locale="zh-CN"><StudentCourseReviewContext.Provider value={true}>
      <ClassroomCompletePageConnected onReviewScene={vi.fn()} />
    </StudentCourseReviewContext.Provider></I18nProvider>);
    expect(screen.getByRole("region", { name: "本课回看" })).toBeVisible();
    expect(metric("已提交")).toHaveTextContent("0 / 2 题");
    expect(screen.queryByRole("button", { name: "继续完成小测" })).toBeNull();
    expect(screen.getByRole("button", { name: "回看题目与解析" })).toBeVisible();
    act(() => window.dispatchEvent(new CustomEvent("openpbl:knowledge-lecture-server-graded", { detail: { sceneId: scene.id, results: grades } })));
    expect(metric("已提交")).toHaveTextContent("0 / 2 题");
    expect(localStorage.getItem(`quizResults:${scene.id}`)).toBe(before);
  });
  it("keeps the complete course name and offers content review without inventing a quiz recap", () => {
    const title = "科学观察与证据推理：从生活中的完整实验过程理解变量、条件以及结论的适用范围";
    const onReviewScene = vi.fn();
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[{ id: "intro", type: "slide" } as Scene]}
      title={title} onReviewScene={onReviewScene} /></I18nProvider>);
    expect(screen.getByRole("region", { name: "本课学习完成" })).toBeInTheDocument();
    expect(screen.getByText(title, { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "小测回顾" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "回顾本课内容" }));
    expect(onReviewScene).toHaveBeenCalledExactlyOnceWith("intro");
  });

  it("displays accuracy including fully correct AI-graded answers without a points total", () => {
    saveQuiz();
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene]} title="课程" /></I18nProvider>);
    expect(metric("正确率")).toHaveTextContent("100%");
    expect(screen.queryByText("小测得分")).toBeNull();
    expect(screen.queryByText(/\d+ \/ \d+ 分/)).toBeNull();
    expect(metric("已提交")).toHaveTextContent("2 / 2 题");
    expect(metric("完全答对")).toHaveTextContent("2 题");
    expect(screen.getByText(/这次小测全部答对了/)).toBeInTheDocument();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByRole("group", { name: "小测回顾" })).toBeInTheDocument();
    expect(screen.queryByText(/原始得分|掌握率|知识讲授|随堂检测回顾|本课内容/)).toBeNull();
    expect(screen.getAllByRole("heading")).toHaveLength(1);
  });

  it.each([0, 5])("counts an AI answer earning %s of 10 points below full credit as needing review", (earned) => {
    saveQuiz([grades[0], { ...grades[1], earned }]);
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene]} title="课程" /></I18nProvider>);
    expect(metric("正确率")).toHaveTextContent("50%");
    expect(metric("完全答对")).toHaveTextContent("1 题");
    expect(screen.getByText(/别忘了回看错题与解析/)).toBeInTheDocument();
  });

  it("shows pending grading without treating submitted questions as unanswered", () => {
    saveQuiz([grades[0], { ...grades[1], status: "pending", earned: 0 }]);
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene]} title="课程" /></I18nProvider>);
    expect(metric("待批阅")).toHaveTextContent("1 题");
    expect(metric("已提交")).toHaveTextContent("2 / 2 题");
    expect(metric("完全答对")).toHaveTextContent("1 题");
    expect(screen.getByText(/批阅完成后记得回来/)).toBeInTheDocument();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText("待提交")).toBeNull();
    expect(screen.queryByText("正确率")).toBeNull();
  });

  it("offers the unfinished quiz and forwards review choices to the player", () => {
    const onReviewScene = vi.fn();
    const intro = { id: "intro", type: "slide" } as Scene;
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[intro, scene]} title="课程" onReviewScene={onReviewScene} /></I18nProvider>);
    expect(metric("已提交")).toHaveTextContent("0 / 2 题");
    expect(metric("待提交")).toHaveTextContent("2 题");
    expect(screen.getByText(/还有小测未完成，提交后别忘了回看/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续完成小测" }));
    expect(onReviewScene).toHaveBeenLastCalledWith(scene.id);
    fireEvent.click(screen.getByRole("button", { name: "回顾本课内容" }));
    expect(onReviewScene).toHaveBeenLastCalledWith("intro");
  });

  it("separates pending grades from unsubmitted questions without showing a final score", () => {
    saveQuiz([grades[0], { ...grades[1], status: "pending", earned: 0 }]);
    const unfinished = { ...scene, id: "not-submitted-quiz" };
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene, unfinished]} title="课程" /></I18nProvider>);
    expect(metric("已提交")).toHaveTextContent("2 / 4 题");
    expect(metric("完全答对")).toHaveTextContent("1 题");
    expect(metric("待批阅")).toHaveTextContent("1 题");
    expect(screen.getByText(/还有小测未完成/)).toBeInTheDocument();
    expect(screen.queryByText("正确率")).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("shows lesson completion for a low score with a direct review action", () => {
    saveQuiz(grades.map((grade) => ({ ...grade, earned: 0, status: "incorrect" })));
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene]} title="课程" onReviewScene={vi.fn()} /></I18nProvider>);
    expect(screen.getByRole("heading", { name: "本课学习完成" })).toBeInTheDocument();
    expect(metric("正确率")).toHaveTextContent("0%");
    expect(metric("完全答对")).toHaveTextContent("0 题");
    expect(screen.getByText(/别忘了回看错题与解析/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "回看错题与解析" })).toBeInTheDocument();
    expect(screen.queryByText(/万事开头难|完美发挥/)).toBeNull();
  });

  it("opens the quiz that needs review instead of an earlier full-credit quiz", () => {
    const onReviewScene = vi.fn();
    const reviewScene = { ...scene, id: "quiz-needs-review" };
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene, reviewScene]} title="课程" onReviewScene={onReviewScene}
      readSubmission={(id) => ({ kind: "reviewing", answers: {}, results: grades.map((grade) => ({
        ...grade, status: "graded", earned: id === reviewScene.id && grade.questionId === "blank" ? 5 : grade.earned,
      })) })} /></I18nProvider>);
    expect(metric("完全答对")).toHaveTextContent("3 题");
    expect(metric("正确率")).toHaveTextContent("75%");
    fireEvent.click(screen.getByRole("button", { name: "回看错题与解析" }));
    expect(onReviewScene).toHaveBeenCalledWith(reviewScene.id);
  });

  it("does not invent scores or actions for a course without quizzes or content", () => {
    const view = render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[{ id: "intro", type: "slide" } as Scene]} title="课程" /></I18nProvider>);
    expect(screen.getByRole("heading", { name: "本课学习完成" })).toBeInTheDocument();
    expect(screen.getByText("课程", { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "小测回顾" })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    view.rerender(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[]} title="" onReviewScene={vi.fn()} /></I18nProvider>);
    expect(screen.getByText("这里还没有可回顾的学习内容。")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each(["missing", "stale"])("prefers saved server attempts by outline identity over %s browser grades", (cache) => {
    if (cache === "stale") saveQuiz(grades.map((grade) => ({ ...grade, earned: 0 })));
    renderConnected(serverAttempt());
    expect(metric("正确率")).toHaveTextContent("100%");
    expect(metric("已提交")).toHaveTextContent("2 / 2 题");
    expect(metric("完全答对")).toHaveTextContent("2 题");
  });

  it("updates an already open review when authoritative grading arrives after a pending attempt", () => {
    renderConnected(serverAttempt(true));
    expect(metric("待批阅")).toHaveTextContent("2 题");
    act(() => window.dispatchEvent(new CustomEvent("openpbl:knowledge-lecture-server-graded", {
      detail: { sceneId: scene.id, results: grades },
    })));
    expect(metric("正确率")).toHaveTextContent("100%");
    expect(metric("完全答对")).toHaveTextContent("2 题");
    expect(screen.queryByText("待批阅")).toBeNull();
  });

  it("uses refreshed server records after an earlier event still reported pending grading", () => {
    const view = renderConnected(serverAttempt(true));
    act(() => window.dispatchEvent(new CustomEvent("openpbl:knowledge-lecture-server-graded", {
      detail: { sceneId: scene.id, results: grades.map((grade) => ({ ...grade, status: "pending", earned: 0 })) },
    })));
    expect(metric("待批阅")).toHaveTextContent("2 题");
    view.rerender(<I18nProvider locale="zh-CN"><KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map([[scene.outlineId!, serverAttempt()]])}>
      <ClassroomCompletePageConnected />
    </KnowledgeLectureQuizLockProvider></I18nProvider>);
    expect(metric("正确率")).toHaveTextContent("100%");
  });

  it("refreshes browser submissions changed in another tab", () => {
    render(<I18nProvider locale="zh-CN"><ClassroomCompletePage scenes={[scene]} title="课程" /></I18nProvider>);
    expect(metric("待提交")).toHaveTextContent("2 题");
    saveQuiz();
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: `quizResults:${scene.id}` })));
    expect(metric("正确率")).toHaveTextContent("100%");
    expect(metric("已提交")).toHaveTextContent("2 / 2 题");
  });
});
