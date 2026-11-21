import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourcePackageForm } from "./resource-package-form";
import { emptyResourcePackageDraft, type CourseResourcePackage, type ResourcePackageJobSnapshot } from "@/lib/resource-package/types";

function makePackage(): CourseResourcePackage {
  const draft = emptyResourcePackageDraft();
  return {
    schemaVersion: 1, id: "package-1", revision: 1,
    source: { id: "zip-1", fileName: "教学资源包.zip", url: "/api/uploads/zip-1" }, documents: {},
    draft: { ...draft, courseName: "人工智能教育", grade: "本科一年级", drivingQuestion: "如何设计适切的 AI 教学活动？", learningObjectives: ["比较教学方法"], expectedOutcome: "教学设计方案", lessonCount: 3, minutesPerLesson: 45, totalMinutes: 135,
      knowledgePoints: [{ name: "教学理论", description: "比较理论边界", subPoints: ["建构主义", "认知主义"] }],
      stages: draft.stages.map((stage, index) => ({ ...stage, durationMin: [15, 30, 60, 20, 10][index], requirements: "按任务要求学习" })),
    },
  };
}
function ready(pack = makePackage()): ResourcePackageJobSnapshot {
  return { id: "job-1", status: "ready", progress: 100, message: "解析完成", package: pack };
}

describe("ResourcePackageForm", () => {
  beforeEach(() => { window.sessionStorage.clear(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("uploads a ZIP as a private resource package and displays parsed requirements", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      if (String(input) === "/api/uploads") return Response.json({ id: "zip-1" });
      return Response.json({ job: init?.method === "POST" ? ready() : null });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    await waitFor(() => expect((screen.getByLabelText("上传课堂资源包") as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("上传课堂资源包"), { target: { files: [new File(["example"], "资源包.zip", { type: "application/zip" })] } });
    expect(await screen.findByDisplayValue("本科一年级")).toBeTruthy();
    expect((screen.getByLabelText("课程总分钟数（必填）") as HTMLInputElement).value).toBe("135");
    expect((screen.getByLabelText("知识讲授分钟数") as HTMLInputElement).value).toBe("30");
    const upload = requests.find((request) => request.url === "/api/uploads")?.init?.body as FormData;
    expect(upload.get("purpose")).toBe("course-resource-package");
    expect(upload.get("courseId")).toBe("course-1");
    const start = requests.find((request) => request.url.endsWith("/resource-package") && request.init?.method === "POST");
    expect(JSON.parse(String(start?.init?.body))).toEqual({ uploadId: "zip-1" });
  });

  it("rejects unsupported files and oversized ZIPs before upload", async () => {
    const fetchMock = vi.fn(async () => Response.json({ job: null }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const input = screen.getByLabelText("上传课堂资源包");
    fireEvent.change(input, { target: { files: [new File(["text"], "教案.docx")] } });
    expect(screen.getByText("请上传 ZIP 格式的完整资源包。")).toBeTruthy();
    const large = new File(["x"], "超大.zip");
    Object.defineProperty(large, "size", { value: 50 * 1024 * 1024 + 1 });
    fireEvent.change(input, { target: { files: [large] } });
    expect(screen.getByText("资源包不能超过 50 MiB。")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks conflicting minutes and confirms the corrected full draft with revision", async () => {
    const pack = makePackage();
    pack.draft.stages[1].durationMin = 40;
    const confirm = vi.fn();
    const onConfirmed = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        confirm(body);
        return Response.json({ job: ready({ ...pack, draft: body.draft, revision: 2, confirmedAt: "2026-09-12T01:00:00Z" }) });
      }
      return Response.json({ job: ready(pack) });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={onConfirmed} />);
    const button = await screen.findByRole("button", { name: "确认并保存教学要求" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("五阶段时长之和必须等于课程总分钟数，请修正教案时间。")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("知识讲授分钟数"), { target: { value: "30" } });
    fireEvent.click(button);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ action: "confirm", revision: 1, draft: expect.objectContaining({ totalMinutes: 135, stages: expect.arrayContaining([expect.objectContaining({ key: "ai-learning", durationMin: 30 })]) }) })));
    await waitFor(() => expect(onConfirmed).toHaveBeenLastCalledWith(expect.objectContaining({ id: "package-1", revision: 2, confirmedAt: expect.any(String) })));
  });

  it("saves edited lecture section minutes with the adjusted stage duration", async () => {
    const pack = makePackage();
    pack.draft.stageMode = "configurable";
    pack.draft.lectureSections = [{ title: "建构主义", durationMin: 20 }, { title: "认知主义", durationMin: 10 }];
    const confirm = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "PATCH") return Response.json({ job: ready(pack) });
      const body = JSON.parse(String(init.body));
      confirm(body);
      return Response.json({ job: ready({ ...pack, draft: body.draft, revision: 2, confirmedAt: "2026-09-12T01:00:00Z" }) });
    }));
    render(<ResourcePackageForm courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    const save = await screen.findByRole("button", { name: "确认并保存教学要求" });
    expect(screen.getByLabelText("建构主义（分钟）")).toHaveValue(20);
    fireEvent.change(screen.getByLabelText("知识讲授分钟数"), { target: { value: "35" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("建构主义（分钟）"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("认知主义（分钟）"), { target: { value: "" } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ draft: expect.objectContaining({
      stages: expect.arrayContaining([expect.objectContaining({ key: "ai-learning", durationMin: 35 })]),
      lectureSections: [{ title: "建构主义", durationMin: 25 }, { title: "认知主义", durationMin: null }],
    }) })));
  });

  it("shows the lesson-plan package metadata without requiring retired version fields", async () => {
    const pack = makePackage();
    pack.handoff = { handoffFormatVersion: 2, name: "classroom-lesson-plan", description: "人工智能的理解——从数据到语义", rootPath: "lesson-plan-skill",
      documents: { knowledge: { handoffFormatVersion: 2, resourceType: "KNOWLEDGE" }, lessonPlan: { handoffFormatVersion: 2, resourceType: "LESSON_PLAN" } } };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ job: ready(pack) })));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    expect(await screen.findByText("教案交接包 · classroom-lesson-plan")).toBeTruthy();
    expect(screen.getByText("人工智能的理解——从数据到语义")).toBeTruthy();
    expect(screen.getByText("目录：lesson-plan-skill")).toBeTruthy();
    expect(screen.queryByText(/未提供或不一致|版本未提供/)).toBeNull();
    expect((screen.getByRole("button", { name: "确认并保存教学要求" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps teacher review in the original timetable without inserting an unsupported stage", async () => {
    const pack = makePackage();
    pack.draft.drivingQuestion = "";
    pack.draft.expectedOutcome = "";
    pack.draft.stageMode = "explicit";
    pack.draft.teachingSchedule = [
      { title: "整体知识框架梳理", stageKey: "launch", startMinute: 0, endMinute: 15, teacherActions: "梳理学习内容与整体安排", studentActions: "明确学习路径", aiActions: "本阶段AI不参与", resources: "教师PPT", designIntent: "建立整体认知框架" },
      { title: "跟随AI讲师学习本课知识", stageKey: "ai-learning", startMinute: 15, endMinute: 75, teacherActions: "观察学习进度", studentActions: "完成即时练习", aiActions: "承担全部知识讲授", resources: "知识点资料", designIntent: "帮助理解知识" },
      { title: "教师总结与重难点讲解", startMinute: 75, endMinute: 90, teacherActions: "基于共性问题组织重难点讲解", studentActions: "查漏补缺", aiActions: "", resources: "", designIntent: "巩固学习效果" },
      { title: "学生课堂实践", stageKey: "make", startMinute: 90, endMinute: 135, teacherActions: "巡视与引导", studentActions: "完成实践", aiActions: "", resources: "", designIntent: "应用所学知识" },
    ];
    pack.draft.stages = pack.draft.stages.filter((stage) => ["launch", "ai-learning", "make"].includes(stage.key))
      .map((stage) => ({ ...stage, durationMin: stage.key === "launch" ? 15 : stage.key === "ai-learning" ? 60 : 45 }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ job: ready(pack) })));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    expect(await screen.findByText(/原教案时段：0–15 · 15–75 · 75–90 · 90–135 分钟/)).toBeTruthy();
    expect(screen.getByText("0–15 分钟 · 整体知识框架梳理")).toBeTruthy();
    expect(screen.getByText("15–75 分钟 · 跟随AI讲师学习本课知识")).toBeTruthy();
    expect(screen.getByText("75–90 分钟 · 教师总结与重难点讲解")).toBeTruthy();
    expect(screen.getByText("90–135 分钟 · 学生课堂实践")).toBeTruthy();
    expect(screen.getByText("基于共性问题组织重难点讲解")).toBeTruthy();
    expect(screen.getByText("查漏补缺")).toBeTruthy();
    expect(screen.getByText("承担全部知识讲授")).toBeTruthy();
    expect(screen.getByText("教师PPT")).toBeTruthy();
    expect(screen.getByText("巩固学习效果")).toBeTruthy();
    expect(screen.getByLabelText("驱动问题（可选）")).toHaveProperty("value", "");
    expect(screen.getByLabelText("驱动问题（可选）").getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByLabelText("预期成果（可选）")).toHaveProperty("value", "");
    expect(screen.getByText(/教案环节“教师总结与重难点讲解”无法匹配现有教学阶段/)).toBeTruthy();
    expect(screen.queryByLabelText("教师总结分钟数")).toBeNull();
    expect(screen.queryByRole("button", { name: "采用阶段合计" })).toBeNull();
    expect(screen.queryByLabelText("成果展示分钟数")).toBeNull();
    expect(screen.queryByLabelText("反思评价分钟数")).toBeNull();
    expect(screen.queryByText(/五阶段|五个阶段|按一个学生与 AI 虚拟伙伴/)).toBeNull();
    expect(screen.getByRole("button", { name: "确认并保存教学要求" })).toHaveProperty("disabled", true);
  });

  it("accepts a valid explicit subset without requiring omitted stages or project-only fields", async () => {
    const pack = makePackage();
    pack.draft.stageMode = "explicit";
    pack.draft.drivingQuestion = "";
    pack.draft.expectedOutcome = "";
    pack.draft.stages = pack.draft.stages.filter((stage) => ["launch", "ai-learning", "make"].includes(stage.key))
      .map((stage) => ({ ...stage, durationMin: stage.key === "launch" ? 15 : 60 }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ job: ready(pack) })));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    const confirm = await screen.findByRole("button", { name: "确认并保存教学要求" });
    expect(confirm).toHaveProperty("disabled", false);
    expect(screen.getByLabelText("驱动问题（可选）")).toHaveProperty("value", "");
    expect(screen.getByLabelText("预期成果（可选）")).toHaveProperty("value", "");
    expect(screen.queryByLabelText("成果展示分钟数")).toBeNull();
    expect(screen.queryByLabelText("反思评价分钟数")).toBeNull();
    expect(screen.queryByText(/五阶段|五个阶段|按一个学生与 AI 虚拟伙伴/)).toBeNull();
    fireEvent.change(screen.getByLabelText("知识讲授分钟数"), { target: { value: "65" } });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("知识讲授分钟数"), { target: { value: "60" } });
    expect(confirm).toHaveProperty("disabled", false);
  });

  it("imports configurable stage defaults without requiring the source timetable to fill five phases", async () => {
    const pack = makePackage();
    pack.draft.stageMode = "configurable";
    pack.draft.drivingQuestion = "";
    pack.draft.expectedOutcome = "";
    pack.draft.stages = pack.draft.stages.map((stage, index) => ({ ...stage, enabled: index < 3, durationMin: [15, 60, 45, null, null][index] }));
    pack.draft.teachingSchedule = [{ title: "教师总结与重难点讲解", startMinute: 75, endMinute: 90, teacherActions: "保留教师总结活动", studentActions: "回顾知识", aiActions: "", resources: "", designIntent: "巩固学习效果" }];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ job: ready(pack) })));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    const confirm = await screen.findByRole("button", { name: "确认并保存教学要求" });
    expect(confirm).toHaveProperty("disabled", false);
    expect(screen.getByText("75–90 分钟 · 教师总结与重难点讲解")).toBeTruthy();
    expect(screen.getByText("先生成知识讲授，其余阶段可在课程详情中开关和补充资料。")).toBeTruthy();
    expect(screen.getByLabelText("成果展示分钟数")).toHaveProperty("value", "");
    expect(screen.getByLabelText("成果展示分钟数").getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByLabelText("驱动问题（可选）")).toHaveProperty("value", "");
    expect(screen.queryByText(/五阶段时长之和|无法匹配现有教学阶段/)).toBeNull();
    expect(screen.queryByRole("button", { name: "采用阶段合计" })).toBeNull();
    fireEvent.change(screen.getByLabelText("知识讲授分钟数"), { target: { value: "" } });
    expect(screen.getByLabelText("知识讲授分钟数").getAttribute("aria-invalid")).toBeNull();
    expect(confirm).toHaveProperty("disabled", false);
  });

  it("shows handoff evidence and sends a revision-bound planning acknowledgement", async () => {
    const pack = makePackage();
    pack.handoff = { handoffFormatVersion: 1, projectId: "project-1", packageId: "handoff-1", presentationVersion: 1,
      documents: { knowledge: { handoffFormatVersion: 1, projectId: "project-1", packageId: "handoff-1", presentationVersion: 1, resourceType: "KNOWLEDGE", resourceVersion: 2 },
        lessonPlan: { handoffFormatVersion: 1, projectId: "project-1", packageId: "handoff-1", presentationVersion: 1, resourceType: "LESSON_PLAN", resourceVersion: 3 } } };
    pack.planningIssueVersion = "issues-v1";
    pack.planningIssues = [{ id: "duration-review", kind: "duration", severity: "warning", requiresAcknowledgement: true, summary: "时间描述不一致", detail: "阶段时间表为59分钟，正文描述为85分钟。", suggestion: "确认采用阶段时间表", evidence: [] },
      { id: "evidence-review", kind: "evidence", severity: "info", requiresAcknowledgement: false, summary: "证据状态为PARTIAL", detail: "部分内容待核对", suggestion: "保留提示", evidence: [] }];
    const mutation = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") { mutation(JSON.parse(String(init.body))); return Response.json({ job: ready({ ...pack, revision: 2, confirmedAt: new Date().toISOString() }) }); }
      return Response.json({ job: ready(pack) });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    expect(await screen.findByText(/格式 v1 · 项目 project-1/)).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "确认并保存教学要求" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/我已核对上述规划问题/));
    fireEvent.click(confirm);
    await waitFor(() => expect(mutation).toHaveBeenCalledWith(expect.objectContaining({ action: "confirm", acknowledgement: { issueVersion: "issues-v1", issueIds: ["duration-review"] } })));
  });

  it("restores unsaved edits without treating them as confirmed", async () => {
    const pack = { ...makePackage(), confirmedAt: "2026-09-12T00:00:00Z" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ job: ready(pack) })));
    const callback = vi.fn();
    const view = render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={callback} />);
    await screen.findByDisplayValue("本科一年级");
    fireEvent.change(screen.getByLabelText("授课对象（专业、年级或学段，必填）"), { target: { value: "本科二年级" } });
    expect(callback).toHaveBeenLastCalledWith(null);
    view.unmount();
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={callback} />);
    expect(await screen.findByDisplayValue("本科二年级")).toBeTruthy();
    expect(callback).toHaveBeenLastCalledWith(null);
    expect(screen.getByText("有修改待确认")).toBeTruthy();
  });

  it("preserves parsed knowledge provenance when a child description is edited", async () => {
    const pack = makePackage();
    pack.draft.knowledgePoints[0] = {
      ...pack.draft.knowledgePoints[0],
      subPoints: ["建构主义：主动建构", "认知主义：信息加工"],
      children: [
        { id: "knowledge-1", name: "建构主义", description: "主动建构", taskAssociation: "课堂案例分析", sources: ["KB:1"], source: { documentRole: "knowledge", locator: "第12行", quote: "建构主义" } },
        { id: "knowledge-2", name: "认知主义", description: "信息加工", taskAssociation: "课堂设计", sources: ["KB:2"] },
      ],
    };
    const mutation = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)); mutation(body);
        return Response.json({ job: ready({ ...pack, revision: 2, draft: body.draft, confirmedAt: new Date().toISOString() }) });
      }
      return Response.json({ job: ready(pack) });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    const knowledgeSummary = await screen.findByText("知识与证据", { selector: "strong" });
    (knowledgeSummary.closest("details") as HTMLDetailsElement).open = true;
    const field = await screen.findByLabelText(/^知识点 1 子知识点（每行一项，名称：说明）/);
    fireEvent.change(field, { target: { value: "建构主义：由学生主动建构\n认知主义：信息加工" } });
    fireEvent.click(screen.getByRole("button", { name: "确认并保存教学要求" }));
    await waitFor(() => expect(mutation).toHaveBeenCalled());
    expect(mutation.mock.calls[0][0].draft.knowledgePoints[0].children[0]).toMatchObject({
      id: "knowledge-1", description: "由学生主动建构", taskAssociation: "课堂案例分析", sources: ["KB:1"],
      source: { documentRole: "knowledge", locator: "第12行", quote: "建构主义" },
    });
  });

  it("refreshes structured showcase logistics when the showcase text changes", async () => {
    const pack = makePackage();
    pack.draft.showcasePlan = { presenterCount: 8, presentationSec: 60 };
    pack.draft.stages[3].teacherActions = "选取学生现场汇报";
    const mutation = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)); mutation(body);
        return Response.json({ job: ready({ ...pack, revision: 2, draft: body.draft, confirmedAt: new Date().toISOString() }) });
      }
      return Response.json({ job: ready(pack) });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    await screen.findByDisplayValue("本科一年级");
    fireEvent.change(screen.getByLabelText("成果展示：教师行动"), { target: { value: "随机选取3名同学现场汇报，每位同学汇报2分钟，提问30秒，衔接10秒。" } });
    await waitFor(() => expect((screen.getByLabelText("每人展示（秒）") as HTMLInputElement).value).toBe("120"));
    fireEvent.click(screen.getByRole("button", { name: "确认并保存教学要求" }));
    await waitFor(() => expect(mutation).toHaveBeenCalled());
    expect(mutation.mock.calls[0][0].draft.showcasePlan).toEqual({ presenterCount: 3, presentationSec: 120, discussionSec: 30, transitionSec: 10 });
  });

  it("shows sourced teaching priorities and omits fields absent from the handoff", async () => {
    const pack = makePackage();
    pack.draft.projectTask = "个人完成初步教案";
    pack.draft.teachingHighlights = ["辨析教学理论与方法"];
    pack.draft.teachingDifficulties = ["把抽象机制转化为活动"];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ job: ready(pack) })));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    expect(await screen.findByLabelText("项目任务")).toHaveProperty("value", "个人完成初步教案");
    expect(screen.getByLabelText("AI知识教学重点（每行一项）")).toHaveProperty("value", "辨析教学理论与方法");
    expect(screen.getByLabelText("AI知识理解难点（每行一项）")).toHaveProperty("value", "把抽象机制转化为活动");
    expect(screen.queryByLabelText("学情参考")).toBeNull();
    expect(screen.queryByLabelText("项目启动：阶段产出")).toBeNull();
    expect(screen.queryByLabelText("项目启动：AI职责")).toBeNull();
    expect(screen.queryByLabelText("项目启动：课次检查点（每行一项）")).toBeNull();
  });

  it("requires an explicit choice for ambiguous files and submits the selected paths", async () => {
    const retry = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") { retry(JSON.parse(String(init.body))); return Response.json({ job: ready() }); }
      return Response.json({ job: { id: "job-1", status: "needs_selection", progress: 20, message: "找到多份知识文档", candidates: { knowledge: ["文件夹/知识点一.md", "文件夹/知识点二.md"], lessonPlan: ["教案.md"], launchPresentation: ["项目启动.pptx"] } } });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "使用所选文件继续解析" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("知识点文档"), { target: { value: "文件夹/知识点二.md" } });
    fireEvent.click(button);
    await waitFor(() => expect(retry).toHaveBeenCalledWith({ action: "retry", selections: { knowledge: "文件夹/知识点二.md", lessonPlan: "教案.md", launchPresentation: "项目启动.pptx" } }));
  });

  it("shows conversion errors with a retry while retaining the package identity", async () => {
    const retry = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") { retry(JSON.parse(String(init.body))); return Response.json({ job: ready() }); }
      return Response.json({ job: { ...ready(), status: "failed", error: "启动 PPT 转换失败" } });
    }));
    const callback = vi.fn();
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={callback} />);
    expect(await screen.findByText(/资源包暂未处理完成。请联系管理员/)).toBeVisible();
    expect(screen.queryByText("启动 PPT 转换失败")).toBeNull();
    expect(screen.getByText("教学资源包.zip")).toBeTruthy();
    expect(callback).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("button", { name: "重试解析与课件转换" }));
    await waitFor(() => expect(retry).toHaveBeenCalledWith({ action: "retry", selections: {} }));
  });

  it("shows source conflicts without silently adapting and sends an explicit revision-bound authorization", async () => {
    const pack = makePackage(); pack.conflictVersion = "conflicts-v1"; pack.conflicts = [{ id: "groups", kind: "organization", summary: "资源包要求真人分组", reason: "系统使用个人与AI伙伴协作", suggestion: "全员提交，教师选取部分学生现场汇报", evidence: [{ documentRole: "launchPresentation", locator: "第4页", quote: "每组5名学生" }] }];
    const mutation = vi.fn(); const onConfirmed = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") { mutation(JSON.parse(String(init.body))); return Response.json({ job: { ...ready(pack), status: "queued" } }); }
      return Response.json({ job: { ...ready(pack), status: "blocked" } });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={onConfirmed} />);
    expect(await screen.findByText("先处理课堂流程冲突")).toBeTruthy();
    expect(screen.getByRole("link", { name: "下载上游修改反馈" }).getAttribute("href")).toContain("download=feedback");
    expect(mutation).not.toHaveBeenCalled();
    expect(onConfirmed).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("button", { name: "按系统流程适配后继续" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledWith(expect.objectContaining({ action: "adapt", revision: 1, conflictVersion: "conflicts-v1", draft: expect.objectContaining({ totalMinutes: 135 }) })));
  });
  it("resumes a persisted running parse on refresh and prevents replacing its input", async () => {
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      reads += 1;
      return Response.json({ job: reads === 1 ? { id: "job-1", status: "running", progress: 55, message: "正在转换项目启动课件" } : ready() });
    }));
    render(<ResourcePackageForm teacherId="teacher-1" courseId="course-1" disabled={false} onConfirmed={vi.fn()} />);
    expect(await screen.findByText("正在转换项目启动课件")).toBeTruthy();
    expect((screen.getByLabelText("上传课堂资源包") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("progressbar", { name: "资源包解析进度" }) as HTMLProgressElement).value).toBe(55);
    expect(await screen.findByDisplayValue("本科一年级", {}, { timeout: 3_000 })).toBeTruthy();
    expect((screen.getByLabelText("上传课堂资源包") as HTMLInputElement).disabled).toBe(false);
  });
});
