import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import { designCallLabel, FastCourseGenerator } from "./fast-course-generator";
import { emptyResourcePackageDraft } from "@/lib/resource-package/types";
import { courseGenerationDraftKey, courseGenerationSettingsKey } from "@/lib/teacher/course-generation-draft";

function confirmedPackageJob() {
  const draft = emptyResourcePackageDraft();
  return { id: "package-job", status: "ready", progress: 100, message: "已确认", package: {
    schemaVersion: 1 as const, id: "package-1", revision: 3, confirmedAt: "2026-09-12T00:00:00Z",
    source: { id: "upload-package", fileName: "教学资源.zip", url: "/api/uploads/upload-package" }, documents: {},
    draft: { ...draft, courseName: "机器学习", grade: "高中", drivingQuestion: "如何设计可靠的分类器？", learningObjectives: ["验证模型"], expectedOutcome: "分类模型", knowledgePoints: [{ name: "分类", description: "", subPoints: [] }], totalMinutes: 135, stages: draft.stages.map((stage, index) => ({ ...stage, durationMin: [15, 30, 60, 20, 10][index] })) },
  } };
}

function courseWithPackage(id: string) {
  const course = createPblTemplateCourse(id);
  course.content.resourcePackage = confirmedPackageJob().package;
  return course;
}

const push = vi.fn();
const replace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
}));

describe("FastCourseGenerator knowledge references", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("enters the ZIP upload page through the corner menu and restores the selected view", async () => {
    const mutations: Array<{ url: string; body: BodyInit | null | undefined }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init?: RequestInit) => {
      if (init?.method === "POST") mutations.push({ url: String(url), body: init.body });
      if (String(url) === "/api/uploads") return Response.json({ id: "uploaded-package" });
      return Response.json({ backgroundEnabled: true, job: null, textbooks: [] });
    }));
    const props = { course: { id: "new-mode-course" } as Course, teacherId: "teacher-1", onOpenDetailed: vi.fn(), simplified: true };
    const first = render(<FastCourseGenerator {...props} />);
    expect(await screen.findByRole("textbox", { name: "课程想法" })).toBeEnabled();
    expect(screen.queryByRole("menuitem", { name: "导入交接包" })).toBeNull();
    expect(screen.queryByLabelText("上传课堂资源包")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "更多备课操作" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "导入交接包" }));
    const upload = screen.getByLabelText("上传课堂资源包") as HTMLInputElement;
    await waitFor(() => expect(upload).toBeEnabled());
    expect(screen.getByRole("heading", { name: "上传课程资源包" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "课程想法" })).toBeNull();
    fireEvent.change(upload, { target: { files: [] } });
    expect(screen.getByRole("button", { name: "返回协同备课" })).toBeVisible();
    expect(mutations).toEqual([]);
    const archive = new File(["archive"], "课程资料.zip", { type: "application/zip" });
    fireEvent.change(upload, { target: { files: [archive] } });
    await waitFor(() => expect(mutations).toHaveLength(2));
    expect(mutations[0].url).toBe("/api/uploads");
    expect((mutations[0].body as FormData).get("file")).toBe(archive);
    expect((mutations[0].body as FormData).get("purpose")).toBe("course-resource-package");
    expect(mutations[1]).toEqual({ url: "/api/courses/new-mode-course/resource-package", body: JSON.stringify({ uploadId: "uploaded-package" }) });
    expect(window.localStorage.getItem("openpbl:preparation-mode:v1:teacher-1:new-mode-course")).toBe("resource-package");
    first.unmount();
    render(<FastCourseGenerator {...props} />);
    expect(await screen.findByRole("heading", { name: "上传课程资源包" })).toBeVisible();
  });

  it("keeps a previously enabled whiteboard off when the organization locks it", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/resource-package")
      ? Response.json({ job: confirmedPackageJob() }) : Response.json({ whiteboardAllowed: false, backgroundEnabled: true, job: null, textbooks: [] })));
    const id = "locked-board-course";
    window.localStorage.setItem(courseGenerationSettingsKey("teacher-1", id, "resource-package"), JSON.stringify({
      generationMode: "deep-interaction", generationScope: "full-course", assessmentMode: "adaptive",
      options: { enableInteractiveWhiteboard: true, enableImageGeneration: true, enableVideoGeneration: false, enableTTS: true },
    }));
    render(<FastCourseGenerator course={courseWithPackage(id)} teacherId="teacher-1" onOpenDetailed={vi.fn()} simplified />);
    await screen.findByRole("button", { name: "开始生成课程" });
    fireEvent.click(screen.getByText("生成设置", { exact: false, selector: "summary" }));
    const board = screen.getByRole("button", { name: /互动白板：/ });
    expect(board).toBeDisabled();
    expect(board).toHaveAttribute("aria-pressed", "false");
  });

  it("restores unsubmitted requirements and settings after returning to the same source", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/resource-package")
      ? Response.json({ job: confirmedPackageJob() }) : Response.json({ backgroundEnabled: true, job: null, textbooks: [] })));
    const props = { course: courseWithPackage("draft-course"), teacherId: "teacher-1", onOpenDetailed: vi.fn(), simplified: true };
    const first = render(<FastCourseGenerator {...props} />);
    await screen.findByRole("button", { name: "开始生成课程" });
    expect(screen.getByRole("heading", { name: "准备课程资料" })).toBeVisible();
    await waitFor(() => expect(window.sessionStorage.getItem(courseGenerationDraftKey("teacher-1", "draft-course"))).not.toBeNull());
    fireEvent.change(screen.getByLabelText("补充课程生成要求（可选）"), { target: { value: "重点解释学生容易混淆的条件" } });
    fireEvent.click(screen.getByText("生成设置", { exact: false, selector: "summary" }));
    const whiteboard = screen.getByRole("button", { name: /互动白板：/ });
    expect(whiteboard).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(whiteboard);
    fireEvent.click(screen.getByRole("button", { name: "开启深度交互模式" }));
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(courseGenerationDraftKey("teacher-1", "draft-course"))!).generationMode).toBe("deep-interaction"));
    first.unmount();
    render(<FastCourseGenerator {...props} />);
    await waitFor(() => expect(screen.getByLabelText("补充课程生成要求（可选）")).toHaveValue("重点解释学生容易混淆的条件"));
    expect(screen.getByText("生成设置", { exact: false, selector: "summary" })).toHaveTextContent("深度交互");
    fireEvent.click(screen.getByText("生成设置", { exact: false, selector: "summary" }));
    expect(screen.getByRole("button", { name: /互动白板：/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "查看或修改资料" }));
    expect(screen.getByRole("heading", { name: "核对课程资料" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续：补充要求与生成" }));
    expect(screen.getByLabelText("补充课程生成要求（可选）")).toHaveValue("重点解释学生容易混淆的条件");
  });

  it("keeps a running request authoritative over an unsubmitted browser draft", async () => {
    window.sessionStorage.setItem(courseGenerationDraftKey("teacher-1", "running-course"), JSON.stringify({
      sourceKey: "package-1:3", jobId: "running-job", brief: "未提交的草稿", generationMode: "standard", generationScope: "test-lesson", assessmentMode: "adaptive",
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false }, referenceMaterials: [], textbookSelections: [],
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/resource-package")
      ? Response.json({ job: confirmedPackageJob() }) : Response.json({ backgroundEnabled: true, job: {
        id: "running-job", status: "running", step: "knowledgePoints", progress: 10, trace: [], message: "生成中", requestPreview: { teacherBrief: "实际提交的要求", generationScope: "full-course" },
      } })));
    render(<FastCourseGenerator course={{ id: "running-course" } as Course} teacherId="teacher-1" onOpenDetailed={vi.fn()} simplified />);
    expect(await screen.findByText("完成后继续规划讲授时长")).toBeTruthy();
    expect(screen.queryByText("未提交的草稿")).toBeNull();
    expect(screen.queryByText(/· 测试模式/)).toBeNull();
  });

  it.each([false, true])("rebinds live inputs to a confirmed revision and isolates a replacement package: replacement=%s", async (replacement) => {
    let packageJob = confirmedPackageJob();
    const confirms: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/resource-package")) {
        if (init?.method === "POST") {
          packageJob = { ...packageJob, package: { ...packageJob.package, id: "replacement-package", revision: 1, confirmedAt: "" } };
        }
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body));
          confirms.push(body);
          packageJob = { ...packageJob, package: { ...packageJob.package, revision: packageJob.package.revision + 1, confirmedAt: "2026-10-23T00:00:00Z", draft: body.draft } };
        }
        return Response.json({ job: packageJob });
      }
      if (url === "/api/uploads") return Response.json(init?.body instanceof FormData && init.body.get("purpose") === "course-resource-package"
        ? { id: "replacement-upload", fileName: "新的课程资料.zip" } : { id: "reference-1", fileName: "教师案例.md" });
      if (url.startsWith("/api/textbooks/book-1?view=sections")) return Response.json({ sections: [{ id: "book-section-1", title: "分类模型评估" }] });
      if (url.startsWith("/api/textbooks/book-1?view=section-preview")) return Response.json({ excerpts: [] });
      if (url.startsWith("/api/textbooks")) return Response.json({ textbooks: [{ id: "book-1", title: "课程教材", currentRevision: { id: "book-revision-1", version: 1, status: "READY" } }] });
      return Response.json({ backgroundEnabled: true, job: null });
    }));
    const props = { course: courseWithPackage("reconfirm-course"), teacherId: "teacher-1", onOpenDetailed: vi.fn(), simplified: true };
    const key = courseGenerationDraftKey("teacher-1", "reconfirm-course");
    const first = render(<FastCourseGenerator {...props} />);
    await screen.findByRole("button", { name: "开始生成课程" });
    await waitFor(() => expect(window.sessionStorage.getItem(key)).not.toBeNull());
    fireEvent.change(screen.getByLabelText("补充课程生成要求（可选）"), { target: { value: "保留生活案例和讲授重点" } });
    fireEvent.click(screen.getByText("生成设置", { selector: "summary", exact: false }));
    fireEvent.click(screen.getByRole("button", { name: "开启深度交互模式" }));
    fireEvent.click(screen.getByRole("button", { name: /语音：/ }));
    fireEvent.click(screen.getByRole("button", { name: /互动白板：/ }));
    fireEvent.change(screen.getByLabelText("上传知识资料"), { target: { files: [new File(["案例"], "教师案例.md")] } });
    await screen.findByText("教师案例.md");
    fireEvent.click(screen.getByText("选用教材（可选）", { selector: "summary", exact: false }));
    fireEvent.click(await screen.findByRole("button", { name: "课程教材 · 预览章节" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "分类模型评估" }));
    fireEvent.click(screen.getByRole("button", { name: "查看或修改资料" }));
    if (replacement) {
      fireEvent.change(screen.getByLabelText("上传课堂资源包"), { target: { files: [new File(["archive"], "新的课程资料.zip")] } });
      await waitFor(() => expect(packageJob.package.id).toBe("replacement-package"));
    }
    fireEvent.change(screen.getByLabelText("项目学习驱动问题（必填）"), { target: { value: "如何验证分类模型的可靠性？" } });
    expect(screen.getByRole("button", { name: /补充要求与生成/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "确认并保存教学要求" }));
    await screen.findByRole("button", { name: "开始生成课程" });
    const expectedBrief = replacement ? "" : "保留生活案例和讲授重点";
    await waitFor(() => expect(screen.getByLabelText("补充课程生成要求（可选）")).toHaveValue(expectedBrief));
    expect(confirms).toEqual([expect.objectContaining({ action: "confirm", revision: replacement ? 1 : 3, draft: expect.objectContaining({ drivingQuestion: "如何验证分类模型的可靠性？" }) })]);
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(key)!)).toMatchObject({
      sourceKey: replacement ? "replacement-package:2" : "package-1:4", brief: expectedBrief,
      generationMode: replacement ? "standard" : "deep-interaction", options: { enableTTS: replacement, enableInteractiveWhiteboard: !replacement },
      referenceMaterials: replacement ? [] : [expect.objectContaining({ id: "reference-1" })],
      textbookSelections: replacement ? [] : [{ revisionId: "book-revision-1", primary: true, sectionIds: ["book-section-1"] }],
    }));
    first.unmount();
    render(<FastCourseGenerator {...props} />);
    await screen.findByRole("button", { name: "开始生成课程" });
    await waitFor(() => expect(screen.getByLabelText("补充课程生成要求（可选）")).toHaveValue(expectedBrief));
    expect(screen.getByText("生成设置", { selector: "summary", exact: false })).toHaveTextContent(replacement ? "讲授模式" : "深度交互");
    if (!replacement) expect(screen.getByText("教师案例.md")).toBeTruthy();
  });

  it("explains long reasoning and bounded retries instead of showing a static graph message", () => {
    expect(designCallLabel({
      stage: "knowledgePoints",
      status: "reasoning",
      attempt: 2,
      maxAttempts: 3,
      startedAt: Date.now() - 65_000,
    })).toContain("模型推理中，第 2/3 次尝试，已执行 65 秒");
    expect(designCallLabel({
      stage: "knowledgePoints",
      status: "receiving-output",
      attempt: 1,
      maxAttempts: 3,
      lastActivityAt: Date.now() - 3_000,
    })).toContain("正在接收图谱");
  });

  it("uploads an optional private reference and includes its id in the generation request", async () => {
    const requests: Array<{ url: string; method: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url.endsWith("/resource-package")) return Response.json({ job: confirmedPackageJob() });
      if (url === "/api/uploads" && method === "POST") {
        return Response.json({
          id: "11111111-1111-4111-8111-111111111111",
          fileName: "机器学习基础.md",
          fileType: "MD",
          size: "1.2 KB",
          purpose: "generation-reference",
        }, { status: 201 });
      }
      if (url.endsWith("/design-generation") && method === "POST") {
        return Response.json({ backgroundEnabled: true, job: null }, { status: 202 });
      }
      if (url.endsWith("/design-generation")) {
        return Response.json({ backgroundEnabled: true, job: null });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }));

    render(
      <FastCourseGenerator
        course={courseWithPackage("course-1")}
        onOpenDetailed={vi.fn()}
        simplified
      />,
    );

    await waitFor(() => expect(requests.some((request) => request.method === "GET")).toBe(true));
    expect(screen.getByRole("heading", { name: "准备课程资料" })).toBeTruthy();
    fireEvent.click(await screen.findByText("生成设置", { exact: false, selector: "summary" }));
    expect(screen.queryByText("生成 AI 授知内容")).toBeNull();
    expect(screen.queryByText(/系统只准备第二阶段/)).toBeNull();
    expect(screen.queryByText("普通模式")).toBeNull();
    expect(screen.getByRole("group", { name: "生成内容选项" })).toBeTruthy();
    expect(screen.getByLabelText(/图片：/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText(/语音：/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /互动白板：/ })).toHaveAttribute("aria-pressed", "false");
    const videoToggle = screen.getByLabelText(/视频：/);
    expect(videoToggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(videoToggle);
    expect(videoToggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "开启深度交互模式" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText(/支持 PDF、Word（DOCX）、PPT（PPTX）、TXT 和 Markdown/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("上传知识资料"), {
      target: { files: [new File(["训练数据与验证集"], "机器学习基础.md", { type: "text/markdown" })] },
    });

    expect(await screen.findByText("机器学习基础.md")).toBeTruthy();
    const upload = requests.find((request) => request.url === "/api/uploads" && request.method === "POST");
    expect(upload).toBeTruthy();

    fireEvent.change(screen.getByLabelText("补充课程生成要求（可选）"), {
      target: { value: "为高中生设计机器学习入门课" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始生成课程" }));

    await waitFor(() => {
      const generationRequest = requests.find((request) => request.url.endsWith("/design-generation") && request.method === "POST");
      expect(JSON.parse(generationRequest?.body ?? "{}")).toMatchObject({
        teacherBrief: "为高中生设计机器学习入门课",
        supplementalAnswers: { brief: "为高中生设计机器学习入门课" },
        resourcePackageId: "package-1",
        resourcePackageRevision: 3,
        generationMode: "standard",
        assessmentMode: "adaptive",
        referenceIds: ["11111111-1111-4111-8111-111111111111"],
        options: {
          enableImageGeneration: true,
          enableTTS: true,
          enableVideoGeneration: true,
          enableInteractiveWhiteboard: false,
        },
      });
    });
  });

  it("leaves timing to planning even with a reserve in an older browser draft", async () => {
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/resource-package")) return Response.json({ job: confirmedPackageJob() });
      if (init?.method === "POST" && String(input).endsWith("/design-generation")) posts.push(JSON.parse(String(init.body)));
      return Response.json({ backgroundEnabled: true, job: null, textbooks: [] });
    }));
    const props = { course: courseWithPackage("reserve-course"), teacherId: "teacher", onOpenDetailed: vi.fn(), simplified: true };
    const key = courseGenerationDraftKey("teacher", "reserve-course");
    window.sessionStorage.setItem(key, JSON.stringify({ sourceKey: "package-1:3", jobId: null, brief: "保留教材中的实验记录",
      generationMode: "standard", generationScope: "full-course", assessmentMode: "adaptive", studentTimeReservePercent: 0,
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false, enableInteractiveWhiteboard: false },
      referenceMaterials: [], textbookSelections: [] }));
    render(<FastCourseGenerator {...props} />);
    await screen.findByRole("button", { name: "开始生成课程" });
    fireEvent.click(screen.getByText("生成设置", { exact: false, selector: "summary" }));
    expect(screen.queryByRole("combobox", { name: "学生机动时间" })).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("补充课程生成要求（可选）")).toHaveValue("保留教材中的实验记录"));
    fireEvent.click(screen.getByRole("button", { name: "开始生成课程" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty("studentTimeReservePercent");
  });

  it("keeps deep interaction and deep response independent and submits both states", async () => {
    const requests: Array<{ method: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      requests.push({ method, body: typeof init?.body === "string" ? init.body : undefined });
      if (String(input).endsWith("/resource-package")) return Response.json({ job: confirmedPackageJob() });
      return Response.json({ backgroundEnabled: true, job: null }, { status: method === "POST" ? 202 : 200 });
    }));

    render(<FastCourseGenerator course={courseWithPackage("course-2")} onOpenDetailed={vi.fn()} simplified />);
    await waitFor(() => expect(requests.some((request) => request.method === "GET")).toBe(true));

    fireEvent.click(await screen.findByText("生成设置", { exact: false, selector: "summary" }));
    const deepToggle = screen.getByRole("button", { name: "开启深度交互模式" });
    const responseToggle = screen.getByRole("button", { name: "开启深度作答模式" });
    const send = screen.getByRole("button", { name: "开始生成课程" });
    expect(responseToggle.getAttribute("aria-pressed")).toBe("false");
    expect(deepToggle.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(deepToggle);
    expect(screen.getByRole("button", { name: "关闭深度交互，使用讲授模式" }).getAttribute("aria-pressed")).toBe("true");
    expect(responseToggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(responseToggle);
    expect(screen.getByRole("button", { name: "关闭深度作答，使用普通检测" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.change(screen.getByLabelText("补充课程生成要求（可选）"), { target: { value: "设计一节交互式 AI 课程" } });
    fireEvent.click(send);
    await waitFor(() => {
      const request = requests.find((item) => item.method === "POST");
      expect(JSON.parse(request?.body ?? "{}")).toMatchObject({
        generationMode: "deep-interaction",
        assessmentMode: "constructed-response",
      });
    });
  });

  it("requires a confirmed package and accepts an empty supplemental brief", async () => {
    let confirmed = false;
    const post = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/resource-package")) {
        const job = confirmedPackageJob();
        if (init?.method === "PATCH") confirmed = true;
        return Response.json({ job: { ...job, package: { ...job.package, confirmedAt: confirmed ? job.package.confirmedAt : undefined } } });
      }
      if (init?.method === "POST") post(JSON.parse(String(init.body)));
      return Response.json({ backgroundEnabled: true, job: null });
    }));
    render(<FastCourseGenerator course={courseWithPackage("course-3")} onOpenDetailed={vi.fn()} simplified />);
    expect(await screen.findByRole("button", { name: /补充要求与生成/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "开始生成课程" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "确认并保存教学要求" }));
    const send = await screen.findByRole("button", { name: "开始生成课程" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ teacherBrief: "", supplementalAnswers: { brief: "" }, resourcePackageId: "package-1", resourcePackageRevision: 3 })));
    fireEvent.click(screen.getByRole("button", { name: "查看或修改资料" }));
    fireEvent.change(screen.getByLabelText("项目学习驱动问题（必填）"), { target: { value: "如何比较两种模型？" } });
    expect(screen.getByRole("button", { name: /补充要求与生成/ })).toBeDisabled();
  });

  it("offers recovery without a floating start bar until legacy requirements change", async () => {
    const mutation = vi.fn();
    const failed = { id: "legacy", version: 3, status: "failed", progress: 20, trace: [], message: "可继续",
      recovery: { available: true, action: "recover", notice: "queue" },
      requestPreview: { teacherBrief: "旧的课程要求", generationMode: "standard", options: { enableImageGeneration: true,
        enableTTS: true, enableVideoGeneration: false }, referenceMaterials: [] } };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/resource-package") || String(input).endsWith("/generation")) return Response.json({ job: null });
      if (init?.method === "PATCH") {
        mutation(JSON.parse(String(init.body)));
        return Response.json({ backgroundEnabled: true, job: { ...failed, status: "queued" } });
      }
      if (init?.method === "POST") mutation({ unexpectedPost: true });
      return Response.json({ backgroundEnabled: true, job: failed });
    }));
    render(<FastCourseGenerator course={{ id: "legacy-course" } as Course} onOpenDetailed={vi.fn()} simplified />);
    expect(await screen.findByRole("button", { name: "继续生成" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "返回备课" }));
    expect(screen.queryByRole("button", { name: "返回核对资料" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重生成失败阶段" })).toBeNull();
    fireEvent.change(screen.getByLabelText("补充课程生成要求（可选）"), { target: { value: "新的课程要求" } });
    expect(screen.getByRole("button", { name: "按新要求生成" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "返回核对资料" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("补充课程生成要求（可选）"), { target: { value: "旧的课程要求" } });
    expect(screen.queryByRole("button", { name: "按新要求生成" })).toBeNull();
    expect(screen.queryByRole("button", { name: "返回核对资料" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看生成状态" }));
    fireEvent.click(screen.getByRole("button", { name: "继续生成" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledOnce());
    expect(mutation).toHaveBeenCalledWith({ action: "recover", requestId: expect.any(String), expectedVersion: 3 });
  });

  it("submits the single-lesson test scope independently from teaching style options", async () => {
    const post = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/resource-package")) return Response.json({ job: confirmedPackageJob() });
      if (init?.method === "POST") post(JSON.parse(String(init.body)));
      return Response.json({ backgroundEnabled: true, job: null }, { status: init?.method === "POST" ? 202 : 200 });
    }));
    render(<FastCourseGenerator course={courseWithPackage("test-scope-course")} onOpenDetailed={vi.fn()} simplified />);
    fireEvent.click(await screen.findByText("生成设置", { exact: false, selector: "summary" }));
    const testToggle = await screen.findByRole("button", { name: "开启首小节测试模式" });
    expect(screen.getByText("规划整课结构与时长，仅生成首小节大纲、讲稿、页面和资源；满意后保留首节，继续补齐全课。")).toBeTruthy();
    fireEvent.click(testToggle);
    fireEvent.click(screen.getByRole("button", { name: /互动白板：/ }));
    expect(screen.getByRole("button", { name: "关闭测试模式，生成完整课程" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "开始生成课程" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
      generationScope: "test-lesson",
      generationMode: "standard",
      assessmentMode: "adaptive",
      options: expect.objectContaining({ enableInteractiveWhiteboard: true }),
    })));
  });

  it("keeps generation drafts and task identity when progress reads disconnect", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const requests: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      requests.push(init);
      if (String(input).endsWith("/design-generation")) {
        reads += 1;
        if (reads === 2) throw new TypeError("测试连接中断");
        return Response.json({ backgroundEnabled: true, job: {
          id: "preserved-job", version: 4, status: "running", step: "outline", progress: 35,
          trace: [], requestPreview: { teacherBrief: "保留本轮教师要求" },
        } });
      }
      return Response.json({ job: null });
    }));
    render(<FastCourseGenerator course={{ id: "reconnect-course" } as Course} onOpenDetailed={vi.fn()} simplified />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByText(/暂时无法同步生成进度/)).toBeInTheDocument();
    expect(screen.queryByText("生成失败")).not.toBeInTheDocument();
    expect(screen.getByText("保留本轮教师要求", { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新同步" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByText(/暂时无法同步生成进度/)).not.toBeInTheDocument();
    expect(reads).toBe(3);
    expect(requests.every((init) => !init.method || init.method === "GET")).toBe(true);
  });

  it("keeps elapsed time from design through content generation and reopening", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-23T01:01:05Z"));
    let designCompleted = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/resource-package")) return Response.json({ job: confirmedPackageJob() });
      if (url.endsWith("/design-generation")) return Response.json({ backgroundEnabled: true, job: {
        id: "timed-design", status: designCompleted ? "completed" : "running",
        step: designCompleted ? "completed" : "lessonOutline", progress: designCompleted ? 100 : 75,
        message: "生成课程大纲", trace: [], startedAt: "2026-11-23T01:00:00Z",
      } });
      if (url.endsWith("/generation")) return Response.json({ backgroundEnabled: true, job: {
        id: "timed-pages", status: "running", step: "generating_scenes", progress: 20,
        message: "生成课堂内容", scenesGenerated: 1, totalScenes: 5, events: [],
        startedAt: "2026-11-23T01:01:06Z",
      } });
      throw new Error(`Unexpected request: ${url}`);
    }));

    const props = { course: { id: "timed-course" } as Course, onOpenDetailed: vi.fn(), simplified: true };
    const first = render(<FastCourseGenerator {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("已用时 1 分 05 秒")).toBeVisible();

    designCompleted = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("progressbar", { name: "课程生成总进度" })).toHaveAttribute("aria-valuenow", "70");
    expect(screen.getByText("已用时 1 分 07 秒")).toBeVisible();

    first.unmount();
    render(<FastCourseGenerator {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("已用时 1 分 07 秒")).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByText("已用时 1 分 08 秒")).toBeVisible();
  });

  it.each(["full-course", "test-lesson"])("opens the course overview once %s content is saved", async (scope) => {
    vi.useFakeTimers();
    let completed = false;
    const requests: Array<{ url: string; method: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ url, method });
      if (url.endsWith("/resource-package")) return Response.json({ job: confirmedPackageJob() });
      if (url.endsWith("/design-generation")) return Response.json({ backgroundEnabled: true, job: {
        id: "design-test", status: "completed", step: "completed", progress: 100,
        trace: [], requestPreview: { generationScope: scope },
      } });
      if (url.endsWith("/generation")) return Response.json({ backgroundEnabled: true, job: {
        id: "content-test", status: completed ? "completed" : "running", step: completed ? "completed" : "saving",
        progress: completed ? 100 : 99, message: completed ? "课程已完成" : "正在保存课程",
        events: [], scenesGenerated: 4, totalScenes: 4,
        result: completed ? { id: "classroom-test", scenesCount: 4 } : null,
      } });
      throw new Error(`Unexpected request: ${method} ${url}`);
    }));

    const course = { id: "test-preview-course" } as Course;
    const { rerender } = render(<FastCourseGenerator course={course} onOpenDetailed={vi.fn()} simplified />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(replace).not.toHaveBeenCalled();

    completed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    rerender(<FastCourseGenerator course={course} onOpenDetailed={vi.fn()} simplified />);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/teacher/prepare/test-preview-course/preview?view=overview&classroomId=classroom-test");
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });
});
