import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TeacherPresentationActionsProvider } from "@/components/classroom/teacher-presentation-actions";
import type { Course } from "@/lib/session/types";
import { deriveProjectPracticeRows } from "@/lib/classroom/project-practice-analytics";
import { projectPracticeSummaryRow } from "@/lib/project-practice/practice-read-contract";
import { AiCollaborationTeacherMonitor } from "./ai-collaboration-monitor";
// Keep the real read-only renderer, with compilation outside UI deadlines.
beforeAll(async () => { await import('@/components/teacher/rich-document-preview-content'); });
vi.mock("./use-project-practice-read", () => ({
  useProjectPracticeSummary: (course: Course) => ({ data: { rows: deriveProjectPracticeRows(course).map(row => projectPracticeSummaryRow(row)) }, error: "", loading: false }),
  useProjectPracticeStudentDetail: (course: Course, studentId: string) => ({ data: { row: deriveProjectPracticeRows(course).find(row => row.student.id === studentId) }, error: "", loading: false }),
}));
const course = { id: "course-1", students: [{ id: "student-1", name: "小明" }], groups: [], submissions: [], aiContributions: [] } as unknown as Course;
describe("practice projection", () => {
  it("preserves the artifact list's version count when analytics deduplicates a shared submit timestamp", async () => {
    const current = {
      ...course, currentStageIndex: 2, pblConfig: { makeArtifactMode: "document" },
      submissions: [{ id: "work", courseId: course.id, studentId: "student-1", stageKey: "make", type: "document", status: "draft", title: "方案", content: "<p>继续修改的方案</p>", createdAt: "2026-10-01", updatedAt: "2026-10-01" }],
      projectDocumentVersions: [1, 2].map(sequence => ({ id: `version-${sequence}`, courseId: course.id, studentId: "student-1", submissionId: "work", stageKey: "make", sequence, sourceVersion: sequence, title: "已提交方案", sourceHtml: "<p>已提交的方案</p>", status: "submitted", createdAt: "2026-10-01T00:00:00Z", submittedAt: "2026-10-01T00:00:00Z" })),
    } as Course;
    expect(deriveProjectPracticeRows(current)[0].submissionCount).toBe(1);
    render(<AiCollaborationTeacherMonitor course={current} showStudentWork />);
    expect(screen.getByRole("button", { name: /小明/ })).toHaveTextContent("已提交 2 次");
    fireEvent.click(screen.getByRole("button", { name: /小明/ }));
    expect(await screen.findByText("继续修改的方案")).toBeInTheDocument();
    expect(screen.getByText("提交记录与文件 · 2 次提交")).toBeInTheDocument();
  });

  it("requires explicit artifact selection and never includes AI conversations in the projected artifact", async () => {
    const projectedCourse = {
      ...course,
      stages: [{ key: "make", label: "项目实践", view: "ai-collaboration", description: "比较实验数据并提交方案。" }],
      currentStageIndex: 0,
      pblConfig: { makeArtifactMode: "document" },
      content: { teachingOutline: [] },
      submissions: [{ id: "work-1", studentId: "student-1", stageKey: "make", type: "document", title: "学生方案", content: "<p>已经选中的公开作品</p>", updatedAt: "2026-09-01T01:00:00.000Z" }],
      aiInteractionEvents: [{ id: "private-1", courseId: "course-1", studentId: "student-1", stageKey: "make", source: "sidebar", eventType: "request", actorRole: "student", content: "不应投影的私人提问", createdAt: "2026-09-01T01:00:00.000Z" }],
    } as unknown as Course;
    const { rerender } = render(<AiCollaborationTeacherMonitor course={projectedCourse} presentation="teaching" />, { wrapper: ({ children }) => <TeacherPresentationActionsProvider target={document.body}>{children}</TeacherPresentationActionsProvider> });
    expect(screen.getByText("比较实验数据并提交方案。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /外部内容提醒/ })).toBeNull();
    expect(screen.getByText("小明")).not.toBeVisible();
    expect(screen.queryByText("已经选中的公开作品")).toBeNull();
    rerender(<AiCollaborationTeacherMonitor course={projectedCourse} presentation="teaching" showStudentWork />);
    expect(screen.queryByRole("region", { name: "当前阶段任务" })).toBeNull();
    expect(screen.queryByText("已经选中的公开作品")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /小明/ }));
    expect(await screen.findByText("已经选中的公开作品")).toBeTruthy();
    expect(screen.queryByText("不应投影的私人提问")).toBeNull();
    expect(screen.queryByText("学生与 AI 协作对话")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索展示学生" }), { target: { value: "小明" } });
    const content = screen.getByRole("region", { name: "小明的成果内容" });
    content.scrollTop = 128;
    fireEvent.scroll(content);
    rerender(<AiCollaborationTeacherMonitor course={{ ...projectedCourse, stageVersion: 2 }} presentation="teaching" showStudentWork />);
    expect(screen.getByRole("textbox", { name: "搜索展示学生" })).toHaveValue("小明");
    expect(screen.getByRole("region", { name: "小明的成果内容" }).scrollTop).toBe(128);
    rerender(<AiCollaborationTeacherMonitor course={projectedCourse} presentation="analytics" />);
    rerender(<AiCollaborationTeacherMonitor course={projectedCourse} presentation="teaching" showStudentWork />);
    expect(screen.getByText("已经选中的公开作品")).toBeTruthy();
    rerender(<AiCollaborationTeacherMonitor course={projectedCourse} presentation="workspace" />);
    expect(screen.queryByRole("button", { name: /外部内容提醒/ })).toBeNull();
    rerender(<AiCollaborationTeacherMonitor course={projectedCourse} presentation="teaching" showStudentWork />);
    expect(screen.queryByRole("button", { name: /外部内容提醒/ })).toBeNull();
    expect(screen.getByText("已经选中的公开作品")).toBeTruthy();
  });
});
