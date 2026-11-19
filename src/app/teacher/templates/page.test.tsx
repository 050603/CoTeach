import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPblTemplateCourse, encodePblTemplate } from "@/lib/platform/pbl-template";
import TeacherTemplatesPage from "./page";
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation, usePathname: () => "/teacher/templates" }));
const content = { schemaVersion: 1, title: "雨水收集", subject: "科学", grade: "七年级", durationMinutes: 45, summary: "设计校园雨水收集装置。", learningObjectives: ["计算集水面积"], outline: [{ title: "调查与设计", durationMinutes: 45, description: "测量集水区并提出方案。" }], resources: [] };
const template = { id: "template-1", title: content.title, description: content.summary, status: "ACTIVE", createdAt: "2026-09-20T01:02:03.000Z", updatedAt: "2026-09-21T04:05:06.000Z", versions: [{ id: "version-1", version: 1, status: "PUBLISHED", snapshot: content }] };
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
  beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); fetchMock.mockResolvedValue({ ok: true, json: async () => ({ templates: [template] }) }); });
  afterEach(() => vi.unstubAllGlobals());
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
  it("lets administrators switch between all courses and their own while displaying ownership", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/auth/me") return Response.json({ user: { role: "admin", displayName: "管理员", username: "admin" } });
      return Response.json({ templates: url.includes("scope=mine") ? [] : [{ ...template, owner: { id: "teacher-2", displayName: "林老师", username: "lin" } }] });
    });
    render(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "雨水收集" });
    expect(screen.getByRole("group", { name: "课程范围" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "全站" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("林老师")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "我的" }));
    await screen.findByText("课程库为空");
    expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates?scope=mine", expect.objectContaining({ cache: "no-store" }));
    expect(screen.getByRole("button", { name: "我的" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "全站" }));
    await screen.findByRole("heading", { name: "雨水收集" });
    expect(fetchMock).toHaveBeenCalledWith("/api/platform/templates", expect.objectContaining({ cache: "no-store" }));
  });
  it("shows course contents and keeps the existing published version when editing", async () => {
    render(<TeacherTemplatesPage />);
    await screen.findByRole("heading", { name: "雨水收集" });
    expect(screen.queryByRole("group", { name: "课程范围" })).toBeNull();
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
});
