import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
import { processVersionChange, selectProcessEvidence } from "./process-evidence";
import type { PblProcessEvidence } from "./process-contract";
import { formalDecisionEvidence, ownedDecision, processInteractionEvidence, quizProcessEvidence, structuredProcessEvidence, visibleWorkContent } from "./process-evidence-sources";
import type { AiInteractionEvent } from "@/lib/session/types";

const row = (index: number): PblProcessEvidence => ({ id: `save:${index}`, kind: "saved-version", stageKey: "make",
  occurredAt: new Date(index * 1000).toISOString(), title: "已保存版本", actor: "student", content: `${index}`, relatedEvidenceIds: [], limitations: [] });
describe("process evidence", () => {
  it("samples through the timeline and discloses omitted records", () => {
    const selected = selectProcessEvidence(Array.from({ length: 100 }, (_, i) => row(i)), 6);
    expect(selected).toHaveLength(6);
    expect(selected[0].id).toBe("save:0"); expect(selected.at(-1)?.id).toBe("save:99");
    expect(selected[0].limitations[0]).toContain("抽取 6 条");
  });
  it("exposes the actual modification, and does not call unchanged saves an iteration", () => {
    expect(processVersionChange("原有内容", "原有内容")).toContain("未变化");
    expect(processVersionChange("证据：猜测", "证据：三次实测")).toContain("三次实测");
    expect(processVersionChange("证据：猜测", "证据：三次实测")).toContain("猜测");
  });
});

describe("server evidence for process judgments", () => {
  const courseId = "class", studentId = "learner";
  const at = "2026-11-08T00:00:00.000Z", later = "2026-11-08T00:02:00.000Z";
  const base: AiInteractionEvent = { id: "event", courseId, studentId, createdAt: at, actorRole: "student",
    source: "submission", eventType: "request", stageKey: "ai-learning", content: "个人答案" };
  it("drops background grading, initial tutor actions and formal submission receipts ahead of analysis", () => {
    expect(processInteractionEvidence({ ...base, payload: { visibility: "teacher-only" } })).toBeUndefined();
    expect(processInteractionEvidence({ ...base, source: "knowledge-tutor" as AiInteractionEvent["source"], payload: { initial: true } })).toBeUndefined();
    expect(processInteractionEvidence({ ...base, stageKey: "make", eventType: "submit" })).toBeUndefined();
    const decision = { ...base, stageKey: "make", source: "sidebar" as const, eventType: "decision" as const };
    expect(processInteractionEvidence(decision)).toBeUndefined();
    expect(processInteractionEvidence({ ...decision, payload: { decision: "rejected", contributionId: "owned", reason: "rejected" } }, "把单次测量改为三次"))
      .toMatchObject({ use: "decision" });
  });
  it("does not count rich-text formatting changes; preserves C operators, includes and Python indentation", () => {
    const first = '<p data-openpbl-block="a1"><strong>温度</strong>相同 &lt; 5</p>';
    const changed = '<p data-openpbl-block="b2"><span style="color:red">温度</span>相同 &lt; 5</p>';
    expect(visibleWorkContent(first, "document")).toBe(visibleWorkContent(changed, "document"));
    expect(visibleWorkContent(first, "document")).toContain("< 5");
    const files = [{ id: "a", path: "main.c", content: "#include <stdio.h>\n  if (i < 5 && k > 0) return 0;" }];
    const code = (activeFileId: string) => JSON.stringify({ version: 1, language: "c", activeFileId, files });
    expect(visibleWorkContent(code("a"), "code")).toBe(visibleWorkContent(code("unknown"), "code"));
    expect(visibleWorkContent(code("a"), "code")).toContain(files[0].content);
  });
  it("uses the current classroom, first answer and grade known at the checkpoint; excludes references from the safe excerpt", () => {
    const q = { questionId: "q", prompt: "如何控制变量？", referenceAnswer: "保密参考", answer: "固定时间", correct: null,
      points: 2, earned: 2, gradingStatus: "graded" };
    const first = { id: "a", submittedAt: at, quizOutlineId: "outline", gradingSource: "server", questions: [q, { ...q, answer: "重复旧题" }] };
    const retry = { ...first, id: "retry", submittedAt: later };
    const rows = quizProcessEvidence([], { classroomId: "course", knowledgeLectureAttempts: [retry, null, first] }, "course", later, new Date(later));
    expect(rows.map(row => row.id)).toEqual(["quiz:a:q"]);
    expect(rows[0].content).not.toContain("重复旧题"); expect(rows[0].studentExcerpt).toBe("题目：如何控制变量？\n我的作答：固定时间"); expect(JSON.stringify(rows)).not.toContain("保密参考");
    expect(quizProcessEvidence([], { classroomId: "other", knowledgeLectureAttempts: [first] }, "course", later)).toEqual([]);
    const events = [{ id: "event", createdAt: new Date(at), payload: { classroomId: "course", attempt: { ...first, questions: [{ ...q, gradingStatus: "pending" }] } } }];
    const frozen = quizProcessEvidence(events, { classroomId: "course", knowledgeLectureAttempts: [first] }, "course", at, new Date(later));
    expect(frozen[0].content).toContain('"serverGrading":null');
  });
  it("binds each public quiz excerpt to its own question and human-readable selections", () => {
    const questions = [
      { questionId: "single", prompt: "选择变量", questionType: "single", rawAnswer: "B", options: [{ value: "B", label: "温度" }] },
      { questionId: "multiple", prompt: "选择条件", questionType: "multiple", rawAnswer: ["x", "y"], options: [{ value: "x", label: "同一容器" }, { value: "y", label: "同一时长" }] },
      { questionId: "match", prompt: "配对说明", questionType: "matching", rawAnswer: ["L1:R2"], matchingOptions: { left: ["自变量"], right: ["观察", "主动改变"] } },
    ].map(q => ({ ...q, referenceAnswer: "私有答案键" }));
    const rows = quizProcessEvidence([], { classroomId: "current", knowledgeLectureAttempts: [{ id: "a", quizOutlineId: "s", submittedAt: at, questions }] }, "current", at);
    expect(rows.map(r => r.id)).toEqual(["quiz:a:single", "quiz:a:multiple", "quiz:a:match"]);
    expect(rows.map(r => r.studentExcerpt)).toEqual(["题目：选择变量\n我的作答：温度", "题目：选择条件\n我的作答：同一容器；同一时长", "题目：配对说明\n我的作答：自变量 → 主动改变"]);
    expect(JSON.stringify(rows)).not.toContain("私有答案键");
  });
  it("requires an owned decision and concrete suggestion; automatic decision reasons do not become learner reasoning", () => {
    const value = { courseId, studentId, id: "d", stageKey: "make", contributionId: "c", decision: "rejected", reason: "界面预填理由" };
    const event = { id: "evt", createdAt: new Date(at), payload: { action: { payload: { decision: value } } } };
    expect(ownedDecision(event, courseId, "other")).toBeUndefined();
    const row = formalDecisionEvidence(event, ownedDecision(event, courseId, studentId)!, "增加同一时长的对照实验");
    expect(row).toMatchObject({ use: "decision", content: "针对“增加同一时长的对照实验”，选择不采用。" });
    expect(JSON.stringify(row)).not.toContain("界面预填理由");
    expect(processInteractionEvidence({ ...base, stageKey: "make", source: "sidebar", eventType: "decision", payload: { decision: "rejected", contributionId: "c" } })?.use).toBe("context");
  });
  it("retains both sides of a change in the short publishable excerpt", () => {
    const prefix = "固定条件。".repeat(85);
    const out = processVersionChange(prefix + "使用单次测量", prefix + "重复三次取平均值", 76);
    expect(out).toContain("使用单次测量"); expect(out).toContain("重复三次取平均值"); expect(out.length).toBeLessThan(165);
  });
  it("keeps only owned submitted structured testimony and excludes drafts and teacher feedback", () => {
    const material = { id: "r", courseId, studentId, stageKey: "showcase", source: "student", status: "submitted", kind: "defense-response",
      teacherFeedback: "私有教学观察", payload: { question: "怎样控制误差", response: "更换容器重新测量" } };
    const make = (id: string, value: object) => ({ id, createdAt: new Date(at), payload: { action: { type: "UPSERT_LEARNING_EVIDENCE", payload: { evidence: value } } } });
    const rows = structuredProcessEvidence([make("own", material), make("foreign", { ...material, studentId: "other" }),
      make("draft", { ...material, id: "draft", status: "draft" })], courseId, studentId);
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ kind: "presentation", use: "work", studentExcerpt: "更换容器重新测量" });
    expect(JSON.stringify(rows)).not.toContain("私有教学观察");
  });
});
