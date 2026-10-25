import { webcrypto } from "node:crypto";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuizQuestion, Scene } from "@openmaic/lib/types/stage";
import type { Course, KnowledgeLectureQuestionReview } from "@/lib/session/types";
import { authoredQuestionFingerprint, knowledgeTutorEvidence } from "@/lib/courses/knowledge-tutor-evidence";
import { TeacherQuestionReview } from "./teacher-question-review";

let resources: { ready: boolean; scenes: Scene[]; error?: string; retry: ReturnType<typeof vi.fn> };
vi.mock("@/hooks/use-knowledge-review-resources", () => ({ useKnowledgeReviewResources: () => resources }));
const choice: QuizQuestion = {
  id: "q1", type: "single", format: "single_choice", question: "依据观察记录选择解释", options: [{ value: "A", label: "保持不变" }, { value: "B", label: "发生变化" }],
  answer: ["B"], analysis: "标准解析：记录表明发生变化。", points: 10, knowledgePointIds: ["kp"],
};

function makeCourse(questions: QuizQuestion[] = [choice, { ...choice, id: "q2", question: "依据第二份记录选择解释" }]): Course {
  const content = { knowledgePoints: [{ id: "kp", name: "证据判断" }],
    knowledgeLectureSections: [{ id: "section", title: "第一节 · 观察证据", order: 0, quizOutlineId: "quiz", knowledgePointIds: ["kp"], maxScore: 20 }] } as unknown as Course["content"];
  resources.scenes = [{ id: "scene", outlineId: "quiz", type: "quiz", content: { type: "quiz", questions } }] as Scene[];
  return {
    id: "course", aiLearningClassroomId: "classroom", students: [{ id: "s1", name: "学生姓名" }], content,
    aiLearningProgress: { s1: { classroomId: "classroom", knowledgeLectureAttempts: [{ id: "attempt", quizOutlineId: "quiz", runtimeSceneId: "scene",
      sectionId: "section", submittedAt: "2026-10-23T00:00:00Z", gradingSource: "server", knowledgePointIds: ["kp"],
      questions: questions.map((question): KnowledgeLectureQuestionReview => ({
        questionId: question.id, prompt: question.question, questionType: question.type, questionFormat: question.format,
        options: question.options, matchingOptions: question.matchingPairs ? { left: question.matchingPairs.map((pair) => pair.left), right: question.matchingPairs.map((pair) => pair.right) } : undefined,
        answer: "A", rawAnswer: "A", correct: question.type === "short_answer" ? null : false, points: 10, earned: 0,
        gradingStatus: "graded", feedback: "评分反馈说明", authoredAnalysis: "保存的旧解析", referenceAnswer: "保存的参考说明", knowledgePointIds: ["kp"],
        authoredQuestionFingerprint: authoredQuestionFingerprint(question, knowledgeTutorEvidence(content, ["kp"])),
      })) }] } },
  } as unknown as Course;
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  resources = { ready: true, scenes: [], retry: vi.fn() };
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("TeacherQuestionReview", () => {
  it("keeps the question navigation bounded and announces the current question", async () => {
    const course = makeCourse();
    const onBack = vi.fn();
    const { rerender } = render(<TeacherQuestionReview active course={course} onBack={onBack} />);
    const navigation = screen.getByRole("navigation", { name: "讲解题目翻页" });
    expect(within(navigation).getByRole("button", { name: "上一题" })).toBeDisabled();
    expect(within(navigation).getByRole("status", { name: "第 1 题，共 2 题" })).toHaveTextContent("1 / 2");
    fireEvent.click(within(navigation).getByRole("button", { name: "下一题" }));
    expect(within(navigation).getByRole("button", { name: "下一题" })).toBeDisabled();
    expect(within(navigation).getByRole("status", { name: "第 2 题，共 2 题" })).toHaveTextContent("2 / 2");
    fireEvent.click(within(navigation).getByRole("button", { name: "上一题" }));
    expect(screen.getByRole("heading", { name: choice.question })).toBeInTheDocument();
    rerender(<TeacherQuestionReview active={false} course={course} onBack={onBack} />);
    expect(screen.queryByRole("navigation", { name: "讲解题目翻页" })).not.toBeInTheDocument();
    await act(async () => {});
  });

  it("starts with one wrong question and reveals verified answers only on request, hiding them on the next question", async () => {
    const course = makeCourse();
    render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    expect(screen.getByRole("heading", { name: choice.question })).toBeInTheDocument();
    expect(screen.queryByText("标准解析：记录表明发生变化。")).not.toBeInTheDocument();
    expect(screen.queryByText("正确选项")).not.toBeInTheDocument();
    expect(screen.queryByText("学生姓名")).not.toBeInTheDocument();
    expect(screen.queryByText("评分反馈说明")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "显示答案与解析" }));
    await screen.findByText("标准解析：记录表明发生变化。");
    expect(screen.getByText("正确选项")).toBeInTheDocument();
    expect(screen.getByText("B. 发生变化")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一题" }));
    expect(screen.getByRole("heading", { name: "依据第二份记录选择解释" })).toBeInTheDocument();
    expect(screen.queryByText("正确选项")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "显示答案与解析" })).toHaveAttribute("aria-expanded", "false");
  });

  it("preserves the selected question and reveal state while hidden, resized by its parent, or receiving new statistics", async () => {
    const course = makeCourse();
    const onBack = vi.fn();
    const { rerender } = render(<TeacherQuestionReview active course={course} onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "下一题" }));
    fireEvent.click(screen.getByRole("button", { name: "显示答案与解析" }));
    await screen.findByText("标准解析：记录表明发生变化。");
    rerender(<TeacherQuestionReview active={false} course={course} onBack={onBack} />);
    expect(screen.queryByRole("region", { name: "题目讲解" })).not.toBeInTheDocument();
    const updated = structuredClone(course);
    updated.students.push({ id: "s2", name: "新学生", joinedAt: "", stageProgress: {} });
    updated.aiLearningProgress!.s2 = structuredClone(updated.aiLearningProgress!.s1);
    rerender(<TeacherQuestionReview active course={updated} onBack={onBack} />);
    expect(screen.getByRole("heading", { name: "依据第二份记录选择解释" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "隐藏答案与解析" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("本题已提交 2 人 · 已评分 2 人")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回班级学情" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("scrolls user-selected questions into view without resetting reading position on parent or live-data updates", async () => {
    const course = makeCourse();
    const onBack = vi.fn();
    const { rerender } = render(<TeacherQuestionReview active course={course} onBack={onBack} />);
    const context = screen.getByText("第一节 · 观察证据 · 第 1 题").parentElement!;
    const scrollIntoView = vi.fn();
    Object.defineProperty(context, "scrollIntoView", { configurable: true, value: scrollIntoView });
    fireEvent.click(screen.getByRole("button", { name: "下一题" }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "start" }));
    expect(context).toHaveTextContent("第 2 题");
    scrollIntoView.mockClear();

    rerender(<TeacherQuestionReview active={false} course={course} onBack={onBack} />);
    rerender(<TeacherQuestionReview active course={course} onBack={onBack} />);
    const updated = structuredClone(course);
    updated.students.push({ id: "s2", name: "新学生", joinedAt: "", stageProgress: {} });
    updated.aiLearningProgress!.s2 = structuredClone(updated.aiLearningProgress!.s1);
    rerender(<TeacherQuestionReview active course={updated} onBack={onBack} />);
    await act(async () => { await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())); });
    expect(scrollIntoView).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "选择题目" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /依据观察记录选择解释/ }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "start" }));
    expect(context).toHaveTextContent("第 1 题");
  });

  it("uses the drawer for knowledge/section summaries and returns focus to its entry", async () => {
    render(<TeacherQuestionReview active course={makeCourse()} onBack={vi.fn()} />);
    const entry = screen.getByRole("button", { name: "选择题目" });
    fireEvent.click(entry);
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByText("各小节测验情况")).toBeInTheDocument();
    expect(within(drawer).getByText("知识点未达标率排名")).toBeInTheDocument();
    expect(within(drawer).getByText("已提交 1/1 人 · 完成率 100%")).toBeInTheDocument();
    expect(within(drawer).getByText("均分 0/20 分")).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole("button", { name: /依据第二份记录选择解释/ }));
    expect(screen.getByRole("heading", { name: "依据第二份记录选择解释" })).toBeInTheDocument();
    await waitFor(() => expect(entry).toHaveFocus());
  });

  it("shows pending questions only in all questions and never marks them as wrong", async () => {
    const course = makeCourse([choice]);
    course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0].gradingStatus = "pending";
    render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "当前范围暂无错题" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /全部题目/ }));
    expect(screen.getByRole("heading", { name: choice.question })).toBeInTheDocument();
    expect(screen.getByText(/待评 1 人，不计入错误人数/)).toBeInTheDocument();
    expect(screen.getByText("本题暂无有效评分。")).toBeInTheDocument();
    await act(async () => {});
  });

  it.each(["missing", "changed", "failed", "no-classroom"])("retains the submitted snapshot when the source is %s", async (mode) => {
    const course = makeCourse([choice]);
    if (mode === "missing") delete course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0].authoredQuestionFingerprint;
    if (mode === "changed" && resources.scenes[0].content.type === "quiz") resources.scenes[0].content.questions = [{ ...choice, answer: ["A"] }];
    if (mode === "failed") { resources.scenes = []; resources.error = "网络错误"; }
    if (mode === "no-classroom") { delete course.aiLearningClassroomId; resources.ready = false; resources.scenes = []; }
    render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "显示答案与解析" }));
    expect(screen.getByText("保存的参考说明")).toBeInTheDocument();
    expect(screen.getByText("保存的旧解析")).toBeInTheDocument();
    if (mode === "changed") await screen.findByText(/原题或采用的资料已更新/);
    if (mode === "missing") await screen.findByText(/历史作答未保存原题版本/);
    if (mode === "no-classroom") await screen.findByText(/未找到这份作答对应的原题/);
    if (mode === "failed") { fireEvent.click(screen.getByRole("button", { name: "重试加载原题" })); expect(resources.retry).toHaveBeenCalledOnce(); }
    expect(screen.queryByText("正确选项")).not.toBeInTheDocument();
    expect(screen.queryByText("标准解析：记录表明发生变化。")).not.toBeInTheDocument();
    await act(async () => {});
  });

  it("presents multiple-choice distributions without exposing the correct set until requested", async () => {
    const question = { ...choice, type: "multiple" as const, format: "multiple_choice" as const, answer: ["A", "B"] };
    const course = makeCourse([question]);
    course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0].rawAnswer = ["A", "B"];
    render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    expect(screen.getAllByText("1 人 · 100%")).toHaveLength(2);
    expect(screen.getByText(/各项占比之和可能超过 100%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "显示答案与解析" }));
    await waitFor(() => expect(screen.getAllByText("正确选项")).toHaveLength(2));
  });

  it("distinguishes legacy unmappable option text from actual blank answers", async () => {
    const course = makeCourse([choice]);
    const question = course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0];
    delete question.rawAnswer;
    question.answer = "A：保持不变";
    course.students.push({ id: "s2", name: "学生二", joinedAt: "", stageProgress: {} });
    course.aiLearningProgress!.s2 = structuredClone(course.aiLearningProgress!.s1);
    course.aiLearningProgress!.s2.knowledgeLectureAttempts![0].questions[0].answer = "";
    render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    expect(screen.getByText(/1 份已评分记录含无法匹配原选项的提交值/)).toBeInTheDocument();
    expect(screen.getByText("另有 1 份已评分的空白作答。")).toBeInTheDocument();
    expect(screen.getAllByText("0 人 · 0%")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "查看原始作答" }));
    expect(screen.getByText("A：保持不变")).toBeInTheDocument();
    expect(screen.getByText("未填写答案")).toBeInTheDocument();
    await act(async () => {});
  });

  it("renders matching candidates, real relationships and revealed canonical pairs", async () => {
    const question: QuizQuestion = { id: "matching", type: "matching", format: "matching", question: "为动作匹配含义", points: 10, knowledgePointIds: ["kp"],
      matchingPairs: [{ leftId: "L1", left: "输入", rightId: "R1", right: "接收数据" }, { leftId: "L2", left: "输出", rightId: "R2", right: "呈现结果" }],
      answer: ["L1:R1", "L2:R2"], analysis: "输入接收数据，输出呈现结果。" };
    const course = makeCourse([question]);
    course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0].rawAnswer = ["L1:R2", "L2:R1"];
    render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    expect(screen.getByLabelText("原题匹配项")).toBeInTheDocument();
    await screen.findByText("输入 → 呈现结果；输出 → 接收数据");
    expect(screen.queryByRole("heading", { name: "正确答案" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "显示答案与解析" }));
    expect(screen.getByText(/输入 → 接收数据/)).toBeInTheDocument();
    expect(screen.getByText("输入接收数据，输出呈现结果。")).toBeInTheDocument();
  });

  it.each(["fill_blank", "short_answer", "scenario_task"] as const)("shows saved %s text, source reference and analysis with math", async (format) => {
    const question: QuizQuestion = { id: "text", type: "short_answer", format, question: "解释公式 $x^2$", referenceAnswer: "标准参考答案", analysis: "标准题目解析", points: 10, knowledgePointIds: ["kp"] };
    const course = makeCourse([question]);
    course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0].answer = "我的原始回答";
    course.aiLearningProgress!.s1.knowledgeLectureAttempts![0].questions[0].rawAnswer = "我的原始回答";
    const { container } = render(<TeacherQuestionReview active course={course} onBack={vi.fn()} />);
    expect(container.querySelector(".katex")).not.toBeNull();
    expect(screen.getByText("未达标人数")).toBeInTheDocument();
    expect(screen.queryByText("标准参考答案")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "显示答案与解析" }));
    await screen.findByText("标准参考答案");
    expect(screen.getByText("标准题目解析")).toBeInTheDocument();
  });
});
