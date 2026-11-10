import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";

const lesson = vi.hoisted(() => ({ load: vi.fn(), mounted: vi.fn() }));
vi.mock("./experiment-posttest", () => ({ ExperimentPosttestStudentView: () => null }));
vi.mock("./showcase-reporting", () => ({ NewShowcaseStudentView: () => null }));
vi.mock("@/components/evaluation/student-evaluation", () => ({ StudentPblEvaluation: () => null }));
vi.mock("@/components/classroom/simple-stage-resources", () => ({ SimplifiedStudentStageView: () => <div>项目启动</div> }));

const course = {
  id: "course", name: "当前课堂", status: "teaching", currentStageIndex: 0,
  aiLearningClassroomId: "classroom",
  stages: [{ key: "launch", view: "simple-resource" }, { key: "ai-learning", view: "ai-learning" }],
} as Course;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  lesson.load.mockReset().mockResolvedValue(undefined);
  lesson.mounted.mockClear();
  vi.doMock("./ai-learning", async () => {
    await lesson.load();
    return { AiLearningView: ({ course }: { course: Course }) => {
      lesson.mounted();
      return <div>知识讲授：{course.name}</div>;
    } };
  });
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("launch lesson preparation", () => {
  it.each(["hidden", "offline", "saveData"])("skips background download when %s at timer execution but still loads on lesson entry", async condition => {
    const { StudentStageView } = await import("./stage-dispatcher");
    const view = render(<StudentStageView course={course} view="simple-resource" prepareLesson />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    if (condition === "hidden") vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    if (condition === "offline") vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    if (condition === "saveData") vi.stubGlobal("navigator", { onLine: true, connection: { saveData: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(lesson.load).not.toHaveBeenCalled();
    await act(async () => {
      view.rerender(<StudentStageView course={{ ...course, currentStageIndex: 1 }} view="ai-learning" prepareLesson />);
      await vi.dynamicImportSettled();
    });
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(screen.getByText("知识讲授：当前课堂")).toBeTruthy();
    expect(lesson.load).toHaveBeenCalledOnce();
  });

  it("waits for launch rendering, downloads only the module, and reuses it on stage entry", async () => {
    const { StudentStageView } = await import("./stage-dispatcher");
    const view = render(<StudentStageView course={course} view="simple-resource" prepareLesson />);
    expect(screen.getByText("项目启动")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_999); });
    expect(lesson.load).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await vi.dynamicImportSettled();
    expect(lesson.load).toHaveBeenCalledOnce();
    expect(lesson.mounted).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => {
      view.rerender(<StudentStageView course={{ ...course, name: "最新课堂", currentStageIndex: 1 }} view="ai-learning" prepareLesson />);
      await vi.dynamicImportSettled();
    });
    expect(screen.getByText("知识讲授：最新课堂")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(lesson.load).toHaveBeenCalledOnce();
  });

  it.each([
    { label: "identity not ready", prepare: false, value: course },
    { label: "no classroom material", prepare: true, value: { ...course, aiLearningClassroomId: undefined } },
    { label: "not teaching", prepare: true, value: { ...course, status: "finished" } },
    { label: "another stage", prepare: true, value: { ...course, currentStageIndex: 1 } },
    { label: "no lecture stage", prepare: true, value: { ...course, stages: course.stages.slice(0, 1) } },
  ])("does not prepare when $label", async ({ prepare, value }) => {
    const { StudentStageView } = await import("./stage-dispatcher");
    render(<StudentStageView course={value as Course} view="simple-resource" prepareLesson={prepare} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(lesson.load).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["unmount", "identity", "course", "stage"])("cancels the pending timer on %s change", async change => {
    const { StudentStageView } = await import("./stage-dispatcher");
    const view = render(<StudentStageView course={course} view="simple-resource" prepareLesson />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    if (change === "unmount") view.unmount();
    else view.rerender(<StudentStageView course={{ ...course,
      id: change === "course" ? "other" : course.id,
      currentStageIndex: change === "stage" ? 1 : 0,
    }} view="simple-resource" prepareLesson={change !== "identity"} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(lesson.load).not.toHaveBeenCalled();
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(lesson.load).not.toHaveBeenCalled();
  });

  it("keeps launch usable after a failed download and retries when the student enters the lesson", async () => {
    lesson.load.mockRejectedValueOnce(new Error("ChunkLoadError"));
    const { StudentStageView } = await import("./stage-dispatcher");
    const view = render(<StudentStageView course={course} view="simple-resource" prepareLesson />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await vi.dynamicImportSettled();
    expect(lesson.load).toHaveBeenCalledOnce();
    expect(screen.getByText("项目启动")).toBeTruthy();
    expect(lesson.mounted).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    // Vitest retains failed mock factories; replace that transport failure to
    // model a chunk becoming available again without reloading the dispatcher.
    vi.doMock("./ai-learning", () => {
      lesson.load();
      return { AiLearningView: () => <div>恢复后的知识讲授</div> };
    });
    await act(async () => {
      view.rerender(<StudentStageView course={{ ...course, currentStageIndex: 1 }} view="ai-learning" prepareLesson />);
      await vi.dynamicImportSettled();
    });
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(screen.getByText("恢复后的知识讲授")).toBeTruthy();
    expect(lesson.load).toHaveBeenCalledTimes(2);
  });
});
