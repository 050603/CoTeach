import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ call: vi.fn(), settings: vi.fn(async () => ({ endpoint: "fixture", model: "preparation", apiKey: "" })) }));
vi.mock("@/lib/llm/client", () => ({ callLLM: mocks.call, parseLLMJson: JSON.parse }));
vi.mock("@/lib/llm/settings", () => ({ getActiveAiSettings: mocks.settings }));
import { generatePreparationTurn } from "./model";
import { preparationPlanFixture, preparationScheduleFixture } from "./fixtures.test-support";
import type { PreparationQuestion, PreparationSessionSnapshot } from "./types";

const snapshot: PreparationSessionSnapshot = { id: "session", revision: 1, status: "processing", turns: [{ id: "turn:user", role: "user", content: "四年级，45分钟，讨论蒸发", createdAt: "2026-10-23" }], currentQuestion: null, plan: {}, fieldOrigins: {}, readyToConfirm: false, missingFields: [], suggestions: [], referenceIds: [], textbookSelections: [], referenceMaterials: [], confirmed: null, error: null };
const classroomOrganizationQuestion: PreparationQuestion = {
  id: "grouping", prompt: "这节课要选择哪种小组组织形式？", options: [
    { id: "short-lab", label: "全班同步短实验", description: "每人领取实验器材，现场测量蒸发速度。" },
    { id: "stations", label: "小组三轮换站", description: "四人一组，每组轮流到实验台。" },
  ],
};
const screenQuestion: PreparationQuestion = {
  id: "comparison", prompt: "怎样呈现两组手帕的实验结果？", options: [
    { id: "table", label: "并排对照", description: "在课件中并排显示两种通风条件，学生独立解释数据差异。" },
    { id: "prediction", label: "先预测再看结果", description: "学生先写下预测，再根据教师呈现的记录修正结论。" },
  ],
};

describe("collaborative preparation model", () => {
  it("saves raw output before attempting schema validation", async () => {
    const persisted = vi.fn().mockResolvedValue(undefined);
    mocks.call.mockResolvedValue('{"message":"缺少结构"}');
    await expect(generatePreparationTurn({ snapshot, sourceContext: "", onResponse: persisted })).rejects.toThrow();
    expect(persisted).toHaveBeenCalledWith('{"message":"缺少结构"}', expect.stringMatching(/^[a-f0-9]{64}$/));
  });
  it("replays a complete nested preparation envelope missing the final root brace", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    const rawResponse = JSON.stringify({ message: "方案可以确认", question: null,
      plan: { ...plan, fieldOrigins: {}, readyToConfirm: true, suggestions: [] } }).slice(0, -1);
    mocks.call.mockResolvedValueOnce(rawResponse);
    const persist = vi.fn().mockResolvedValue(undefined);
    const input = { snapshot, sourceContext: "" };
    const initial = await generatePreparationTurn({ ...input, onResponse: persist });
    expect(initial.readyToConfirm).toBe(true);
    expect(persist).toHaveBeenCalledWith(rawResponse, expect.stringMatching(/^[a-f0-9]{64}$/));
    const fingerprint = persist.mock.calls[0]![1] as string;
    await expect(generatePreparationTurn({ ...input, saved: { draft: { rawResponse, fingerprint } } })).resolves.toEqual(initial);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("confirms the teacher's four-stage plan when the model omits the mode and replays the original response", async () => {
    mocks.call.mockReset();
    const previous = preparationPlanFixture();
    const showcaseMinutes = previous.stagePlan.stages.find(({ key }) => key === "showcase")?.durationMin ?? 0;
    const stages = previous.stagePlan.stages
      .filter(({ key }) => key !== "showcase")
      .map((stage) => stage.key === "make" ? {
        ...stage, durationMin: (stage.durationMin ?? 0) + showcaseMinutes,
      } : stage);
    const plan = { ...previous, stagePlan: { ...previous.stagePlan, stages, stageMode: undefined } };
    const rawResponse = JSON.stringify({ message: "展示时间改用于实践。", question: null, plan, readyToConfirm: true });
    const history = { ...snapshot, plan: previous, turns: [...snapshot.turns, {
      id: "choice:user", role: "user" as const, content: "关于“成果展示是否保留？”，我选择：取消展示，增加实践。", createdAt: "2026-10-23",
    }] };
    const savedResponse = vi.fn().mockResolvedValue(undefined);
    mocks.call.mockResolvedValueOnce(rawResponse);
    const input = { snapshot: history, sourceContext: "" };
    const result = await generatePreparationTurn({ ...input, onResponse: savedResponse });
    expect(result).toMatchObject({ plan: { ...plan, stagePlan: { ...plan.stagePlan, stageMode: "explicit" } }, question: null, readyToConfirm: true });
    const [savedText, fingerprint] = savedResponse.mock.calls[0]!;
    expect(savedText).toBe(rawResponse);
    await expect(generatePreparationTurn({ ...input, saved: { draft: { rawResponse: savedText, fingerprint } } })).resolves.toEqual(result);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("accepts explicit lists of prohibited activities while rejecting an activity that resumes later", async () => {
    const plan = preparationPlanFixture();
    plan.teacherRequirements = ["不安排真人小组共作、轮换实验站、学生离座或现场领取器材做实物实验。"];
    plan.stagePlan.stages[0]!.requirements = "启动阶段不打开项目文档、不进入代码工作台、不保存答案。";
    const reply = () => JSON.stringify({ message: "可确认", question: null, plan, fieldOrigins: {}, readyToConfirm: true });
    mocks.call.mockReset().mockResolvedValue(reply());
    const input = { snapshot, sourceContext: "" };
    expect((await generatePreparationTurn(input)).readyToConfirm).toBe(true);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    plan.teacherRequirements = ["不安排小组共作、轮换实验站，但随后仍然领取器材做实物实验。"];
    mocks.call.mockResolvedValueOnce(reply()).mockResolvedValueOnce("{}");
    expect((await generatePreparationTurn(input)).readyToConfirm).toBe(false);
  });
  it("passes teacher history and actual source material without fabricating sources", async () => {
    mocks.call.mockResolvedValue(JSON.stringify({ message: "讨论学生易混淆之处。", plan: { grade: "四年级", totalMinutes: 45 }, question: { id: "depth", prompt: "这节课最想讲清什么？", options: [{ id: "a", label: "区分蒸发与沸腾", description: "比较发生条件" }, { id: "b", label: "蒸发快慢的因素", description: "设计控制变量实验" }] }, fieldOrigins: { grade: "teacher-stated", totalMinutes: "teacher-stated" } }));
    const result = await generatePreparationTurn({ snapshot, sourceContext: "采用教材原文：常温下也可发生蒸发。" });
    expect(result.plan).toMatchObject({ grade: "四年级", totalMinutes: 45 });
    expect(mocks.call.mock.calls.at(-1)![1]).toMatchObject({ thinkingScenario: "course-planning" });
    const messages = mocks.call.mock.calls.at(-1)![0];
    expect(messages[1].content).toContain("四年级，45分钟");
    expect(messages[1].content).toContain("采用教材原文");
    expect(messages[0].content).toContain("已经明确的信息不重复问");
    expect(messages[0].content).toContain("学生一人一组，全程使用电脑");
    expect(messages[0].content).toContain("首轮简洁说明课堂形式");
    expect(messages[0].content).toContain("屏幕上呈现的实验过程、条件、现象或数据");
    expect(messages[0].content).toContain("文档工作台用于写作、填表与记录");
    expect(messages[0].content).toContain("Python/C 代码工作台用于适合编程的任务");
    expect(messages[0].content).toContain("开课时教师选择一种成果形式，活动与交付须在这一形式内闭环");
    expect(messages[0].content).toContain("教师在阶段时间内挑选部分学生汇报并投屏");
    expect(messages[0].content).toContain("启动阶段没有项目文档、代码工作台或独立答题入口");
  });
  it("carries teacher stage selection and nominal lecture section time through the model entry point", async () => {
    mocks.call.mockClear();
    const plan = preparationScheduleFixture();
    const teacherRequest = "只安排项目启动和知识讲授两个阶段。启动10分钟，常温蒸发讲一个小时，影响蒸发快慢的因素讲半个小时。";
    mocks.call.mockResolvedValueOnce(JSON.stringify({ message: "已按你的两阶段和讲授时间安排。", plan, question: null,
      fieldOrigins: { stagePlan: "teacher-stated" }, readyToConfirm: true }));
    const result = await generatePreparationTurn({ sourceContext: "", snapshot: { ...snapshot, turns: [{ ...snapshot.turns[0], content: teacherRequest }] } });
    const [messages] = mocks.call.mock.calls[0];
    expect(messages[1].content).toContain(teacherRequest);
    expect(messages[0].content).toContain("教师明确只要部分阶段时设置 stageMode 为 explicit");
    expect(messages[0].content).toContain("在 stagePlan.lectureSections 按要求的顺序列全讲授分段");
    expect(result).toMatchObject({ plan, readyToConfirm: true, fieldOrigins: { stagePlan: "teacher-stated" } });
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("can recover a saved response from the prior prompt with the original teacher input and model", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    const rawResponse = JSON.stringify({ message: "方案已经明确。", question: null, plan, readyToConfirm: true });
    const saved = { draft: { fingerprint: "900bd33701a9db4d61cff68b7512ccd0d04570a7e3554a341afdd374e7bfceaa", rawResponse } };
    await expect(generatePreparationTurn({ snapshot, sourceContext: "", saved })).resolves.toMatchObject({ plan, readyToConfirm: true });
    await expect(generatePreparationTurn({ snapshot, sourceContext: "教材已更换。", saved })).rejects.toThrow("已经变化");
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("replays a flexible-schedule receipt and its repair against their original partial result", async () => {
    mocks.call.mockClear();
    const previous = { ...snapshot, plan: preparationPlanFixture(), fieldOrigins: { stagePlan: "teacher-stated" } } as const;
    const rawResponse = JSON.stringify({ message: "继续思考活动安排。", question: classroomOrganizationQuestion,
      plan: { teachingApproach: "对照解释", teachingHighlights: ["旧提示词采用的结构没有这项字段。"] }, readyToConfirm: false });
    const result = await generatePreparationTurn({ snapshot: previous, sourceContext: "", saved: {
      draft: { fingerprint: "62083a4304befc1ae3aac91f61d92c93c893c540310d78231ada4628a120f798", rawResponse },
      repair: { fingerprint: "a19067294a4036b1a734eada39e18a410351eaa8f36fb90df50d3a9b49d001cf", rawResponse: JSON.stringify({ question: screenQuestion }) },
    } });
    expect(result).toMatchObject({ plan: { teachingApproach: "对照解释" }, question: screenQuestion, readyToConfirm: false });
    expect(result.plan).toEqual({ teachingApproach: "对照解释" });
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("continues a fresh discussion with the unchanged phase plan and provenance and replays the saved update", async () => {
    mocks.call.mockClear();
    const plan = preparationScheduleFixture();
    plan.teachingHighlights = ["常温蒸发：用观察证据解释液体表面发生的蒸发。"];
    plan.teachingDifficulties = ["影响蒸发快慢的因素：区分改变的条件与证据支持的原因。"];
    const previous = { ...snapshot, plan, fieldOrigins: { stagePlan: "teacher-stated", grade: "teacher-stated", learningObjectives: "ai-proposed", teachingHighlights: "teacher-stated", teachingDifficulties: "teacher-stated" } } as const;
    const teachingApproach = "先给湿手帕的对照材料，再讲清证据。";
    const rawResponse = JSON.stringify({ message: "已调整案例的呈现方式。", question: null, plan: { teachingApproach }, readyToConfirm: true,
      fieldOrigins: { stagePlan: "ai-proposed", learningObjectives: "teacher-stated" } });
    mocks.call.mockResolvedValueOnce(rawResponse);
    const persisted = vi.fn().mockResolvedValue(undefined);
    const updated = await generatePreparationTurn({ snapshot: previous, sourceContext: "", onResponse: persisted });
    expect(updated).toMatchObject({ plan: { ...plan, teachingApproach }, readyToConfirm: true,
      fieldOrigins: { ...previous.fieldOrigins, teachingApproach: "ai-proposed" } });
    expect(updated.plan.stagePlan).toEqual(plan.stagePlan);
    const saved = { draft: { rawResponse, fingerprint: persisted.mock.calls[0][1] } };
    await expect(generatePreparationTurn({ snapshot: previous, sourceContext: "", saved })).resolves.toEqual(updated);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("keeps a timing conflict in the draft and supplies a concrete question without another model call", async () => {
    mocks.call.mockClear();
    const plan = preparationScheduleFixture();
    const previous = { ...snapshot, plan, fieldOrigins: { stagePlan: "teacher-stated" } } as const;
    const [first, second] = plan.stagePlan.lectureSections!;
    mocks.call.mockResolvedValueOnce(JSON.stringify({ message: "可以确认。", question: null, plan: {
      stagePlan: { lectureSections: [{ title: first.title, durationMin: 65 }, { title: second.title }] },
    }, readyToConfirm: true, fieldOrigins: { stagePlan: "teacher-stated" } }));
    const result = await generatePreparationTurn({ snapshot: previous, sourceContext: "" });
    expect(result).toMatchObject({ readyToConfirm: false, message: expect.stringContaining("知识讲授的 90 分钟"),
      question: { id: "confirm-preparation-timing", options: [{ id: "keep-total" }, { id: "keep-parts" }] } });
    expect(result.plan.stagePlan).toEqual({ ...plan.stagePlan, lectureSections: [{ ...first, durationMin: 65 }, second] });
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("replaces unsupported organization choices and repairs only the conflicting activity text", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    plan.stagePlan.stages[2].requirements = "四人一组，用相同尺寸的湿手帕对比通风和静置。";
    const first = JSON.stringify({ message: "请在两个组织形式中选择。", question: classroomOrganizationQuestion,
      plan, fieldOrigins: { grade: "teacher-stated", stagePlan: "teacher-stated" }, readyToConfirm: false });
    const supported = "在电脑上观察同尺寸湿手帕在通风和静置时的记录，在个人文档中比较结果。";
    const correction = JSON.stringify({
      question: screenQuestion,
      message: "保留湿手帕实验，每个人根据两组记录完成比较。",
      activities: { "stagePlan.stages.make.requirements": supported, "stagePlan.stages.launch.requirements": "删掉既有启动任务", totalMinutes: "60" },
    });
    mocks.call.mockResolvedValueOnce(first).mockResolvedValueOnce(correction);
    const persisted = vi.fn().mockResolvedValue(undefined);
    const repaired = vi.fn().mockResolvedValue(undefined);
    const result = await generatePreparationTurn({ snapshot, sourceContext: "", onResponse: persisted, onRepairResponse: repaired });
    expect(persisted).toHaveBeenCalledExactlyOnceWith(first, expect.any(String));
    expect(mocks.call).toHaveBeenCalledTimes(2);
    expect(mocks.call.mock.calls[1][1]).toEqual(mocks.call.mock.calls[0][1]);
    expect(result.question).toEqual(screenQuestion);
    expect(result.fieldOrigins).toMatchObject({ stagePlan: "ai-proposed", grade: "teacher-stated" });
    expect(result.plan).toEqual({ ...plan, stagePlan: { ...plan.stagePlan, stages: plan.stagePlan.stages.map((stage) =>
      stage.key === "make" ? { ...stage, requirements: supported } : stage) } });
    const saved = { draft: { fingerprint: persisted.mock.calls[0][1], rawResponse: first },
      repair: { fingerprint: repaired.mock.calls[0][1], rawResponse: correction } };
    mocks.call.mockClear();
    expect(await generatePreparationTurn({ snapshot, sourceContext: "", saved })).toEqual(result);
    const local = await generatePreparationTurn({ snapshot, sourceContext: "", saved: { draft: saved.draft } });
    expect(local.plan).toEqual(plan);
    expect(local.readyToConfirm).toBe(false);
    mocks.settings.mockResolvedValueOnce({ endpoint: "fixture", model: "different-model", apiKey: "" });
    await expect(generatePreparationTurn({ snapshot, sourceContext: "", saved })).rejects.toThrow("已经变化");
    await expect(generatePreparationTurn({ snapshot, sourceContext: "新的教材原文", saved })).rejects.toThrow("已经变化");
    await expect(generatePreparationTurn({ snapshot, sourceContext: "", saved: { ...saved, repair: { ...saved.repair, fingerprint: "other" } } })).rejects.toThrow("已经变化");
    await expect(generatePreparationTurn({ snapshot, sourceContext: "", saved: { draft: { ...saved.draft, rawResponse: "incomplete" } } })).rejects.toThrow("无法解析");
    expect(mocks.call).not.toHaveBeenCalled();
  });
  it("offers screen-based experiment choices and preserves the draft when the correction still requires physical work", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    plan.stagePlan.stages[2].requirements = "全班同步短实验，对比湿手帕在通风和静置环境中的变化。";
    mocks.call.mockResolvedValueOnce(JSON.stringify({ message: "建议确认。", plan, question: null, readyToConfirm: true }))
      .mockResolvedValueOnce(JSON.stringify({ question: classroomOrganizationQuestion,
        activities: { "stagePlan.stages.make.requirements": "每人领取实验器材，需要实物实验。" } }));
    const result = await generatePreparationTurn({ snapshot, sourceContext: "" });
    expect(result.plan).toEqual(plan);
    expect(result.readyToConfirm).toBe(false);
    expect(result.question).toMatchObject({ prompt: "这节课的实验适合怎样在电脑上呈现？", options: [
      { label: "并排比较实验材料" }, { label: "先预测，再呈现实验结果" },
    ] });
    expect(result.message).toContain("还有活动需要按平台的阶段调整");
    expect(mocks.call).toHaveBeenCalledTimes(2);
  });
  it("keeps available choices and source teaching content without scheduling a correction", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    plan.knowledgePoints[0].teachingApproach = "分析案例中的小组三轮换站，并在电脑上比较两组实验的观察记录。";
    plan.stagePlan.stages[2].requirements = "学生在电脑上观察实物实验录像，分析两个条件的差异。";
    plan.stagePlan.stages[2].teacherActions = "提供两组实验的照片和记录，不组织实物实验或轮换站。";
    const message = "原方案中的“全班同步短实验”和“小组三轮换站”不适合直接放入本平台。样例中的换站和离座实物实验不纳入本方案，改为让学生独立比较两组记录。";
    mocks.call.mockResolvedValueOnce(JSON.stringify({ message, plan, question: {
      ...screenQuestion, options: [...screenQuestion.options, classroomOrganizationQuestion.options[0]],
    } }));
    const result = await generatePreparationTurn({ snapshot, sourceContext: "" });
    expect(result.question).toEqual(screenQuestion);
    expect(result.plan).toEqual(plan);
    expect(result.message).toBe(message);
    expect(mocks.call).toHaveBeenCalledTimes(1);
  });
  it("keeps workbench tasks within project practice and preserves time and valid activities", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    const [launch, , make, showcase] = plan.stagePlan.stages;
    launch.requirements = "学生在文档工作台写下湿手帕干得快慢的预测。";
    launch.teacherActions = "提醒学生在项目实践时使用文档工作台写下预测。";
    make.requirements = "学生在文档工作台记录预测，并用教师展示的实录核对。";
    showcase.requirements = "其他学生在电脑个人空间写下对汇报者证据的判断。";
    mocks.call.mockResolvedValueOnce(JSON.stringify({ message: "五阶段已安排。", question: null, plan, readyToConfirm: true }))
      .mockResolvedValueOnce(JSON.stringify({ activities: {
        "stagePlan.stages.launch.requirements": "学生阅读任务说明，独立想一想哪条手帕干得快。",
        "stagePlan.stages.showcase.requirements": "其他学生观看展示，思考汇报者使用的证据，在评价阶段写下反思。",
        "stagePlan.stages.make.requirements": "覆盖已可执行的实践活动。",
      } }));
    const result = await generatePreparationTurn({ snapshot, sourceContext: "" });
    const repair = JSON.parse(mocks.call.mock.calls[1][0].at(-1).content);
    expect(Object.keys(repair.activitiesToAdapt)).toEqual(["stagePlan.stages.launch.requirements", "stagePlan.stages.showcase.requirements"]);
    expect(result.plan.stagePlan?.stages[0]).toEqual({ ...launch, requirements: "学生阅读任务说明，独立想一想哪条手帕干得快。" });
    expect(result.plan.stagePlan?.stages[2]).toEqual(make);
    expect(result.plan.stagePlan?.stages[3]).toEqual({ ...showcase, requirements: "其他学生观看展示，思考汇报者使用的证据，在评价阶段写下反思。" });
    expect(result.readyToConfirm).toBe(true);
    expect(result.question).toBeNull();
  });
  it("shares repeated textbook evidence in the source message and retains each complete step", async () => {
    mocks.call.mockResolvedValue(JSON.stringify({ message: "方案可供确认。", plan: preparationPlanFixture(),
      question: null, fieldOrigins: {}, readyToConfirm: true, suggestions: [] }));
    const sequence = ["建立相同的实验初始条件", "只改变一个变量并记录数据", "依据全部记录确定变量的影响"];
    const evidence = { id: "original-1", revisionId: "book-v1", sectionId: "method",
      original: "同一实验的完整原文需要反复核对实验条件和观察记录。".repeat(15), sequence };
    const orderedDirectory = { primarySectionOrder: ["提出问题", "建立条件", "实验验证"] };
    const original = [orderedDirectory, ...Array.from({ length: 6 }, (_, index) => ({ point: index, evidence }))].map(record => JSON.stringify(record)).join("\n");
    await generatePreparationTurn({ snapshot, sourceContext: original });
    const messages = mocks.call.mock.calls.at(-1)![0];
    const sent = JSON.parse(messages[1].content).sourceMaterials as string;
    expect(sent.length).toBeLessThan(original.length);
    const [, catalog, body] = sent.split("\n\n");
    const { inputRecords } = JSON.parse(catalog) as { inputRecords: Record<string, typeof evidence> };
    const [directory, ...mappings] = body.split("\n").map(line => JSON.parse(line));
    expect(directory).toEqual(orderedDirectory);
    expect(mappings.map(({ evidence: reference }) => inputRecords[reference.$courseInputRecord])).toEqual(Array(6).fill(evidence));
  });
  it("accepts misplaced response metadata from the first saved response without another model call", async () => {
    mocks.call.mockClear();
    const plan = preparationPlanFixture();
    const raw = JSON.stringify({ message: "方案完整，建议确认。", question: null, plan: { ...plan, readyToConfirm: true, fieldOrigins: { totalMinutes: "teacher-stated" }, suggestions: ["请核对方案。"] } });
    mocks.call.mockResolvedValue(raw);
    const persisted = vi.fn().mockResolvedValue(undefined);
    const result = await generatePreparationTurn({ snapshot, sourceContext: "", onResponse: persisted });
    expect(persisted).toHaveBeenCalledExactlyOnceWith(raw, expect.any(String));
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ plan, readyToConfirm: true, question: null, fieldOrigins: { totalMinutes: "teacher-stated" }, suggestions: ["请核对方案。"] });
  });
});
