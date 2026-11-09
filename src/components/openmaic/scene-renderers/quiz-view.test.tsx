import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { QuizQuestion } from "@openmaic/lib/types/stage";
import type { KnowledgeLectureAttempt } from "@/lib/session/types";
import { KnowledgeLectureQuizLockProvider } from "@/components/openmaic-bridge/knowledge-lecture-quiz-lock";
import { I18nProvider } from "@openmaic/lib/hooks/use-i18n";
import { KNOWLEDGE_LECTURE_EXPLAIN_EVENT, QuizView } from "./quiz-view";
import { gradeShortAnswerQuestion } from "./quiz-grade-client";

vi.mock("./quiz-grade-client", () => ({ gradeShortAnswerQuestion: vi.fn() }));

describe("QuizView single-attempt review", () => {
  it("locates the next unanswered question and explains the submission boundary", async () => {
    const sceneId = "locate-unanswered";
    const scroll = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      const questions: QuizQuestion[] = [
        { id: "first", type: "short_answer", question: "第一个依据？", points: 1 },
        { id: "second", type: "short_answer", question: "第二个依据？", points: 1 },
      ];
      render(<I18nProvider><KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}><QuizView questions={questions} sceneId={sceneId} stagedPlayback /></KnowledgeLectureQuizLockProvider></I18nProvider>);
      fireEvent.click(screen.getByRole("button", { name: /开始答题|Start Quiz/ }));
      const inputs = await screen.findAllByRole("textbox");
      fireEvent.change(inputs[0], { target: { value: "第一项观察记录" } });
      await waitFor(() => expect(screen.getByText("提交后将保留首次答案，不能再次作答。")).toBeVisible());
      fireEvent.click(screen.getByRole("button", { name: "继续未答题" }));
      expect(document.activeElement).toHaveAttribute("data-quiz-question-id", "second");
      expect(scroll).toHaveBeenCalled();
    } finally { HTMLElement.prototype.scrollIntoView = original; localStorage.removeItem(`quizDraft:${sceneId}`); }
  });
  it("browses unanswered quiz questions and explanations without trusting or changing local answers", async () => {
    const sceneId = 'review-unanswered';
    const questions: QuizQuestion[] = [
      { id: 'choice', type: 'single', question: '哪项是原始证据？', options: [{ value: 'A', label: '观察记录' }, { value: 'B', label: '旧缓存选项' }], answer: ['A'], analysis: '观察记录保留直接证据。', points: 1 },
      { id: 'short', type: 'short_answer', question: '说明判断依据。', analysis: '解释证据与判断的关系。', points: 2 },
    ];
    localStorage.setItem(`quizAnswers:${sceneId}`, JSON.stringify({ choice: 'B', short: '其他学生缓存答案' }));
    localStorage.setItem(`quizResults:${sceneId}`, JSON.stringify([{ questionId: 'choice', status: 'incorrect', earned: 0 }]));
    localStorage.setItem(`quizDraft:${sceneId}`, JSON.stringify({ short: '未提交草稿' }));
    const localBefore = { ...localStorage };
    const complete = vi.fn();
    const explain = vi.fn();
    window.addEventListener('openmaic:playback-activity-complete', complete);
    window.addEventListener(KNOWLEDGE_LECTURE_EXPLAIN_EVENT, explain);
    const view = render(<I18nProvider><QuizView questions={questions} sceneId={sceneId} readOnly stagedPlayback /></I18nProvider>);
    expect(await screen.findByText('测验回看')).toBeTruthy();
    expect(screen.getByText('观察记录保留直接证据。')).toBeTruthy();
    expect(screen.getByText('解释证据与判断的关系。')).toBeTruthy();
    expect(screen.getByText('当时未提交本次测验，可浏览题目、参考答案和解析。')).toBeTruthy();
    expect(screen.queryByText('其他学生缓存答案')).toBeNull();
    expect(screen.queryByText('未提交草稿')).toBeNull();
    expect(screen.queryByText('你的选择')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /提交答案|Submit Answers|开始答题|Start Quiz|我已经理解|重试批阅/ })).toBeNull();
    expect(screen.getByRole('button', { name: /观察记录/ })).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: '助教讲解' })[0]);
    expect(explain).toHaveBeenCalledOnce();
    expect((explain.mock.calls[0][0] as CustomEvent).detail).toEqual({ sceneId, questionId: 'choice' });
    view.unmount();
    expect(complete).not.toHaveBeenCalled();
    expect({ ...localStorage }).toEqual(localBefore);
    window.removeEventListener('openmaic:playback-activity-complete', complete);
    window.removeEventListener(KNOWLEDGE_LECTURE_EXPLAIN_EVENT, explain);
    for (const prefix of ['quizAnswers:', 'quizResults:', 'quizDraft:']) localStorage.removeItem(prefix + sceneId);
  });

  it("updates review from authoritative attempts without releasing playback or regrading pending answers", async () => {
    const sceneId = 'review-server';
    const questions: QuizQuestion[] = [{ id: 'short', type: 'short_answer', question: '说明观察结果。', analysis: '复核观察证据。', points: 2 }];
    const attempt: KnowledgeLectureAttempt = { id: 'attempt-review', sectionId: 'section', quizOutlineId: 'outline-review', runtimeSceneId: 'old-id',
      submittedAt: '2026-10-01T00:00:00.000Z', score: 0, maxScore: 2, knowledgePointIds: [], questions: [
        { questionId: 'short', prompt: '说明观察结果。', answer: '当时我的答案', rawAnswer: '当时我的答案', points: 2, earned: 0,
          correct: null, gradingStatus: 'pending', feedback: '原来的批阅状态', knowledgePointIds: [] },
      ] };
    const complete = vi.fn();
    window.addEventListener('openmaic:playback-activity-complete', complete);
    const makeView = (attempts: Map<string, KnowledgeLectureAttempt>) => <I18nProvider>
      <KnowledgeLectureQuizLockProvider attemptsBySceneId={attempts}>
        <QuizView questions={questions} sceneId={sceneId} quizOutlineId="outline-review" readOnly stagedPlayback />
      </KnowledgeLectureQuizLockProvider>
    </I18nProvider>;
    const view = render(makeView(new Map()));
    expect(screen.queryByText('当时我的答案')).toBeNull();
    view.rerender(makeView(new Map([['outline-review', attempt]])));
    expect(screen.getByText('当时我的答案')).toBeTruthy();
    expect(screen.getByText('原来的批阅状态')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重试批阅|我已经理解/ })).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    view.unmount();
    window.removeEventListener('openmaic:playback-activity-complete', complete);
  });
  it("shows only the section score rather than a second percentage or raw score", () => {
    const sceneId = "weighted-report";
    const questions: QuizQuestion[] = [
      { id: "choice", type: "single", question: "选择", points: 15 },
      { id: "blank", type: "short_answer", format: "fill_blank", question: "填写", points: 10 },
      { id: "judge", type: "single", question: "判断", points: 10 },
    ];
    localStorage.setItem(`quizAnswers:${sceneId}`, JSON.stringify({ choice: "A", blank: "答案", judge: "true" }));
    localStorage.setItem(`quizResults:${sceneId}`, JSON.stringify([
      { questionId: "choice", correct: true, status: "correct", earned: 15 },
      { questionId: "blank", correct: null, status: "graded", earned: 10 },
      { questionId: "judge", correct: true, status: "correct", earned: 10 },
    ]));
    render(<I18nProvider><KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}>
      <QuizView questions={questions} sceneId={sceneId} />
    </KnowledgeLectureQuizLockProvider></I18nProvider>);
    expect(screen.getByText(/\/ 35 (Points|pts|分)/)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "100%" })).toBeNull();
    expect(screen.queryByText(/Raw points|原始得分/)).toBeNull();
    localStorage.removeItem(`quizAnswers:${sceneId}`);
    localStorage.removeItem(`quizResults:${sceneId}`);
  });
  it("releases submission before delayed grading and waits for review confirmation", async () => {
    const sceneId = "staged-delay-quiz";
    const questions: QuizQuestion[] = [{
      id: "short-1",
      type: "short_answer",
      format: "fill_blank",
      question: "实验中需要控制什么？",
      points: 10,
      analysis: "需要控制其他可能影响结果的条件。",
    }];
    let finishGrading!: (result: Awaited<ReturnType<typeof gradeShortAnswerQuestion>>) => void;
    vi.mocked(gradeShortAnswerQuestion).mockImplementationOnce(() => new Promise((resolve) => {
      finishGrading = resolve;
    }));
    const events: string[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent<{ purpose: string }>).detail.purpose);
    window.addEventListener("openmaic:playback-activity-complete", listener);

    render(
      <I18nProvider>
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}>
          <QuizView questions={questions} quizOutlineId="staged-delay" sceneId={sceneId} stagedPlayback />
        </KnowledgeLectureQuizLockProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /开始答题|Start Quiz/ }));
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "其他变量" } });
    fireEvent.click(screen.getByRole("button", { name: /提交答案|Submit Answers/ }));
    expect(events).toEqual(["quiz-submit"]);
    expect(await screen.findByText("正在批阅")).toBeTruthy();

    finishGrading({ questionId: "short-1", correct: null, status: "graded", earned: 10, aiComment: "正确" });
    await waitFor(() => expect(screen.getByText("Quiz Report")).toBeTruthy());
    expect(events).toEqual(["quiz-submit"]);
    fireEvent.click(screen.getByRole("button", { name: "我已经理解，可以继续" }));
    expect(events).toEqual(["quiz-submit", "quiz"]);

    window.removeEventListener("openmaic:playback-activity-complete", listener);
    localStorage.removeItem(`quizAnswers:${sceneId}`);
    localStorage.removeItem(`quizResults:${sceneId}`);
  });

  it("restores an already submitted staged quiz at the review gate", async () => {
    const sceneId = "staged-restored-quiz";
    const questions: QuizQuestion[] = [{
      id: "choice-1", type: "single", format: "single_choice", question: "哪项是前提？",
      options: [{ value: "A", label: "观察证据" }, { value: "B", label: "猜测" }],
      answer: ["A"], analysis: "观察证据是前提。", points: 1,
    }];
    localStorage.setItem(`quizAnswers:${sceneId}`, JSON.stringify({ "choice-1": "A" }));
    localStorage.setItem(`quizResults:${sceneId}`, JSON.stringify([{
      questionId: "choice-1", correct: true, status: "correct", earned: 1,
    }]));
    const events: string[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent<{ purpose: string }>).detail.purpose);
    window.addEventListener("openmaic:playback-activity-complete", listener);

    render(
      <I18nProvider>
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}>
          <QuizView questions={questions} quizOutlineId="staged-restored" sceneId={sceneId} stagedPlayback />
        </KnowledgeLectureQuizLockProvider>
      </I18nProvider>,
    );

    expect(await screen.findByText("Quiz Report")).toBeTruthy();
    expect(events).toEqual(["quiz-submit"]);
    fireEvent.click(screen.getByRole("button", { name: "我已经理解，可以继续" }));
    expect(events).toEqual(["quiz-submit", "quiz"]);

    window.removeEventListener("openmaic:playback-activity-complete", listener);
    localStorage.removeItem(`quizAnswers:${sceneId}`);
    localStorage.removeItem(`quizResults:${sceneId}`);
  });
  it("renders ordinary checks as direct choices and a one-line fill input", async () => {
    const questions: QuizQuestion[] = [
      {
        id: "single-1",
        type: "single",
        format: "single_choice",
        question: "训练集的主要用途是什么？",
        options: [{ value: "A", label: "学习模型参数" }, { value: "B", label: "最终独立评估" }],
        answer: ["A"],
        points: 10,
      },
      {
        id: "judge-1",
        type: "single",
        format: "true_false",
        question: "测试集可以反复用于调参。",
        options: [{ value: "true", label: "正确" }, { value: "false", label: "错误" }],
        answer: ["false"],
        points: 10,
      },
      {
        id: "blank-1",
        type: "short_answer",
        format: "fill_blank",
        question: "测试集用于____模型的泛化表现。",
        commentPrompt: "填写一个短语即可。",
        points: 10,
      },
      {
        id: "multiple-1",
        type: "multiple",
        format: "multiple_choice",
        question: "哪些做法能保持测试集独立？",
        options: [{ value: "A", label: "只在最终评估时使用" }, { value: "B", label: "每轮调参后都查看结果" }, { value: "C", label: "调参阶段使用验证集" }],
        answer: ["A", "C"],
        points: 10,
      },
      {
        id: "scenario-1",
        type: "short_answer",
        format: "scenario_task",
        question: "为一个小型研究设计数据划分方案。",
        commentPrompt: "说明判断和依据。",
        points: 10,
      },
    ];

    render(
      <I18nProvider>
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}>
          <QuizView questions={questions} quizOutlineId="quiz-objective" sceneId="scene-objective" />
        </KnowledgeLectureQuizLockProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /开始答题|Start Quiz/ }));
    expect(await screen.findByRole("button", { name: /学习模型参数/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /错误/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /只在最终评估时使用/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByPlaceholderText("填写关键概念或关系").tagName).toBe("INPUT");
    expect(screen.getByPlaceholderText("写出你的判断、依据和解决思路").tagName).toBe("TEXTAREA");
    expect(screen.queryByRole("textbox", { name: /理由/ })).toBeNull();
  });

  it("shows answered progress, keeps the answer key hidden, and restores a saved draft", async () => {
    const questions: QuizQuestion[] = [{
      id: "progress-1",
      type: "single",
      format: "single_choice",
      question: "哪组数据用于学习模型参数？",
      options: [{ value: "A", label: "训练集" }, { value: "B", label: "测试集" }],
      answer: ["A"],
      analysis: "训练集用于学习参数，测试集用于独立评估。",
      points: 10,
    }];
    localStorage.setItem("quizDraft:scene-draft", JSON.stringify({ "progress-1": "A" }));

    render(
      <I18nProvider>
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}>
          <QuizView questions={questions} quizOutlineId="quiz-draft" sceneId="scene-draft" />
        </KnowledgeLectureQuizLockProvider>
      </I18nProvider>,
    );

    expect(screen.queryByText("训练集用于学习参数，测试集用于独立评估。")).toBeNull();
    expect(screen.queryByText("正确答案")).toBeNull();
    expect(await screen.findByText("已完成 1 / 1")).toBeTruthy();
    expect(screen.getByText("已全部完成")).toBeTruthy();
    expect(screen.getByRole("button", { name: /训练集/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Submit Answers|提交答案/ })).not.toBeDisabled();

    localStorage.removeItem("quizDraft:scene-draft");
  });

  it("restores the server submission as read-only and never renders a retry action", () => {
    const questions = [{
      id: "question-1",
      type: "short_answer",
      question: "什么是变量关系？",
      points: 10,
      analysis: "说明变量之间的变化关系。",
    }] as QuizQuestion[];
    const attempt: KnowledgeLectureAttempt = {
      id: "attempt-1",
      sectionId: "section-1",
      quizOutlineId: "quiz-1",
      runtimeSceneId: "old-runtime-scene",
      submittedAt: "2026-09-01T10:00:00.000Z",
      score: 4,
      maxScore: 10,
      knowledgePointIds: ["kp-1"],
      questions: [{
        questionId: "question-1",
        prompt: "什么是变量关系？",
        answer: "首次提交的答案",
        points: 10,
        earned: 4,
        correct: false,
        feedback: "需要说明变化方向",
        referenceAnswer: "因变量随自变量变化",
        knowledgePointIds: ["kp-1"],
      }],
    };
    const attempts = new Map([["quiz-1", attempt]]);
    const completionListener = vi.fn();
    window.addEventListener("openmaic:playback-activity-complete", completionListener);

    render(
      <I18nProvider>
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={attempts}>
          <QuizView questions={questions} quizOutlineId="quiz-1" sceneId="new-runtime-scene" />
        </KnowledgeLectureQuizLockProvider>
      </I18nProvider>,
    );

    expect(screen.getByText("首次提交的答案")).toBeTruthy();
    expect(screen.getByText("本小节测验仅可作答一次")).toBeTruthy();
    expect(screen.queryByText("重做")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "我已经理解，可以继续" }));
    expect(completionListener).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "已确认理解" })).toBeDisabled();
    window.removeEventListener("openmaic:playback-activity-complete", completionListener);
  });

  it("supports dragging an assigned card back to the pool before grading", async () => {
    const questions: QuizQuestion[] = [{
      id: "matching-1",
      type: "matching",
      format: "matching",
      question: "匹配数据角色与用途",
      matchingPairs: [
        { leftId: "L1", left: "训练集", rightId: "R1", right: "学习参数" },
        { leftId: "L2", left: "测试集", rightId: "R2", right: "独立评估" },
      ],
      answer: ["L1:R1", "L2:R2"],
      analysis: "训练用于学习，测试用于独立评估。",
      points: 10,
    }];

    render(
      <I18nProvider>
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={new Map()}>
          <QuizView questions={questions} quizOutlineId="quiz-matching" sceneId="scene-matching" />
        </KnowledgeLectureQuizLockProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start Quiz" }));
    fireEvent.click(await screen.findByRole("button", { name: "选择匹配项 学习参数" }));
    fireEvent.click(screen.getByRole("button", { name: "匹配到 训练集" }));

    const transferValues = new Map<string, string>();
    const dataTransfer = {
      effectAllowed: "none",
      getData: vi.fn((type: string) => transferValues.get(type) ?? ""),
      setData: vi.fn((type: string, data: string) => transferValues.set(type, data)),
      setDragImage: vi.fn(),
    };
    fireEvent.dragStart(screen.getByLabelText("移动匹配项 学习参数"), { dataTransfer });
    expect(dataTransfer.setDragImage).toHaveBeenCalledOnce();
    fireEvent.drop(screen.getByLabelText("待选匹配项"), { dataTransfer });
    expect(screen.getByRole("button", { name: "选择匹配项 学习参数" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "选择匹配项 学习参数" }));
    fireEvent.click(screen.getByRole("button", { name: "匹配到 训练集" }));
    fireEvent.click(screen.getByRole("button", { name: "选择匹配项 独立评估" }));
    fireEvent.click(screen.getByRole("button", { name: "匹配到 测试集" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit Answers" }));

    await waitFor(() => expect(screen.getByText("Quiz Report")).toBeTruthy());
    expect(screen.getByText("训练集")).toBeTruthy();
    expect(screen.getByText("训练用于学习，测试用于独立评估。")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "配对结果 训练集" })).getByText("匹配正确")).toBeTruthy();
    expect(screen.queryByLabelText("待选匹配项")).toBeNull();
    expect(screen.queryByRole("button", { name: /匹配到/ })).toBeNull();
  });

  it("pairs from the target picker, moves used cards, replaces and removes matches without dragging", async () => {
    const sceneId = 'matching-target-picker';
    const questions: QuizQuestion[] = [{
      id: 'matching-picker', type: 'matching', format: 'matching', question: '匹配数据角色与用途', points: 2,
      matchingPairs: [
        { leftId: 'L1', left: '训练集：用已标记样本学习模型参数，并保留完整的训练记录。', rightId: 'R1', right: '学习参数' },
        { leftId: 'L2', left: '测试集：在训练结束后，用未参与训练的样本独立评估效果。', rightId: 'R2', right: '独立评估' },
      ],
      answer: ['L1:R1', 'L2:R2'],
    }];
    const [first, second] = questions[0].matchingPairs!;
    render(<I18nProvider><QuizView questions={questions} sceneId={sceneId} /></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: /开始答题|Start Quiz/ }));
    const firstTarget = await screen.findByRole('button', { name: `匹配到 ${first.left}` });
    fireEvent.click(firstTarget);
    let picker = within(screen.getByRole('dialog', { name: '选择匹配项' }));
    expect(picker.getByText(first.left)).toBeVisible();
    fireEvent.click(picker.getByRole('button', { name: '选择匹配项 学习参数' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(firstTarget).toHaveTextContent('学习参数');
    expect(firstTarget).toHaveAccessibleDescription('学习参数');
    expect(document.activeElement).toBe(firstTarget);

    fireEvent.click(screen.getByRole('button', { name: `匹配到 ${second.left}` }));
    picker = within(screen.getByRole('dialog', { name: '选择匹配项' }));
    expect(picker.getByText('已用于第 1 项，选择后移至此处')).toBeVisible();
    expect(picker.getByRole('button', { name: '选择匹配项 学习参数' })).toHaveAccessibleDescription('已用于第 1 项，选择后移至此处');
    fireEvent.click(picker.getByRole('button', { name: '选择匹配项 学习参数' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(firstTarget).toHaveTextContent('点击选择或拖入卡片');
    expect(screen.getByRole('button', { name: `匹配到 ${second.left}` })).toHaveTextContent('学习参数');

    fireEvent.click(screen.getByRole('button', { name: '选择匹配项 独立评估' }));
    fireEvent.click(screen.getByRole('button', { name: `匹配到 ${second.left}` }));
    expect(screen.getByRole('button', { name: '选择匹配项 学习参数' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: `移除与 ${second.left} 的匹配` }));
    expect(screen.getByRole('button', { name: '选择匹配项 独立评估' })).toBeVisible();
    expect(screen.getByText('已匹配 0 / 2')).toBeVisible();

    // Foreign drag payloads must not create unrenderable answers.
    fireEvent.drop(screen.getByRole('group', { name: '配对题目 1' }), {
      dataTransfer: { getData: () => 'unknown-option' },
    });
    expect(screen.getByText('已匹配 0 / 2')).toBeVisible();
    localStorage.removeItem(`quizDraft:${sceneId}`);
  });

  it("distinguishes submitted matches from corrections and reveals unanswered references in read-only review", () => {
    const sceneId = "matching-review-feedback";
    const questions: QuizQuestion[] = [{
      id: "matching-review", type: "matching", format: "matching", question: "匹配数据角色与用途", points: 4,
      matchingPairs: [
        { leftId: "L1", left: "训练集", rightId: "R1", right: "学习参数" },
        { leftId: "L2", left: "测试集", rightId: "R2", right: "独立评估" },
      ],
      answer: ["L1:R1", "L2:R2"],
    }];
    localStorage.setItem(`quizAnswers:${sceneId}`, JSON.stringify({ "matching-review": ["L1:R2"] }));
    localStorage.setItem(`quizResults:${sceneId}`, JSON.stringify([
      { questionId: "matching-review", correct: false, status: "incorrect", earned: 0 },
    ]));
    render(<I18nProvider><QuizView questions={questions} sceneId={sceneId} /></I18nProvider>);

    const wrongMatch = within(screen.getByRole("group", { name: "配对结果 训练集" }));
    expect(wrongMatch.getByText("你的匹配 · 需调整")).toBeTruthy();
    expect(wrongMatch.getByText("独立评估")).toBeTruthy();
    expect(wrongMatch.getByText("正确匹配")).toBeTruthy();
    expect(wrongMatch.getByText("学习参数")).toBeTruthy();
    const unanswered = within(screen.getByRole("group", { name: "配对结果 测试集" }));
    expect(unanswered.getByText("未作答")).toBeTruthy();
    expect(unanswered.getByText("正确匹配")).toBeTruthy();
    expect(unanswered.getByText("独立评估")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /匹配到|选择匹配项/ })).toBeNull();
    expect(screen.queryByText("放置匹配项")).toBeNull();
    localStorage.removeItem(`quizAnswers:${sceneId}`);
    localStorage.removeItem(`quizResults:${sceneId}`);
  });
});
