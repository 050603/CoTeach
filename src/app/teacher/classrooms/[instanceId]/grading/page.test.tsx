import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ProjectGradingPage from "./page";
import type { ProjectGrade, ProjectGradeArtifact } from "@/lib/evaluation/project-grade-contract";

vi.mock("next/navigation", () => ({
  useParams: () => ({ instanceId: "run" }),
  useSearchParams: () => new URLSearchParams("participationId=member"),
}));
vi.mock("@/components/platform/teacher-shell", () => ({
  TeacherPlatformPage: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
  TeacherPlatformHeader: ({ backHref }: { backHref: string }) => <a href={backHref}>返回教学班</a>,
}));
vi.mock("./submission-preview", () => ({ SubmissionPreview: ({ artifact }: { artifact: ProjectGradeArtifact }) => <p>{artifact.title}正文</p> }));
afterEach(() => vi.unstubAllGlobals());

it("grades the latest version, keeps separate drafts, and reloads after a publication conflict", async () => {
  const first: ProjectGrade = { status: "published", artifactVersionId: "old", score: 69, processScore: 0, comment: "", version: 1, updatedAt: "2026-01-01T00:00:00Z" };
  let grade = first;
  const dates = ["2026-02-01T00:00:00Z", "2025-12-01T00:00:00Z"];
  const artifacts = ["new", "old"].map((id, i) => ({ versionId: id, sequence: 2-i, type: "DOCUMENT_ARCHIVE", stageKey: "make", title: id === "new" ? "新版" : "旧版", submittedAt: dates[i], fileUrl: null, fileName: null, uploadId: null, mimeType: "text/html", sourceHtml: "<p>正文</p>" }));
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const participant = { participationId: "member", studentId: "student", username: "202601", studentName: "李明", artifactCount: 2, latestSubmittedAt: dates[0], grade };
    if (init.method === "POST") {
      requests.push(JSON.parse(String(init.body)));
      if (requests.length === 1) {
        grade = { ...first, version: 2, score: 70 };
        return Response.json({ message: "评分已由另一位教师更新。" }, { status: 409 });
      }
      grade = { ...first, version: 3, score: 88, processScore: 0, artifactVersionId: "new" };
      return Response.json({ grade });
    }
    return Response.json(url.searchParams.has("participationId") ? { participant, processReport: null, processSummary: ["完成实验记录"], artifacts }
      : { instance: { id: "run", title: "探究课堂", offeringId: "class" }, participants: [participant] });
  });
  render(<ProjectGradingPage/>);
  expect(await screen.findByText("新版正文")).toBeVisible();
  expect(screen.getByText(/当前为新提交/)).toBeVisible();
  expect(screen.getByRole("link", { name: "返回教学班" })).toHaveAttribute("href", "/teacher/classes/class");
  const score = () => screen.getByRole("spinbutton", { name: "项目成果评分" });
  expect(score()).toHaveValue(null);
  expect(screen.getByRole("spinbutton", { name: "过程性评分（选填）" })).toHaveValue(0);
  fireEvent.change(score(), { target: { value: "88" } });
  fireEvent.click(screen.getByRole("button", { name: "查看已评作品" }));
  expect(score()).toHaveValue(69);
  fireEvent.change(screen.getByRole("combobox", { name: "提交版本" }), { target: { value: "new" } });
  expect(score()).toHaveValue(88);
  fireEvent.click(screen.getByRole("button", { name: "更新并发布评分" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("评分已由另一位教师更新");
  expect(score()).toHaveValue(88);
  fireEvent.click(screen.getByRole("button", { name: "载入最新评分" }));
  await screen.findByText("新版正文");
  fireEvent.change(score(), { target: { value: "88" } });
  fireEvent.click(screen.getByRole("button", { name: "更新并发布评分" }));
  expect(await screen.findByText("评分已发布，学生可以查看。")).toBeVisible();
  expect(requests).toEqual([1, 2].map(version => ({ participationId: "member", artifactVersionId: "new", version, score: 88, processScore: 0, comment: "" })));
});
