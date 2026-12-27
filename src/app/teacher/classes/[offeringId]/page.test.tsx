import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Page from "./class-editor";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useParams: () => ({ offeringId: "course-1" }), usePathname: () => "/teacher/classes/course-1" }));
const offering = { id: "course-1", name: "设计思维", status: "open", chapters: [{ id: "chapter-1", title: "发现问题", isOpen: true, version: 2, activities: [] }] };
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  push.mockReset();
  window.history.replaceState({}, "", "/teacher/classes/course-1");
  fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (
      url === "/api/platform/offerings/course-1/cover"
      && (options?.method === "POST" || options?.method === "PUT")
    ) {
      return new Response(JSON.stringify({
        offering: {
          ...offering,
          version: 2,
          coverImageUrl: options.method === "POST"
            ? "/api/openmaic/classroom-media/offering-course-1/media/redrawn.webp"
            : "/api/openmaic/classroom-media/offering-course-1/media/uploaded.webp",
        },
      }));
    }
    if (options?.method) return new Response(JSON.stringify({ success: true }));
    return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering }));
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("课程章节管理", () => {
  it("starts with the authenticated class and its expanded chapters without repeating either collection read", () => {
    render(<Page initialOffering={offering} />);
    expect(screen.getByRole("heading", { name: "设计思维" })).toBeVisible();
    expect(screen.getByRole("button", { name: "添加学习内容" })).toBeVisible();
    expect(screen.queryByText("正在加载可选教案…")).toBeNull();
    expect(fetcher.mock.calls.some(([url]) => url.startsWith("/api/platform/offerings") || url.startsWith("/api/platform/templates"))).toBe(false);
  });

  it("routes both creation entries and existing assignments to the dedicated workspace", async () => {
    const assignment = { id: "homework", type: "Assignment", title: "小组调研", isOpen: true, assignment: { submitted: 12, total: 18, dueAt: "2026-12-24T10:30:00.000Z" } };
    render(<Page initialOffering={{ ...offering, chapters: [{ ...offering.chapters[0], activities: [assignment] }] }} />);
    const target = "/teacher/assignments/new?offeringId=course-1&chapterId=chapter-1";
    expect(screen.getByRole("link", { name: "添加作业" })).toHaveAttribute("href", target);
    expect(screen.getByRole("link", { name: "打开“小组调研”：作业看板" })).toHaveAttribute("href", "/teacher/assignments/homework");
    expect(screen.getByRole("link", { name: "作业设置" })).toHaveAttribute("href", "/teacher/assignments/homework/edit");
    expect(screen.getByText(/已交 12 \/ 18 人/)).toHaveTextContent("18:30 截止");
    fireEvent.click(screen.getByRole("button", { name: "添加学习内容" }));
    fireEvent.change(screen.getByLabelText("内容类型"), { target: { value: "Assignment" } });
    fireEvent.click(screen.getByRole("button", { name: "配置作业" }));
    expect(push).toHaveBeenCalledWith(target);
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
  });

  it("keeps the campus calendar day when editing the stored class dates", async () => {
    render(<Page initialOffering={{ ...offering, startsAt: "2026-11-25T16:00:00.000Z", endsAt: "2026-11-26T15:59:59.000Z" }} />);
    fireEvent.click(await screen.findByRole("button", { name: /课程设置/ }));
    expect(screen.getByLabelText("开课日期")).toHaveValue("2026-11-26");
    expect(screen.getByLabelText("结课日期")).toHaveValue("2026-11-26");
  });

  it.each([
    ["Form", "/teacher/surveys/assessment"],
    ["PostTest", "/teacher/activities/assessment/results"],
    ["Quiz", "/teacher/activities/assessment/results"],
  ])("opens %s results by default and edits only from the explicit edit action", async (type, href) => {
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [{ id: "assessment", title: "学习检查", type, isOpen: true, config: {} }] }] } })));
    render(<Page />);
    const entry = await screen.findByRole("link", { name: "打开“学习检查”：查看结果" });
    expect(entry).toHaveAttribute("href", href);
    expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", href);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "编辑内容" }));
    expect(await screen.findByRole("heading", { name: "编辑学习内容" })).toBeInTheDocument();
  });

  it("opens the requested editor when returning from an explicit edit link on the results page", async () => {
    window.history.replaceState({}, "", "/teacher/classes/course-1?editActivity=assessment");
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [{ id: "assessment", title: "学习检查", type: "Quiz", isOpen: true, config: { questions: [{ id: "q1", title: "写出知识要点" }] } }] }] } })));
    render(<Page />);
    expect(await screen.findByRole("heading", { name: "编辑学习内容" })).toBeInTheDocument();
    expect(screen.getByLabelText("标题")).toHaveValue("学习检查");
    expect(screen.getByLabelText("测验题目 每行一题")).toHaveValue("写出知识要点");
    expect(window.location.search).toBe("");
  });

  it("adds a standalone posttest from the full template to the selected chapter", async () => {
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));
    fireEvent.change(screen.getByLabelText("内容类型"), { target: { value: "PostTest" } });
    expect(screen.queryByRole("switch", { name: "开启实验模式" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "应用 CoTeach 后测模板" }));
    expect(screen.getByText("共 54 题 · 53 题必答")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("后测第 1 题题干"), { target: { value: "编辑后的知识题" } });
    fireEvent.click(screen.getByRole("button", { name: "添加到章节" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/offerings/course-1/chapters/chapter-1/activities", expect.objectContaining({ method: "POST" })));
    const request = fetcher.mock.calls.find(([url, options]) => url.endsWith("/activities") && options?.method === "POST");
    const body = JSON.parse(String(request?.[1]?.body));
    expect(body.type).toBe("PostTest");
    expect(body.config.questions).toHaveLength(54);
    expect(body.config.questions[0]).toMatchObject({ id: "K01", prompt: "编辑后的知识题" });
    expect(body.config.questions.at(-1)).toMatchObject({ id: "F01", optional: true });
    expect(body.config.content).toContain("本次后测包含 9 道知识题");
    expect(body.templateVersionId).toBeUndefined();
  });

  it("renders chapters as one continuous directory instead of nested cards", async () => {
    const { container } = render(<Page />);
    await screen.findByRole("heading", { name: "设计思维" });
    expect(fetcher.mock.calls.some(([url]) => url === "/api/platform/templates?view=picker")).toBe(false);
    const tabs = container.querySelector(".pbl-teacher-course-tabs");
    expect(container.querySelectorAll(".pbl-teacher-chapter-list")).toHaveLength(1);
    expect(container.querySelectorAll(".pbl-teacher-chapter")).toHaveLength(1);
    expect(container.querySelector(".pbl-chapter-card")).toBeNull();
    expect(container.querySelector(".pbl-teacher-chapter-toolbar")).toBeNull();
    expect(tabs).toContainElement(screen.getByRole("button", { name: "添加章节" }));
    expect(screen.queryByText("在章节中添加学习内容；锁定后，学生仍可查看学习路径。")).toBeNull();
    expect(screen.queryByText("以章节组织学习，将课堂与任务串成完整的课程。")).toBeNull();
  });
  it("locks a chapter in its directory with optimistic version protection", async () => {
    render(<Page />);
    const access = await screen.findByRole("button", { name: "锁定章节" });
    const label = access.querySelector(".pbl-access-label");
    expect(access).not.toHaveClass("is-expanded");
    expect(access).toHaveTextContent("已解锁");
    expect(label).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByText("已解锁")).toHaveLength(1);
    fireEvent.click(access);
    expect(access).toHaveClass("is-expanded", "is-locked");
    expect(label).toHaveTextContent("已锁定");
    expect(label).toHaveAttribute("aria-hidden", "false");
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/chapters/chapter-1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ isOpen: false, version: 2 }) })));
    expect(await screen.findByText("章节及其内容已锁定")).toBeTruthy();
  });
  it("toggles a resource from a compact lock icon and collapses its status after two seconds", async () => {
    let currentOffering = {
      ...offering,
      chapters: [{
        ...offering.chapters[0],
        isOpen: false,
        activities: [{ id: "resource-1", title: "社区观察方法", type: "Resource", isOpen: false, version: 4 }],
      }],
    };
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/platform/activities/resource-1/manage" && options?.method === "PATCH") {
        currentOffering = {
          ...currentOffering,
          chapters: [{
            ...currentOffering.chapters[0],
            isOpen: true,
            activities: [{ ...currentOffering.chapters[0].activities[0], isOpen: true, version: 5 }],
          }],
        };
        return new Response(JSON.stringify({ success: true }));
      }
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: currentOffering }));
    });
    render(<Page />);
    const access = await screen.findByRole("button", { name: "解锁内容" });
    const label = access.querySelector(".pbl-access-label");
    expect(access).not.toHaveClass("is-expanded");
    expect(label).toHaveAttribute("aria-hidden", "true");

    const nativeSetTimeout = globalThis.setTimeout;
    let collapse: (() => void) | undefined;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((handler: Parameters<typeof setTimeout>[0], delay?: number) => {
      if (delay === 2000 && typeof handler === "function") {
        collapse = handler;
        return -1 as unknown as ReturnType<typeof setTimeout>;
      }
      return nativeSetTimeout(handler, delay);
    }) as typeof setTimeout);

    fireEvent.click(access);
    expect(access).toHaveClass("is-expanded", "is-open");
    expect(label).toHaveTextContent("已解锁");
    expect(label).toHaveAttribute("aria-hidden", "false");
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/activities/resource-1/manage", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ isOpen: true, version: 4 }),
    })));
    await waitFor(() => expect(collapse).toBeTypeOf("function"));
    expect(screen.getByRole("button", { name: "锁定章节" })).toBeInTheDocument();
    expect(screen.queryByText("解锁内容")).not.toBeInTheDocument();

    act(() => collapse?.());
    expect(access).not.toHaveClass("is-expanded");
    expect(label).toHaveAttribute("aria-hidden", "true");
    timeoutSpy.mockRestore();
  });
  it("previews a saved link without editing or recording a visit, then explicitly edits it", async () => {
    const item = { id: "resource-1", title: "社区观察方法", type: "Resource", isOpen: false, version: 4,
      description: "先阅读第二节", config: { url: "https://example.org/guide", content: "先阅读第二节" } };
    render(<Page initialOffering={{ ...offering, chapters: [{ ...offering.chapters[0], activities: [item] }] }} />);
    const title = screen.getByText(item.title);
    expect(screen.getByRole("button", { name: "打开“社区观察方法”：预览资料" })).toContainElement(title);
    fireEvent.click(title);
    expect(screen.getByRole("dialog", { name: item.title })).toBeVisible();
    expect(screen.getByText(item.description)).toBeVisible();
    expect(screen.getByRole("link", { name: "打开链接" })).toHaveAttribute("href", item.config.url);
    expect(screen.queryByLabelText("标题")).toBeNull();
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "编辑资料" }));
    expect(await screen.findByRole("heading", { name: "编辑资料" })).toBeVisible();
    expect(screen.getByLabelText("资料链接")).toHaveValue(item.config.url);
  });
  it("retains the selected file and link between sources, but only saves the chosen text", async () => {
    render(<Page initialOffering={offering} />);
    fireEvent.click(screen.getByRole("button", { name: "添加资料" }));
    const select = screen.getByLabelText("上传 PDF 文档");
    fireEvent.change(select, { target: { files: [new File(["x"], "观察.txt", { type: "text/plain" })] } });
    expect(screen.getByRole("alert")).toHaveTextContent("请选择 PDF");
    fireEvent.change(select, { target: { files: [new File(["%PDF"], "观察方法.pdf", { type: "application/pdf" })] } });
    expect(screen.getByLabelText("标题")).toHaveValue("观察方法");
    fireEvent.click(screen.getByRole("button", { name: "链接" }));
    fireEvent.change(screen.getByLabelText("资料链接"), { target: { value: "javascript:alert(1)" } });
    expect(screen.getByRole("button", { name: "预览" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("资料链接"), { target: { value: "https://example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "PDF 文件" }));
    expect(screen.getByText("观察方法.pdf")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "链接" }));
    expect(screen.getByLabelText("资料链接")).toHaveValue("https://example.org");
    fireEvent.click(screen.getByRole("button", { name: "文字" }));
    fireEvent.change(screen.getByLabelText("资料正文"), { target: { value: "记录时间和地点" } });
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    expect(screen.getByRole("dialog", { name: "观察方法" })).toHaveTextContent("记录时间和地点");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.getByLabelText("资料正文")).toHaveValue("记录时间和地点");
    fireEvent.click(screen.getByRole("button", { name: "添加到章节" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const requests = fetcher.mock.calls.filter(([, options]) => options?.method);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0][1].body).config).toEqual({ schemaVersion: 1, content: "记录时间和地点" });
  });
  it("previews course references and does not navigate to unsafe legacy URLs", () => {
    render(<Page initialOffering={{ ...offering, courseReferences: [
      { id: "old", title: "历史资料", kind: "link", url: "javascript:alert(1)" },
    ] }} />);
    fireEvent.click(screen.getByRole("tab", { name: "课程主页" }));
    fireEvent.click(screen.getByRole("button", { name: /历史资料/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("资料地址无效");
    expect(screen.queryByRole("link", { name: "打开链接" })).toBeNull();
  });
  it("creates a questionnaire within the chosen chapter with actual questions", async () => {
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));
    fireEvent.change(screen.getByLabelText("内容类型"), { target: { value: "Form" } });
    fireEvent.change(screen.getByLabelText("标题"), { target: { value: "学习前调查" } });
    fireEvent.click(screen.getByRole("button", { name: "单选题" }));
    fireEvent.change(screen.getByLabelText("第 1 题题目内容"), { target: { value: "你最关注什么问题？" } });
    fireEvent.change(screen.getByLabelText("第 1 题选项 1"), { target: { value: "校园环境" } });
    fireEvent.change(screen.getByLabelText("第 1 题选项 2"), { target: { value: "其他" } });
    fireEvent.click(screen.getByRole("button", { name: "第 1 题选项 2 要求补充填写" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "添加学习内容" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "添加题目" }));
    fireEvent.change(screen.getByLabelText("第 2 题题目内容"), { target: { value: "你有哪些相关经验？" } });
    fireEvent.click(screen.getByRole("button", { name: "添加到章节" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/offerings/course-1/chapters/chapter-1/activities", expect.objectContaining({ method: "POST" })));
    const request = fetcher.mock.calls.find(([url, options]) => url === "/api/platform/offerings/course-1/chapters/chapter-1/activities" && options?.method === "POST");
    const body = JSON.parse(String(request?.[1]?.body));
    expect(body.config.questions).toEqual([
      expect.objectContaining({ title: "你最关注什么问题？", type: "single-choice", required: true, options: [expect.objectContaining({ label: "校园环境" }), expect.objectContaining({ label: "其他", allowTextInput: true })] }),
      expect.objectContaining({ title: "你有哪些相关经验？", type: "short-text", required: true, options: [] }),
    ]);
  });
  it("locks answered survey questions while saving a new title and description", async () => {
    const config = { schemaVersion: 2, content: "旧说明", questions: [{ id: "q1", title: "原题目", type: "short-text", required: true, options: [] }] };
    const survey = { id: "survey-1", title: "原问卷", type: "Form", isOpen: true, version: 3, hasResponses: true, config };
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ activity: survey }));
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [survey] }] } }));
    });
    render(<Page />);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "原问卷更多操作" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "编辑内容" }));
    expect(await screen.findByText(/已有学生提交此问卷，题目和选项已锁定/)).toBeInTheDocument();
    expect(screen.getByLabelText("第 1 题题目内容")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("标题"), { target: { value: "新问卷标题" } });
    fireEvent.change(screen.getByLabelText("问卷说明（可选）"), { target: { value: "新说明" } });
    fireEvent.click(screen.getByRole("button", { name: "保存内容修改" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/activities/survey-1/manage", expect.objectContaining({ method: "PATCH" })));
    const request = fetcher.mock.calls.find(([url, options]) => url === "/api/platform/activities/survey-1/manage" && options?.method === "PATCH");
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({ title: "新问卷标题", description: "新说明", config: { ...config, content: "新说明" } });
  });
  it("keeps lesson creation separate from experimental question editing", async () => {
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ activity: { id: "classroom-1" } }), { status: 201 });
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker"
        ? { templates: [{ id: "template-1", title: "观察课堂", status: "ACTIVE", versions: [{ id: "version-1", version: 1, status: "published" }] }] }
        : { offering }));
    });
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));
    await screen.findByRole("option", { name: /观察课堂/ });
    fireEvent.change(screen.getByLabelText(/课程库教案/), { target: { value: "version-1" } });
    expect(screen.queryByRole("switch", { name: "开启实验模式" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "添加到章节" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/offerings/course-1/chapters/chapter-1/activities", expect.objectContaining({ method: "POST" })));
    const request = fetcher.mock.calls.find(([url, options]) => url === "/api/platform/offerings/course-1/chapters/chapter-1/activities" && options?.method === "POST");
    expect(JSON.parse(String(request?.[1]?.body)).config).not.toHaveProperty("experiment");
  });
  it("links classroom experimental configuration and preserves it during basic edits", async () => {
    const experiment = {
      enabled: true,
      sharedQuestions: [],
      pretest: [{ id: "pre-1", type: "short-answer", prompt: "已有前测" }],
      posttest: [{ id: "post-1", type: "true-false", prompt: "已有后测", correctAnswer: "false" }],
      randomizeQuestionOrder: true,
      randomizeOptionOrder: true,
    };
    const existing = { id: "classroom-1", title: "观察课堂", type: "Classroom", isOpen: true, version: 4, templateVersionId: "version-1", config: { content: "既有说明", customSetting: { sample: "keep" }, experiment } };
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ activity: existing }));
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker"
        ? { templates: [{ id: "template-1", title: "观察课堂", status: "ACTIVE", versions: [{ id: "version-1", version: 1, status: "published" }] }] }
        : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [existing] }] } }));
    });
    render(<Page />);
    expect(await screen.findByRole("link", { name: "编辑实验" })).toHaveAttribute("href", "/teacher/classes/course-1/activities/classroom-1/experiment");
    fireEvent.pointerDown(screen.getByRole("button", { name: "观察课堂更多操作" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "编辑课堂设置" }));
    await screen.findByRole("option", { name: /观察课堂/ });
    expect(screen.queryByRole("switch", { name: "开启实验模式" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存内容修改" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/activities/classroom-1/manage", expect.objectContaining({ method: "PATCH" })));
    const request = fetcher.mock.calls.find(([url, options]) => url === "/api/platform/activities/classroom-1/manage" && options?.method === "PATCH");
    expect(JSON.parse(String(request?.[1]?.body)).config).toMatchObject({ customSetting: { sample: "keep" }, experiment });
  });
  it("preserves anonymous collection when editing and disables export while open", async () => {
    const survey = { id: "survey-1", title: "课堂反馈", type: "Form", isOpen: true, version: 1,
      config: { anonymous: true, questions: [{ id: "q1", type: "short-text" as const, required: true, title: "建议", chartType: "donut" as const, options: [] }] } };
    render(<Page initialOffering={{ ...offering, chapters: [{ ...offering.chapters[0], activities: [survey] }] }} />);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "课堂反馈更多操作" }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "锁定问卷后可导出匿名回答" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑内容" }));
    fireEvent.click(await screen.findByRole("button", { name: "保存内容修改" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/activities/survey-1/manage", expect.objectContaining({ method: "PATCH" })));
    const request = fetcher.mock.calls.find(([, options]) => options?.method === "PATCH");
    expect(JSON.parse(String(request?.[1]?.body)).config.anonymous).toBe(true);
  });

  it("offers questionnaire CSV export from the resource more menu", async () => {
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === "/api/platform/templates?view=picker"
        ? { templates: [] }
        : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [{ id: "survey-1", title: "课堂反馈", type: "Form", isOpen: true, version: 1 }] }] } },
    )));
    render(<Page />);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "课堂反馈更多操作" }), { button: 0, ctrlKey: false });
    const exportItem = await screen.findByRole("menuitem", { name: "导出问卷数据（CSV）" });
    expect(exportItem).toHaveAttribute("href", "/api/platform/activities/survey-1/survey-export");
  });
  it("deletes an existing resource from the chapter directory after confirmation", async () => {
    let currentOffering = {
      ...offering,
      chapters: [{
        ...offering.chapters[0],
        activities: [{ id: "resource-1", title: "社区观察方法", type: "Resource", isOpen: true, version: 4 }],
      }],
    };
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/platform/activities/resource-1" && options?.method === "DELETE") {
        currentOffering = {
          ...currentOffering,
          chapters: [{ ...currentOffering.chapters[0], activities: [] }],
        };
        return new Response(JSON.stringify({ activity: { id: "resource-1", archivedAt: new Date().toISOString() } }));
      }
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: currentOffering }));
    });
    render(<Page />);

    fireEvent.pointerDown(await screen.findByRole("button", { name: "社区观察方法更多操作" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除内容" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("删除“社区观察方法”？");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("已有课堂、提交及学习记录会继续保留");
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(
      "/api/platform/activities/resource-1",
      expect.objectContaining({ method: "DELETE" }),
    ));
    expect(await screen.findByText("资料已从章节目录删除")).toBeInTheDocument();
    expect(screen.queryByText("社区观察方法")).toBeNull();
  });
  it("keeps the editor open and explains a failed activity save", async () => {
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));
    fireEvent.change(screen.getByLabelText("内容类型"), { target: { value: "Quiz" } });
    fireEvent.change(screen.getByLabelText("测验题目 每行一题"), { target: { value: "写出一个问题。" } });
    fireEvent.change(screen.getByLabelText("标题"), { target: { value: "调研报告" } });
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ message: "课程已被其他教师更新" }), { status: 409 }));
    fireEvent.click(screen.getByRole("button", { name: "添加到章节" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("课程已被其他教师更新");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
  it("does not offer archived courses when adding classroom content", async () => {
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === "/api/platform/templates?view=picker"
        ? { templates: [{ id: "archived", title: "已归档教案", status: "ARCHIVED", versions: [{ id: "version", version: 1, status: "published" }] }] }
        : { offering },
    )));
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));
    expect(screen.queryByRole("option", { name: /已归档教案/ })).toBeNull();
    expect(await screen.findByText("课程库暂无可用教案")).toBeInTheDocument();
  });
  it("distinguishes same-name courses in the classroom selector", async () => {
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === "/api/platform/templates?view=picker"
        ? { templates: [
          { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "同名课程", status: "ACTIVE", createdAt: "2026-09-20T01:02:03.000Z", versions: [{ id: "version-a", version: 1, status: "published" }] },
          { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: "同名课程", status: "ACTIVE", createdAt: "2026-09-21T01:02:03.000Z", versions: [{ id: "version-b", version: 1, status: "published" }] },
        ] }
        : { offering },
    )));
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));

    expect(await screen.findByRole("option", { name: /同名课程 · 编号 AAAAAAAA · 创建于 .+ · v1/ })).toHaveValue("version-a");
    expect(screen.getByRole("option", { name: /同名课程 · 编号 BBBBBBBB · 创建于 .+ · v1/ })).toHaveValue("version-b");
  });
  it("keeps the exact course version selected before choosing a teaching class", async () => {
    window.history.replaceState({}, "", "/teacher/classes/course-1?templateVersionId=new-version");
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ activity: { id: "activity" } }), { status: 201 });
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [
        { id: "old-template", title: "旧课程", status: "ACTIVE", versions: [{ id: "old-version", version: 1, status: "published" }] },
        { id: "new-template", title: "本次选择的课程", status: "ACTIVE", versions: [{ id: "later-version", version: 4, status: "published" }, { id: "new-version", version: 3, status: "published" }] },
      ] } : { offering }));
    });
    render(<Page />);
    expect(await screen.findByRole("region", { name: "待安排课程" })).toHaveTextContent("待安排：《本次选择的课程》 v3");
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "将《本次选择的课程》安排到“发现问题”" }));

    expect(screen.getByLabelText(/课程库教案/)).toHaveValue("new-version");
    expect(screen.getByLabelText("标题")).toHaveValue("本次选择的课程");
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "添加到章节" }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(
      "/api/platform/offerings/course-1/chapters/chapter-1/activities",
      expect.objectContaining({ method: "POST", body: expect.stringContaining('"templateVersionId":"new-version"') }),
    ));
    await waitFor(() => expect(screen.queryByRole("region", { name: "待安排课程" })).toBeNull());
    expect(screen.getByText("《本次选择的课程》已安排到“发现问题”")).toBeVisible();
    expect(window.location.search).toBe("");
    expect(fetcher.mock.calls.some(([url]) => url.endsWith("/instance"))).toBe(false);
  });
  it("can cancel a pending classroom arrangement without creating an activity", async () => {
    window.history.replaceState({}, "", "/teacher/classes/course-1?templateVersionId=version&source=library");
    fetcher.mockImplementation(async (url: string) => Response.json(url === "/api/platform/templates?view=picker"
      ? { templates: [{ id: "template", title: "待安排课堂", status: "ACTIVE", versions: [{ id: "version", version: 2, status: "published" }] }] }
      : { offering }));
    render(<Page />);
    await screen.findByRole("region", { name: "待安排课程" });
    fireEvent.click(screen.getByRole("button", { name: "取消安排" }));
    expect(screen.queryByRole("region", { name: "待安排课程" })).toBeNull();
    expect(window.location.search).toBe("?source=library");
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "添加学习内容" }));
    expect(screen.getByLabelText(/课程库教案/)).toHaveValue("");
  });
  it("keeps an unavailable requested version explicit instead of selecting another course", async () => {
    window.history.replaceState({}, "", "/teacher/classes/course-1?templateVersionId=archived-version");
    fetcher.mockImplementation(async (url: string) => Response.json(url === "/api/platform/templates?view=picker"
      ? { templates: [{ id: "archived", title: "归档课堂", status: "ARCHIVED", versions: [{ id: "archived-version", version: 1, status: "published" }] }, { id: "other", title: "另一课堂", status: "ACTIVE", versions: [{ id: "other-version", version: 1, status: "published" }] }] }
      : { offering }));
    render(<Page />);
    expect(await screen.findByRole("region", { name: "待安排课程" })).toHaveTextContent("这份已发布版本暂不可安排，请返回课程库重新选择。");
    expect(screen.queryByRole("button", { name: /安排到“发现问题”/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "添加学习内容" }));
    expect(screen.getByLabelText(/课程库教案/)).toHaveValue("");
    expect(fetcher.mock.calls.some(([, options]) => options?.method)).toBe(false);
  });
  it("uploads a PDF and saves it as a file reference", async () => {
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/uploads") return new Response(JSON.stringify({ id: "8f31b270-b23d-4ec1-bd2b-8543210bcf88", url: "/api/uploads/8f31b270-b23d-4ec1-bd2b-8543210bcf88", fileName: "观察方法.pdf", size: "1.2 MB" }), { status: 201 });
      if (options?.method) return new Response(JSON.stringify({ activity: { id: "resource" } }), { status: 201 });
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering }));
    });
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "添加学习内容" }));
    fireEvent.change(screen.getByLabelText("内容类型"), { target: { value: "Resource" } });
    fireEvent.change(screen.getByLabelText("标题"), { target: { value: "社区观察方法" } });
    fireEvent.click(screen.getByRole("button", { name: "PDF 文件" }));
    fireEvent.change(screen.getByLabelText("上传 PDF 文档"), { target: { files: [new File(["%PDF-1.7"], "观察方法.pdf", { type: "application/pdf" })] } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/uploads", expect.objectContaining({ method: "POST", body: expect.any(FormData) })));
    const activityRequest = fetcher.mock.calls.find(([url]) => url === "/api/platform/offerings/course-1/chapters/chapter-1/activities");
    const body = JSON.parse(String(activityRequest?.[1]?.body));
    expect(body.config).toMatchObject({ resourceKind: "file", fileId: "8f31b270-b23d-4ec1-bd2b-8543210bcf88", fileName: "观察方法.pdf", url: "/api/uploads/8f31b270-b23d-4ec1-bd2b-8543210bcf88" });
  });
  it("manages course-level links and PDF files from course settings", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (array: Uint8Array) => {
        array.fill(7);
        return array;
      },
    });
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/uploads") return new Response(JSON.stringify({ id: "8f31b270-b23d-4ec1-bd2b-8543210bcf88", url: "/api/uploads/8f31b270-b23d-4ec1-bd2b-8543210bcf88" }), { status: 201 });
      if (options?.method) return new Response(JSON.stringify({ success: true }));
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering }));
    });
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: /课程设置/ }));
    fireEvent.click(screen.getByRole("button", { name: "添加链接" }));
    fireEvent.change(screen.getByLabelText("链接标题"), { target: { value: "延伸阅读" } });
    fireEvent.change(screen.getByLabelText("参考资料链接"), { target: { value: "https://example.test/reading" } });
    fireEvent.change(screen.getByLabelText("上传课程参考资料 PDF"), { target: { files: [new File(["%PDF-1.7"], "课程手册.pdf", { type: "application/pdf" })] } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/uploads", expect.objectContaining({ method: "POST", body: expect.any(FormData) })));
    const settingsRequest = fetcher.mock.calls.find(([url, options]) => url === "/api/platform/offerings/course-1" && options?.method === "PATCH");
    expect(JSON.parse(String(settingsRequest?.[1]?.body))).toMatchObject({ referenceLinks: [{ title: "延伸阅读", url: "https://example.test/reading" }] });
  });
  it("generates the course cover from the course homepage", async () => {
    render(<Page />);
    fireEvent.click(await screen.findByRole("tab", { name: "课程主页" }));
    fireEvent.click(screen.getByRole("button", { name: "AI 生成" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/offerings/course-1/cover", expect.objectContaining({ method: "POST" })));
    expect(await screen.findByText("课程封面已生成")).toBeInTheDocument();
  });
  it("shows the newly returned cover immediately instead of reloading a stale URL", async () => {
    const oldCover = "/api/openmaic/classroom-media/offering-course-1/media/old-cover.webp";
    const newCover = "/api/openmaic/classroom-media/offering-course-1/media/new-cover-unique.webp";
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/platform/offerings/course-1/cover" && options?.method === "POST") {
        return new Response(JSON.stringify({
          offering: { ...offering, version: 5, coverImageUrl: newCover },
        }));
      }
      return new Response(JSON.stringify(
        url === "/api/platform/templates?view=picker"
          ? { templates: [] }
          : { offering: { ...offering, version: 4, coverImageUrl: oldCover } },
      ));
    });

    render(<Page />);
    fireEvent.click(await screen.findByRole("tab", { name: "课程主页" }));
    expect(screen.getByRole("img", { name: "设计思维课程封面" })).toHaveProperty("src", new URL(oldCover, window.location.href).href);
    fireEvent.click(screen.getByRole("button", { name: "AI 重绘" }));

    await waitFor(() => expect(
      screen.getByRole("img", { name: "设计思维课程封面" }),
    ).toHaveProperty("src", new URL(newCover, window.location.href).href));
    expect(await screen.findByText("课程封面已重新生成")).toBeInTheDocument();
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/platform/offerings/course-1")).toHaveLength(1);
  });
  it("uploads a teacher-selected course cover from the course homepage", async () => {
    render(<Page />);
    fireEvent.click(await screen.findByRole("tab", { name: "课程主页" }));
    const file = new File(["image"], "cover.webp", { type: "image/webp" });
    fireEvent.change(screen.getByLabelText("选择课程封面图片"), { target: { files: [file] } });
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(
      "/api/platform/offerings/course-1/cover",
      expect.objectContaining({ method: "PUT", body: expect.any(FormData) }),
    ));
    expect(await screen.findByText("课程封面已上传")).toBeInTheDocument();
  });
  it("moves chapter name editing into the chapter more menu", async () => {
    render(<Page />);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "发现问题更多操作" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "编辑章节名称" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("章节名称")).toHaveValue("发现问题");
  });
  it("shows the invitation code in a wide copy dialog with success feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ success: true }));
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: { ...offering, invitation: { code: "A7B9C2" } } }));
    });
    render(<Page />);
    const invitation = await screen.findByRole("button", { name: /学生邀请码/ });
    expect(screen.queryByDisplayValue("A7B9C2")).toBeNull();
    fireEvent.click(invitation);
    expect(screen.getByRole("dialog")).toHaveClass("pbl-invitation-dialog");
    expect(screen.getByRole("img", { name: "CoTeach" })).toBeInTheDocument();
    expect(screen.getByLabelText("学生端访问地址")).toHaveTextContent(window.location.host);
    expect(document.querySelectorAll(".pbl-invitation-connector")).toHaveLength(2);
    expect(screen.getByLabelText("加入课程步骤")).toHaveTextContent(/打开电脑浏览器.*注册 \/ 登录.*输入课程邀请码/);
    expect(screen.getByLabelText("学生邀请码")).toHaveTextContent("A7B 9C2");
    fireEvent.click(screen.getByRole("button", { name: "复制邀请码" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("A7B9C2"));
    expect(await screen.findByText("邀请码已复制")).toBeInTheDocument();
  });
  it.each(["campus.coteach.cn", "coteach.cn", "localhost:3100"])("shows the current deployment %s in the invitation dialog", async host => {
    const actualWindow = window;
    vi.stubGlobal("window", new Proxy(actualWindow, {
      get(target, key) {
        return key === "location" ? { ...actualWindow.location, host } : Reflect.get(target, key, target);
      },
    }));
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/api/platform/templates?view=picker"
      ? { templates: [] } : { offering: { ...offering, invitation: { code: "A7B9C2" } } })));
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: /学生邀请码/ }));
    expect(screen.getByLabelText("学生端访问地址")).toHaveTextContent(host);
  });
  it("copies the invitation code through the plain-HTTP fallback", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ success: true }));
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [] } : { offering: { ...offering, invitation: { code: "A7B9C2" } } }));
    });
    render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: /学生邀请码/ }));
    fireEvent.click(screen.getByRole("button", { name: "复制邀请码" }));
    await waitFor(() => expect(execCommand).toHaveBeenCalledWith("copy"));
    expect(await screen.findByText("邀请码已复制")).toBeInTheDocument();
  });
});


describe("课堂主入口", () => {
  function classrooms(status?: string, published = true) {
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method) return new Response(JSON.stringify({ instance: { id: "new-run", status: "scheduled" } }));
      return new Response(JSON.stringify(url === "/api/platform/templates?view=picker" ? { templates: [{ id: "template", title: "课堂教案", status: "ACTIVE", versions: [{ id: "version", version: 1, status: published ? "published" : "draft" }] }] } : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [{ id: "activity", title: "项目课堂", type: "Classroom", isOpen: true, templateId: "template", instances: status ? [{ id: "run", status }] : [] }] }] } }));
    });
  }
  it("keeps a linked lesson disabled while checking its version and retries a failed picker read in place", async () => {
    let finishRead!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finishRead = resolve; });
    let attempts = 0;
    fetcher.mockImplementation(async (url: string) => {
      if (url !== "/api/platform/templates?view=picker") return Response.json({});
      if (++attempts === 1) return pending;
      return Response.json({ templates: [{ id: "template", title: "课堂教案", status: "ACTIVE", versions: [{ id: "version", version: 1, status: "published" }] }] });
    });
    const activity = { id: "activity", title: "项目课堂", type: "Classroom", isOpen: true, templateId: "template", instances: [] };
    render(<Page initialOffering={{ ...offering, chapters: [{ ...offering.chapters[0], activities: [activity] }] }} />);
    expect(await screen.findByText("正在加载可选教案…")).toBeVisible();
    const entry = screen.getByRole("button", { name: "打开“项目课堂”：等待确认教案" });
    expect(entry).toBeDisabled();
    expect(screen.queryByRole("link", { name: "前往课程库" })).toBeNull();
    finishRead(Response.json({ message: "教案暂时不可用" }, { status: 503 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("教案暂时不可用");
    expect(entry).toBeDisabled();
    expect(screen.queryByRole("link", { name: "前往课程库" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "进入课堂" })).toBeEnabled();
    expect(attempts).toBe(2);
    expect(fetcher.mock.calls.some(([url]) => url.endsWith("/instance"))).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
  it.each([["scheduled", "进入课堂", "/teacher/teach/run/setup"], ["teaching", "继续授课", "/teacher/teach/run/setup?enter=1"], ["finished", "查看课堂记录", "/teacher/classrooms/run"]])("routes %s with one teaching entry", async (status, label, href) => {
    classrooms(status); render(<Page />);
    const entry = await screen.findByRole("link", { name: label });
    const mainArea = screen.getByRole("link", { name: `打开“项目课堂”：${label}` });
    expect(entry).toHaveAttribute("href", href);
    expect(mainArea).toHaveAttribute("href", href);
    expect(mainArea).toContainElement(screen.getByText("项目课堂"));
    if (status === "scheduled") expect(screen.queryByRole("link", { name: "批阅作业" })).toBeNull();
    else expect(screen.getByRole("link", { name: "批阅作业" })).toHaveAttribute("href", "/teacher/classrooms/run/grading");
    expect(entry).toHaveClass("pbl-row-secondary-action");
    expect(entry.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(screen.queryByRole("button", { name: "开始课堂" })).toBeNull();
    expect(screen.queryByRole("button", { name: "结束课堂" })).toBeNull();
    expect(screen.queryByRole("button", { name: "配置" })).toBeNull();
  });
  it("keeps classroom and dashboard actions icon-first with the same control structure", async () => {
    fetcher.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === "/api/platform/templates?view=picker"
        ? { templates: [{ id: "template", title: "课堂教案", status: "ACTIVE", versions: [{ id: "version", version: 1, status: "published" }] }] }
        : { offering: { ...offering, chapters: [{ ...offering.chapters[0], activities: [
          { id: "activity", title: "项目课堂", type: "Classroom", isOpen: true, templateId: "template", instances: [{ id: "run", status: "teaching" }] },
          { id: "survey", title: "课堂反馈", type: "Form", isOpen: true, instances: [] },
        ] }] } },
    )));
    render(<Page />);
    const classroom = await screen.findByRole("link", { name: "继续授课" });
    const dashboard = screen.getByRole("link", { name: "查看结果" });
    expect(classroom).toHaveClass("pbl-row-secondary-action");
    expect(dashboard).toHaveClass("pbl-row-secondary-action");
    expect(classroom.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(dashboard.firstElementChild?.tagName.toLowerCase()).toBe("svg");
  });
  it("creates a scheduled run then opens setup without a start request", async () => {
    classrooms(); render(<Page />);
    fireEvent.click(await screen.findByRole("button", { name: "进入课堂" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/teacher/teach/new-run/setup"));
    expect(fetcher).toHaveBeenCalledWith("/api/platform/activities/activity/instance", expect.objectContaining({ method: "POST", body: JSON.stringify({ templateVersionId: "version" }) }));
    expect(fetcher.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
  });
  it("keeps creation failures reviewable and does not navigate or start teaching", async () => {
    classrooms(); render(<Page />);
    const enter = await screen.findByRole("button", { name: "进入课堂" });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ message: "教案已更新，请重新选择" }), { status: 409 }));
    fireEvent.click(enter);
    expect(await screen.findByRole("alert")).toHaveTextContent("教案已更新，请重新选择");
    expect(push).not.toHaveBeenCalled();
    expect(enter).toBeEnabled();
  });
  it("explains an unpublished lesson instead of creating an unusable run", async () => {
    classrooms(undefined, false); render(<Page />);
    expect(await screen.findByRole("link", { name: "前往课程库" })).toHaveAttribute("href", "/teacher/templates");
    expect(screen.queryByRole("button", { name: "进入课堂" })).toBeNull();
  });
});

describe("目录位置编辑", () => {
  const content = { id: "resource", title: "观察指南", type: "Resource", isOpen: true, version: 4 };
  const first = { ...offering.chapters[0], activities: [content, { ...content, id: "second", title: "调研任务" }] };
  const last = { ...offering.chapters[0], id: "chapter-2", title: "作品交流", isOpen: false };
  const course = { ...offering, chapters: [first, last] };
  const endpoint = "/api/platform/offerings/course-1/chapters";

  it("inserts at the hovered boundary and keeps the top button as append", async () => {
    render(<Page initialOffering={course} />);
    fireEvent.click(screen.getByRole("button", { name: "在“作品交流”前添加章节" }));
    expect(screen.getByText("插入到“作品交流”之前")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "添加章节" }));
    expect(screen.queryByText("插入到“作品交流”之前")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "在“作品交流”前添加章节" }));
    fireEvent.change(screen.getByLabelText("章节名称"), { target: { value: "整理证据" } });
    fireEvent.click(screen.getByRole("dialog").querySelector(".pbl-dialog-primary")!);
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      method: "POST", body: JSON.stringify({ title: "整理证据", beforeId: last.id }),
    })));
  });

  it("moves one item into an empty collapsed chapter, preserving the original sibling for concurrency checks", async () => {
    const moved = [{ ...first, activities: first.activities.slice(1) }, { ...last, activities: [content] }];
    fetcher.mockImplementation(async (_url: string, options?: RequestInit) => Response.json(options?.method ? { ok: true } : { offering: { ...course, chapters: moved } }));
    const { container } = render(<Page initialOffering={course} />);
    fireEvent.click(screen.getByRole("button", { name: /作品交流\s*0 项学习内容/ }));
    fireEvent.click(screen.getByRole("button", { name: "移动内容“观察指南”" }));
    expect(screen.getByRole("button", { name: "确认移动" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("目标章节"), { target: { value: last.id } });
    expect(screen.getByText(/移入后学生不可见/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认移动" }));
    await screen.findByText("内容位置已保存");
    expect(JSON.parse(fetcher.mock.calls.find(([url]) => url === endpoint)![1].body)).toEqual({
      kind: "activity", id: content.id, version: 4, fromChapterId: first.id, toChapterId: last.id, beforeId: null, sourceBeforeId: "second",
    });
    expect(container.querySelector('[data-chapter="chapter-2"] [data-activity="resource"]')).toHaveTextContent("2.1");
    expect(container.querySelectorAll('[data-activity="resource"]')).toHaveLength(1);
  });

  it("restores the whole chapter and its children if both saving and reloading fail", async () => {
    fetcher.mockRejectedValue(new Error("网络中断"));
    const { container } = render(<Page initialOffering={course} />);
    fireEvent.click(screen.getByRole("button", { name: "移动章节“发现问题”" }));
    fireEvent.change(screen.getByLabelText("放置位置"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "确认移动" }));
    expect(container.querySelector("[data-chapter]")).toHaveAttribute("data-chapter", last.id);
    await screen.findByText("网络中断");
    expect(JSON.parse(fetcher.mock.calls.find(([url]) => url === endpoint)![1].body)).toEqual({ kind: "chapter", id: first.id, version: 2, beforeId: null });
    expect(container.querySelector("[data-chapter]")).toHaveTextContent("观察指南");
    expect(container.querySelector("[data-chapter]")).toHaveTextContent("调研任务");
  });
});
