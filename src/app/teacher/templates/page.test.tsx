import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPblTemplateCourse, encodePblTemplate } from "@/lib/platform/pbl-template";
import { emptyResourcePackageDraft } from "@/lib/resource-package/types";
import TeacherTemplatesPage from "./course-library";
import { courseCardContent } from "@/lib/platform/course-card";
const navigation = vi.hoisted(() => ({ push: vi.fn(), scope: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/teacher/templates",
  useSearchParams: () => new URLSearchParams({ scope: navigation.scope }),
}));
const content = { schemaVersion: 1, title: "雨水收集", subject: "科学", grade: "七年级", durationMinutes: 45, summary: "设计校园雨水收集装置。", learningObjectives: ["计算集水面积"], outline: [{ title: "调查与设计", durationMinutes: 45, description: "测量集水区并提出方案。" }], resources: [] };
const template = { id: "template-1", title: content.title, description: content.summary, status: "ACTIVE", opened: false, createdAt: "2026-09-20T01:02:03.000Z", updatedAt: "2026-09-21T04:05:06.000Z", versions: [{ id: "version-1", version: 1, status: "PUBLISHED", snapshot: content }] };
const fetchMock = vi.fn();

function completedPblSnapshot(id: string, input: { name: string; coverImageUrl?: string }) {
  const course = createPblTemplateCourse(id, input);
  course.content.classroomGenerationRun = {
    scope: "full-course",
    status: "completed",
    generatedOutlineIds: ["page-1"],
    fullOutlineCount: 1,
  };
  return encodePblTemplate(course);
}

describe("teacher course library", () => {
  beforeEach(() => { vi.clearAllMocks(); navigation.scope = ""; vi.stubGlobal("fetch", fetchMock); fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [template] }) }); });
  afterEach(() => vi.unstubAllGlobals());
  it("renders server cards without fetching the list and loads the exact version only when opening it", async () => {
    const version = { id: "version-1", version: 1, status: "PUBLISHED" };
    const compact = { ...template, versions: [version], versionCount: 3, card: courseCardContent(content) };
    fetchMock.mockImplementation(async (url: string) => url.includes("/versions?versionId=version-1")
      ? Response.json({ version: { id: version.id, snapshot: content } })
      : Response.json({ user: { role: "teacher" } }));
    render(<TeacherTemplatesPage initialLibrary={{ scope: "mine", templates: [compact], sharedCourses: [] }} admin={false} />);
    expect(screen.getByRole("heading", { name: content.title })).toBeVisible();
    expect(fetchMock.mock.calls.some(([url]) => url.startsWith("/api/platform/templates"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "查看课程" }));
    expect(await screen.findByText("计算集水面积")).toBeVisible();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes("/versions?versionId=version-1"))).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "编辑课程内容" }));
    expect(screen.getByLabelText("课程名称")).toHaveValue(content.title);
  });
  it("keeps the previous server tree on its scoped list during a history transition", async () => {
    const compact = { ...template, card: courseCardContent(content) };
    navigation.scope = "site";
    const { rerender } = render(<TeacherTemplatesPage serverScope="site" initialLibrary={{ scope: "site", templates: [], sharedCourses: [] }} admin={false} />);
    navigation.scope = "mine";
    rerender(<TeacherTemplatesPage serverScope="site" initialLibrary={{ scope: "site", templates: [], sharedCourses: [] }} admin={false} />);
    rerender(<TeacherTemplatesPage key="mine" serverScope="mine" initialLibrary={{ scope: "mine", templates: [compact], sharedCourses: [] }} admin={false} />);
    expect(screen.getByRole("heading", { name: content.title })).toBeVisible();
    expect(fetchMock.mock.calls.some(([url]) => url.startsWith("/api/platform/templates"))).toBe(false);
  });
  it("keeps editing disabled when the pinned snapshot cannot be loaded and retries the selected version", async () => {
    const version = { id: "version-1", version: 1, status: "PUBLISHED" };
    const compact = { ...template, versions: [version], card: courseCardContent(content) };
    let failed = true;
    fetchMock.mockImplementation(async (url: string) => {
      if (!url.includes("/versions?versionId=")) return Response.json({ user: { role: "teacher" } });
      if (failed) return Response.json({ message: "读取版本失败" }, { status: 503 });
      return Response.json({ version: { ...version, snapshot: content } });
    });
    render(<TeacherTemplatesPage initialLibrary={{ scope: "mine", templates: [compact], sharedCourses: [] }} admin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "查看课程" }));
    const failure = await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "编辑课程内容" })).toBeDisabled();
    failed = false;
    fireEvent.click(within(failure).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("计算集水面积")).toBeVisible();
    expect(screen.getByRole("button", { name: "编辑课程内容" })).toBeEnabled();
  });
  it("counts and filters actual preparation states separately from archived courses", async () => {
    const incomplete = encodePblTemplate(createPblTemplateCourse("draft", { name: "备课草稿" }));
    const completed = completedPblSnapshot("complete", { name: "待确认发布课程" });
    const testLesson = encodePblTemplate(createPblTemplateCourse("test", { name: "首小节测试课程" }));
    testLesson.design.content.classroomGenerationRun = { scope: "test-lesson", status: "completed", generatedOutlineIds: ["page"], fullOutlineCount: 3 };
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [
      { ...template, id: "draft", title: "备课草稿", generationStatus: "failed", versions: [{ version: 1, status: "DRAFT", snapshot: incomplete }] },
      { ...template, id: "test", title: "首小节测试课程", versions: [{ version: 1, status: "DRAFT", snapshot: testLesson }] },
      { ...template, id: "generating", title: "正在生成课程", generationStatus: "running", versions: [{ version: 1, status: "DRAFT", snapshot: incomplete }] },
      { ...template, id: "waiting", title: "待确认发布课程", versions: [{ version: 1, status: "DRAFT", snapshot: completed }] },
      { ...template, id: "published", title: "已发布课程", versions: [{ version: 1, status: "PUBLISHED", snapshot: completed }] },
      { ...template, id: "archived", title: "归档课程", status: "ARCHIVED", versions: [{ version: 1, status: "PUBLISHED", snapshot: completed }] },
    ] }) });
    render(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "备课草稿" });
    const filters = within(screen.getByRole("group", { name: "课程状态" }));
    for (const [name, count] of [["全部课程", 5], ["备课中", 2], ["生成中", 1], ["待发布", 1], ["已发布", 1], ["已归档", 1]] as const) {
      expect(filters.getByRole("button", { name })).toHaveTextContent(`${name}${count}`);
    }
    expect(screen.getAllByRole("article")).toHaveLength(5);
    fireEvent.click(filters.getByRole("button", { name: "备课中" }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "首小节测试课程" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "正在生成课程" })).toBeNull();
    fireEvent.click(filters.getByRole("button", { name: "生成中" }));
    expect(screen.getByRole("heading", { name: "正在生成课程" })).toBeVisible();
    fireEvent.click(filters.getByRole("button", { name: "待发布" }));
    expect(screen.getByRole("heading", { name: "待确认发布课程" })).toBeVisible();
    fireEvent.click(filters.getByRole("button", { name: "已发布" }));
    expect(screen.getByRole("heading", { name: "已发布课程" })).toBeVisible();
    fireEvent.click(filters.getByRole("button", { name: "已归档" }));
    expect(screen.getByRole("heading", { name: "归档课程" })).toBeVisible();
    fireEvent.click(filters.getByRole("button", { name: "全部课程" }));
    expect(screen.queryByRole("heading", { name: "归档课程" })).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(5);
    fireEvent.change(screen.getByRole("combobox", { name: "筛选课程状态" }), { target: { value: "archived" } });
    expect(screen.getByRole("heading", { name: "归档课程" })).toBeVisible();
    expect(filters.getByRole("button", { name: "已归档" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(filters.getByRole("button", { name: "全部课程" }));
    expect(screen.getByRole("combobox", { name: "筛选课程状态" })).toHaveValue("all");
  });
  it("keeps the administrator's management scope separate from the open course catalog", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") return Response.json({ user: { role: "admin", displayName: "管理员", username: "admin" } });
      return Response.json({ templates: url.includes("scope=manage") ? [{ ...template, owner: { id: "teacher-2", displayName: "林老师", username: "lin" } }] : [] });
    });
    const { rerender } = render(<TeacherTemplatesPage />);
    await screen.findByText("课程库为空");
    expect(screen.getByRole("link", { name: "我的课程库" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "管理课程" })).toHaveAttribute("href", "/teacher/templates?scope=manage");
    navigation.scope = "manage";
    rerender(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "雨水收集" });
    expect(screen.getByText("林老师")).toBeVisible();
    navigation.scope = "site";
    rerender(<TeacherTemplatesPage />);
    await screen.findByText("暂无开放课程");
    expect(screen.getByRole("link", { name: "全站课程库" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("heading", { name: "雨水收集" })).toBeNull();
  });
  it("shows the enabled stage count in course cards and archived arrangements", async () => {
    const course = createPblTemplateCourse("configured", { name: "自定义流程" });
    const draft = emptyResourcePackageDraft();
    course.content.stagePlan = {
      schemaVersion: 2,
      source: "teacher-input",
      stageMode: "configurable",
      totalMinutes: 40,
      lessonCount: null,
      minutesPerLesson: null,
      stages: draft.stages.map((stage) => ({ ...stage, enabled: stage.key !== "showcase", durationMin: 10 })),
      evaluationCriteria: "",
      reflectionQuestions: [],
    };
    const configured = { ...template, id: course.id, title: course.name, versions: [{ ...template.versions[0], snapshot: encodePblTemplate(course) }] };
    const standard = encodePblTemplate(createPblTemplateCourse("standard", { name: "完整流程" }));
    fetchMock.mockImplementation(async () => Response.json({ templates: [
      template,
      configured,
      { ...configured, id: "archived", title: "归档流程", status: "ARCHIVED" },
      { ...template, id: "standard", title: "完整流程", versions: [{ ...template.versions[0], snapshot: standard }] },
      { ...template, id: "blank", title: "空白课程", versions: [] },
    ] }));
    render(<TeacherTemplatesPage />);
    const card = (title: string) => within(screen.getByRole("heading", { name: title }).closest("article")!);
    await screen.findByRole("heading", { name: "自定义流程" });
    expect(card("自定义流程").getByText("4 阶段")).toBeVisible();
    expect(card("完整流程").getByText("5 阶段")).toBeVisible();
    expect(card("雨水收集").getByText("1 阶段")).toBeVisible();
    expect(card("空白课程").queryByText(/^\d+ 阶段$/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "已归档" }));
    expect(card("归档流程").getByText("4 阶段")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /打开课程 归档流程/ }));
    const preview = within(screen.getByRole("dialog"));
    expect(preview.getByRole("heading", { name: "4 阶段课堂安排" })).toBeVisible();
    expect(preview.queryByText(/成果展示/)).toBeNull();
  });
  it("browses opened courses by author and links a saved version from my library", async () => {
    const shared = {
      templateId: "shared", version: { id: "published", number: 2 }, title: "土壤观察",
      summary: "比较不同土壤", subject: "科学", grade: "三年级", minutes: 40, stageCount: 3, author: "林老师", added: true, opened: true,
    };
    fetchMock.mockImplementation(async (url: string) => Response.json(url.endsWith("mine")
      ? { templates: [template], sharedCourses: [{ ...shared, opened: false }] }
      : { sharedCourses: [shared] }));
    navigation.scope = "site";
    const { rerender } = render(<TeacherTemplatesPage />);
    expect(await screen.findByRole("link", { name: "浏览课程 土壤观察" })).toHaveAttribute("href", "/teacher/templates/shared/shared");
    expect(screen.getByRole("img", { name: "已开放全站浏览" })).toBeVisible();
    expect(screen.getByText("3 阶段")).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), { target: { value: "林老师" } });
    expect(screen.getByRole("heading", { name: "土壤观察" })).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), { target: { value: "" } });
    navigation.scope = "mine";
    rerender(<TeacherTemplatesPage />);
    expect(await screen.findByRole("link", { name: "浏览课程 土壤观察" })).toHaveAttribute("href", "/teacher/templates/shared/shared?scope=mine");
    expect(screen.getByRole("link", { name: "浏览课程 土壤观察" })).toHaveAccessibleDescription("未开放全站浏览");
    expect(screen.getByText("3 阶段")).toBeVisible();
    expect(screen.getByRole("heading", { name: "雨水收集" })).toBeVisible();
  });
  it("refreshes the course card visibility after changing sharing in the preview", async () => {
    let opened = false;
    const published = { id: "version-1", number: 1 };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/visibility")) {
        if (init?.method === "PATCH") opened = JSON.parse(String(init.body)).open;
        return Response.json({ allowed: true, published, shared: opened ? published : null });
      }
      return Response.json({ templates: [{ ...template, opened }] });
    });
    render(<TeacherTemplatesPage />);
    const cardName = /^打开课程 雨水收集/;
    await screen.findByRole("heading", { name: "雨水收集" });
    expect(screen.getByRole("button", { name: cardName })).toHaveAccessibleDescription("未开放全站浏览");
    fireEvent.click(screen.getByRole("button", { name: cardName }));
    fireEvent.click(screen.getByRole("button", { name: "课程开放" }));
    fireEvent.click(await screen.findByRole("button", { name: "开放到全站课程库" }));
    await screen.findByText("已开放第 1 版");
    fireEvent.click(within(screen.getByRole("dialog", { name: "课程开放" })).getByRole("button", { name: /^关闭$/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "雨水收集" })).getByRole("button", { name: /^关闭$/ }));
    expect(await screen.findByRole("button", { name: cardName })).toHaveAccessibleDescription("已开放全站浏览");
  });
  it("shows course contents and keeps the existing published version when editing", async () => {
    render(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "雨水收集" });
    expect(screen.getByRole("navigation", { name: "课程范围" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "管理课程" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看课程" }));
    expect(screen.getByText("计算集水面积")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑课程内容" }));
    fireEvent.change(screen.getByLabelText("课程简介"), { target: { value: "新的教学说明" } });
    fireEvent.click(screen.getByRole("button", { name: "保存新版本" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates/template-1/versions", expect.objectContaining({ method: "POST", body: expect.stringContaining("新的教学说明") })));
  });
  it("creates a durable draft and opens the existing quick generator from the library", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST"
      ? { ok: true, json: async () => ({ templateId: "quick-course" }) }
      : { ok: true, json: async () => ({ templates: [] }) });
    render(<TeacherTemplatesPage />);
    await screen.findByText("课程库为空");
    fireEvent.click(screen.getByRole("button", { name: "新建课程" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates/pbl", expect.objectContaining({ method: "POST", body: "{}" })));
    expect(navigation.push).toHaveBeenCalledWith("/teacher/prepare/quick-course/verify");
    expect(screen.queryByRole("link", { name: "完整五阶段备课" })).toBeNull();
  });
  it("opens generated PBL courses and continue-preparation actions in the publish center", async () => {
    const snapshot = completedPblSnapshot("pbl", { name: "五阶段项目" });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{ ...template, id: "pbl", title: "五阶段项目", versions: [{ version: 1, status: "DRAFT", snapshot }] }] }) });
    render(<TeacherTemplatesPage />);
    expect((await screen.findByRole("link", { name: /打开课程 五阶段项目/ })).getAttribute("href")).toBe("/teacher/prepare/pbl/preview");
    expect(screen.getByRole("link", { name: "查看课程" }).getAttribute("href")).toBe("/teacher/prepare/pbl/preview");
    expect(screen.getByRole("link", { name: /打开课程 五阶段项目/ }).closest("article")).toHaveTextContent("待发布");
    expect(screen.queryByRole("link", { name: "完整五阶段备课" })).toBeNull();
  });
  it("returns an incomplete PBL course to the generation card instead of opening partial details", async () => {
    const snapshot = encodePblTemplate(createPblTemplateCourse("pbl", { name: "尚未完成的项目" }));
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{
      ...template,
      id: "pbl",
      title: "尚未完成的项目",
      versions: [{ version: 1, status: "DRAFT", snapshot }],
    }] }) });
    render(<TeacherTemplatesPage />);

    expect((await screen.findByRole("link", { name: /打开课程 尚未完成的项目/ })).getAttribute("href"))
      .toBe("/teacher/prepare/pbl/verify");
    expect(screen.getByRole("link", { name: "继续备课" }).getAttribute("href"))
      .toBe("/teacher/prepare/pbl/verify");
    expect(screen.getByRole("link", { name: /打开课程 尚未完成的项目/ }).closest("article")).toHaveTextContent("备课中");
  });
  it("returns generating courses to the generation workspace", async () => {
    const snapshot = encodePblTemplate(createPblTemplateCourse("pbl", { name: "生成中的项目" }));
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{
      ...template,
      id: "pbl",
      title: "生成中的项目",
      generationStatus: "running",
      versions: [{ version: 1, status: "DRAFT", snapshot }],
    }] }) });
    render(<TeacherTemplatesPage />);

    expect((await screen.findByRole("link", { name: /打开课程 生成中的项目/ })).getAttribute("href"))
      .toBe("/teacher/prepare/pbl/verify");
    expect(screen.getByRole("link", { name: "查看生成进度" }).getAttribute("href"))
      .toBe("/teacher/prepare/pbl/verify");
    expect(screen.getByRole("link", { name: /打开课程 生成中的项目/ }).closest("article")).toHaveTextContent("生成中");
  });
  it("marks a published course and opens its complete details", async () => {
    const snapshot = completedPblSnapshot("pbl", { name: "已发布的项目" });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{
      ...template,
      id: "pbl",
      title: "已发布的项目",
      versions: [{ version: 3, status: "PUBLISHED", snapshot }],
    }] }) });
    render(<TeacherTemplatesPage />);

    expect((await screen.findByRole("link", { name: /打开课程 已发布的项目/ })).getAttribute("href"))
      .toBe("/teacher/prepare/pbl/preview");
    expect(screen.getByRole("link", { name: "查看课程" }).getAttribute("href"))
      .toBe("/teacher/prepare/pbl/preview");
    expect(screen.getByRole("link", { name: /打开课程 已发布的项目/ }).closest("article")).toHaveTextContent("已发布");
  });
  it("shows the latest generated classroom cover on its course-library card", async () => {
    const coverImageUrl = "/api/openmaic/classroom-media/template-cover-pbl/media/classroom-cover-v2.webp";
    const snapshot = completedPblSnapshot("pbl", {
      name: "人工智能教学法",
      coverImageUrl,
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{
      ...template,
      id: "pbl",
      title: "人工智能教学法",
      versions: [{ version: 2, snapshot }],
    }] }) });

    render(<TeacherTemplatesPage />);

    expect(await screen.findByRole("img", { name: "人工智能教学法课程封面" }))
      .toHaveProperty("src", new URL(coverImageUrl, window.location.href).href);
  });
  it("keeps same-name courses visibly distinct and routes each card by its own id", async () => {
    const snapshot = completedPblSnapshot("source", { name: "相同资源课" });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [
      { ...template, id: "11111111-1111-4111-8111-111111111111", title: "相同资源课", createdAt: "2026-09-20T01:02:03.000Z", updatedAt: "2026-09-20T02:03:04.000Z", versions: [{ version: 1, status: "DRAFT", snapshot }] },
      { ...template, id: "22222222-2222-4222-8222-222222222222", title: "相同资源课", createdAt: "2026-09-21T01:02:03.000Z", updatedAt: "2026-09-22T02:03:04.000Z", versions: [{ version: 1, status: "DRAFT", snapshot }] },
    ] }) });

    const { container } = render(<TeacherTemplatesPage />);

    expect((await screen.findByRole("link", { name: /打开课程 相同资源课（课程编号 11111111）/ })).getAttribute("href"))
      .toBe("/teacher/prepare/11111111-1111-4111-8111-111111111111/preview");
    expect(screen.getByRole("link", { name: /打开课程 相同资源课（课程编号 22222222）/ }).getAttribute("href"))
      .toBe("/teacher/prepare/22222222-2222-4222-8222-222222222222/preview");
    expect(screen.getAllByText("创建时间")).toHaveLength(2);
    expect(screen.getAllByText("最近修改时间")).toHaveLength(2);
    expect(container.querySelectorAll('time[datetime="2026-09-20T01:02:03.000Z"]')).toHaveLength(1);
    expect(container.querySelectorAll('time[datetime="2026-09-22T02:03:04.000Z"]')).toHaveLength(1);
  });
  it("requires confirmation before archiving a reusable course", async () => {
    render(<TeacherTemplatesPage />); await screen.findByRole("heading", { name: "雨水收集" });
    fireEvent.pointerDown(screen.getByRole("button", { name: /更多操作 雨水收集/ }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: /归档 雨水收集/ }));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates/template-1/versions", { method: "DELETE" }));
  });
  it("restores an archived course", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{ ...template, status: "ARCHIVED" }] }) });
    render(<TeacherTemplatesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "已归档" }));
    fireEvent.pointerDown(await screen.findByRole("button", { name: /更多操作 雨水收集/ }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: /恢复 雨水收集/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates/template-1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ action: "restore" }) })));
  });
  it("opens an archived PBL course for read-only review without restoring it", async () => {
    const snapshot = completedPblSnapshot("pbl", { name: "归档的项目课" });
    snapshot.design.summary = "研究校园雨水收集方案";
    snapshot.design.drivingQuestion = "怎样减少校园用水？";
    snapshot.design.learningObjectives = ["估算集水量"];
    snapshot.design.content._openmaicSceneOutlines = [{ id: "page-1", title: "认识雨水循环", audience: "student" }];
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{
      ...template, id: "pbl", title: "归档的项目课", status: "ARCHIVED",
      versions: [{ version: 2, status: "PUBLISHED", snapshot }],
    }] }) });

    render(<TeacherTemplatesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "已归档" }));
    fireEvent.click(await screen.findByRole("button", { name: /打开课程 归档的项目课/ }));

    expect(screen.getByText("怎样减少校园用水？")).toBeTruthy();
    expect(screen.getByText("估算集水量")).toBeTruthy();
    expect(screen.getByText("认识雨水循环")).toBeTruthy();
    expect(screen.getByText("已归档，仅供查看。恢复后可继续备课或安排到教学班。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑课程内容" })).toBeNull();
    expect(screen.queryByRole("link", { name: /到教学班中安排/ })).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method && init.method !== "GET")).toBe(false);
  });
  it("keeps archived course-design details readable without offering edit or scheduling", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{ ...template, status: "ARCHIVED" }] }) });
    render(<TeacherTemplatesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "已归档" }));
    fireEvent.click(await screen.findByRole("button", { name: /打开课程 雨水收集/ }));

    expect(screen.getByText("计算集水面积")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑课程内容" })).toBeNull();
    expect(screen.queryByRole("link", { name: /到教学班中安排/ })).toBeNull();
  });
  it("requires confirmation before deleting an archived course", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [{ ...template, status: "ARCHIVED" }] }) });
    render(<TeacherTemplatesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "已归档" }));
    fireEvent.pointerDown(await screen.findByRole("button", { name: /更多操作 雨水收集/ }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: /删除 雨水收集/ }));
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/platform/templates/template-1")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates/template-1", { method: "DELETE" }));
  });

  it("archives only the selected search results and deletes only the selected archived courses", async () => {
    let courses = [
      { ...template, id: "rain-1", title: "雨水收集一" },
      { ...template, id: "rain-2", title: "雨水收集二" },
      { ...template, id: "soil", title: "土壤观察", description: null },
    ];
    const shared = { templateId: "shared", version: { id: "published", number: 1 }, title: "雨水共享课", author: "林老师", added: true };
    const mutations = vi.fn();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/templates/batch") {
        const { action, templateIds } = JSON.parse(String(init?.body)) as { action: string; templateIds: string[] };
        mutations(action, templateIds);
        courses = action === "archive"
          ? courses.map((item) => templateIds.includes(item.id) ? { ...item, status: "ARCHIVED" } : item)
          : courses.filter((item) => !templateIds.includes(item.id));
        return Response.json({ count: templateIds.length });
      }
      return Response.json({ templates: courses, sharedCourses: [shared] });
    });

    render(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "土壤观察" });
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /选择 土壤观察/ }));
    expect(screen.getByText("已选 1 门")).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), { target: { value: "雨水" } });
    expect(screen.getByRole("button", { name: "批量归档" })).toBeDisabled();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "全选当前结果" }));
    expect(screen.getByText("已选 2 门")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "批量归档" }));
    const archive = screen.getByRole("alertdialog", { name: "归档所选 2 门课程？" });
    expect(within(archive).getByRole("list", { name: "所选课程" })).toHaveTextContent("雨水收集二");
    fireEvent.click(within(archive).getByRole("button", { name: "取消" }));
    expect(mutations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "批量归档" }));
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));
    await screen.findByText(/2 门课程已归档/);
    expect(mutations).toHaveBeenNthCalledWith(1, "archive", ["rain-1", "rain-2"]);

    fireEvent.click(screen.getByRole("button", { name: "已归档" }));
    await screen.findByRole("checkbox", { name: /选择 雨水收集二/ });
    expect(screen.getByRole("button", { name: "批量删除" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "全选当前结果" }));
    fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
    expect(screen.getByRole("alertdialog", { name: "删除所选 2 门课程？" })).toHaveTextContent("删除后无法从课程库恢复");
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await screen.findByText(/2 门课程已从课程库删除/);
    expect(mutations).toHaveBeenNthCalledWith(2, "delete", ["rain-1", "rain-2"]);
    expect(mutations).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "雨水收集二" })).toBeNull());
  });

  it("refreshes a stale archive selection after a rejected batch deletion", async () => {
    let courses = [{ ...template, status: "ARCHIVED" }, { ...template, id: "second", title: "土壤观察", status: "ARCHIVED" }];
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/platform/templates/batch") {
        courses = [courses[0], { ...courses[1], status: "ACTIVE" }];
        return Response.json({ message: "部分课程已不在归档库，请重新选择。" }, { status: 409 });
      }
      return Response.json({ templates: courses });
    });
    render(<TeacherTemplatesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "已归档" }));
    await screen.findByRole("heading", { name: "土壤观察" });
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    fireEvent.click(screen.getByRole("button", { name: "全选当前结果" }));
    fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("部分课程已不在归档库，请重新选择。");
    expect(await screen.findByRole("checkbox", { name: /选择 雨水收集/ })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /选择 土壤观察/ })).toBeNull();
  });

  it("keeps the current library visible when a batch finishes after changing scope", async () => {
    let finishBatch!: (response: Response) => void;
    const mutation = new Promise<Response>((resolve) => { finishBatch = resolve; });
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/platform/templates/batch") return mutation;
      return Response.json({ templates: url.endsWith("scope=mine") ? [template] : [] });
    });
    const { rerender } = render(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "雨水收集" });
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    fireEvent.click(screen.getByRole("button", { name: "全选当前结果" }));
    fireEvent.click(screen.getByRole("button", { name: "批量归档" }));
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));

    navigation.scope = "site";
    rerender(<TeacherTemplatesPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates?view=cards&scope=site", expect.anything()));
    await act(async () => finishBatch(Response.json({ count: 1 })));
    expect(screen.getByRole("heading", { name: "暂无开放课程" })).toBeVisible();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/platform/templates?view=cards&scope=mine")).toHaveLength(1);
  });
});
