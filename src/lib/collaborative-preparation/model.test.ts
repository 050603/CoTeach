import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/lib/llm/client", () => ({ callLLM: mocks.call, parseLLMJson: JSON.parse }));
import { generatePreparationTurn } from "./model";
import { preparationPlanFixture } from "./fixtures.test-support";
import type { PreparationSessionSnapshot } from "./types";

const snapshot: PreparationSessionSnapshot = { id: "session", revision: 1, status: "processing", turns: [{ id: "turn:user", role: "user", content: "四年级，45分钟，讨论蒸发", createdAt: "2026-10-23" }], currentQuestion: null, plan: {}, fieldOrigins: {}, readyToConfirm: false, missingFields: [], suggestions: [], referenceIds: [], textbookSelections: [], referenceMaterials: [], confirmed: null, error: null };
describe("collaborative preparation model", () => {
  it("saves raw output before attempting schema validation", async () => {
    const persisted = vi.fn().mockResolvedValue(undefined);
    mocks.call.mockResolvedValue('{"message":"缺少结构"}');
    await expect(generatePreparationTurn({ snapshot, sourceContext: "", onResponse: persisted })).rejects.toThrow();
    expect(persisted).toHaveBeenCalledWith('{"message":"缺少结构"}');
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
    expect(persisted).toHaveBeenCalledExactlyOnceWith(raw);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ plan, readyToConfirm: true, question: null, fieldOrigins: { totalMinutes: "teacher-stated" }, suggestions: ["请核对方案。"] });
  });
});
