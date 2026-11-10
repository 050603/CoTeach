import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";

const lesson = vi.hoisted(() => ({ load: vi.fn(), ready: undefined as (() => void) | undefined }));
vi.mock("./ai-learning", async () => {
  lesson.load();
  await new Promise<void>(resolve => { lesson.ready = resolve; });
  return { AiLearningView: ({ course }: { course: Course }) => <div>知识讲授：{course.name}</div> };
});
vi.mock("./experiment-posttest", () => ({ ExperimentPosttestStudentView: () => <div>后测</div> }));
vi.mock("./showcase-reporting", () => ({ NewShowcaseStudentView: () => <div>汇报</div> }));
vi.mock("@/components/evaluation/student-evaluation", () => ({ StudentPblEvaluation: () => <div>评价</div> }));
vi.mock("@/components/classroom/simple-stage-resources", () => ({ SimplifiedStudentStageView: () => <div>项目启动</div> }));

import { StudentStageView } from "./stage-dispatcher";

afterEach(cleanup);

describe("student stage loading", () => {
  it("keeps launch available before loading the lesson and follows the latest stage while loading", async () => {
    const course = { id: "course", name: "原课堂", currentStageIndex: 0,
      stages: [{ key: "launch", view: "simple-resource" }, { key: "ai-learning", view: "ai-learning" }],
    } as Course;
    const view = render(<StudentStageView course={course} view="simple-resource" />);
    await act(async () => {});
    expect(screen.getByText("项目启动")).toBeTruthy();
    expect(lesson.load).not.toHaveBeenCalled();

    view.rerender(<StudentStageView course={{ ...course, currentStageIndex: 1 }} view="ai-learning" />);
    expect(screen.getByRole("status").textContent).toContain("正在加载知识讲授课堂");
    await waitFor(() => expect(lesson.load).toHaveBeenCalledOnce());
    view.rerender(<StudentStageView course={course} view="simple-resource" />);
    await act(async () => { lesson.ready!(); });
    expect(screen.getByText("项目启动")).toBeTruthy();
    expect(screen.queryByText("知识讲授：原课堂")).toBeNull();

    view.rerender(<StudentStageView course={{ ...course, name: "最新课堂", currentStageIndex: 1 }} view="ai-learning" />);
    expect(await screen.findByText("知识讲授：最新课堂")).toBeTruthy();
    expect(lesson.load).toHaveBeenCalledOnce();
  });
});
