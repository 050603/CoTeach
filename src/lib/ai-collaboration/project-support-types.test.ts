import { describe, expect, it } from "vitest";
import { cleanProjectReplyText, MAX_PROJECT_REPLY_LENGTH, normalizeProjectSupportOutput, projectSupportJsonInstruction } from "./project-support-types";

describe("normalizeProjectSupportOutput", () => {
  it("uses one natural message and optional action for both collaboration modes", () => {
    for (const style of ["default", "concise-document"] as const) {
      const instruction = projectSupportJsonInstruction(style);
      expect(instruction).toContain("完整且唯一");
      expect(instruction).toContain('"responseVersion":2');
      expect(instruction).toContain("不生成 replyBlocks 或 nextStep");
      expect(instruction).toContain("正文已包含做法、检查点、验证方法或步骤时 nextAction 留空");
      expect(instruction).toContain("换一种说法复述也算重复");
    }
  });

  it("keeps the v2 body independent of old reply blocks and preserves verified source locations", () => {
    const source = {
      id: "lecture:scene-1", type: "lecture" as const, title: "本课讲授", excerpt: "保持其他条件一致。",
      classroomId: "class-1", sceneId: "scene-1", revisionId: "revision-1", sourceBlockId: "block-1", fingerprint: "content-v1",
    };
    const result = normalizeProjectSupportOutput({
      responseVersion: 2,
      operationError: "模型不能伪装成系统校验结果",
      sourceIds: ["lecture:scene-1", "rubric:invented"],
      nextAction: "可以先做：列出两组实验的材料。",
      nextStep: "旧的重复步骤",
      replyBlocks: [{ type: "answer", content: "不应覆盖完整正文", sourceIds: ["rubric:invented"] }],
    }, [source], { retrievalStatus: "textbook-supported" });
    expect(result.details).toMatchObject({ responseVersion: 2, sources: [source], nextAction: "列出两组实验的材料。" });
    expect(result.details.replyBlocks).toBeUndefined();
    expect(result.details.nextStep).toBeUndefined();
    expect(result.details.operationError).toBeUndefined();
  });

  it("removes internal source IDs from prose while preserving literal code and body limits", () => {
    expect(cleanProjectReplyText("依据 [lecture:scene-1] 和 rubric:criterion-1，核对要求。"))
      .toBe("依据  和 ，核对要求。");
    expect(cleanProjectReplyText("代码 `textbook:literal`\n```text\nweb:literal\n```"))
      .toBe("代码 `textbook:literal`\n```text\nweb:literal\n```");
    expect(cleanProjectReplyText("先核对 lecture", { partial: true })).toBe("先核对");
    expect(cleanProjectReplyText("字".repeat(MAX_PROJECT_REPLY_LENGTH + 1))).toHaveLength(MAX_PROJECT_REPLY_LENGTH);
    expect(cleanProjectReplyText(`${"字".repeat(MAX_PROJECT_REPLY_LENGTH - 1)}💡`)).toBe("字".repeat(MAX_PROJECT_REPLY_LENGTH - 1));
  });

  it("keeps server-provided sources and bounds model metadata", () => {
    const normalized = normalizeProjectSupportOutput({
      knowledgePointIds: ["kp-1", "kp-1", "kp-2"],
      nextStep: "比较两组输入的输出差异。",
      sourceIds: ["textbook:item-1"],
      memoryUpdates: [
        { kind: "attempt-result", content: "第一次测试在边界输入下失败。", rationale: "后续需要继续排查" },
        { kind: "invalid", content: "不能保存" },
      ],
    }, [{
      id: "textbook:item-1",
      type: "textbook",
      title: "课程教材",
      locator: "第三章 / 边界测试",
      excerpt: "边界值应单独设计测试。",
    }], {
      retrievalStatus: "textbook-supported",
      retrievalNote: "教材已支持。",
    }, { "kp-1": "知识点一", "kp-2": "知识点二" });

    expect(normalized.details.sources).toHaveLength(1);
    expect(normalized.details.knowledgePointIds).toEqual(["kp-1", "kp-2"]);
    expect(normalized.memoryCandidates).toEqual([expect.objectContaining({ kind: "attempt-result" })]);
  });

  it("shows only cited server sources and normalizes reply blocks", () => {
    const sources = [
      { id: "textbook:one", type: "textbook" as const, title: "教材一", excerpt: "有效依据" },
      { id: "textbook:two", type: "textbook" as const, title: "教材二", excerpt: "未使用片段" },
    ];
    const result = normalizeProjectSupportOutput({
      sourceIds: ["textbook:one", "invented", "textbook:one"],
      nextStep: "重复的步骤",
      replyBlocks: [
        { type: "answer", content: "观察：先记录边界输入。", sourceIds: ["textbook:one", "invented"] },
        { type: "next-step", content: "下一步验证：对比结果。", sourceIds: [] },
      ],
    }, sources, { retrievalStatus: "textbook-supported" });
    expect(result.details.sources.map((source) => source.id)).toEqual(["textbook:one"]);
    expect(result.details.replyBlocks).toEqual([
      { type: "answer", content: "先记录边界输入。", sourceIds: ["textbook:one"] },
      { type: "next-step", content: "对比结果。", sourceIds: [] },
    ]);
    expect(result.details.nextStep).toBeUndefined();
  });

  it("does not display retrieved sources unless the model cites them", () => {
    const result = normalizeProjectSupportOutput({}, [{
      id: "textbook:one", type: "textbook", title: "教材一", excerpt: "片段",
    }], { retrievalStatus: "textbook-supported" });
    expect(result.details.sources).toEqual([]);
  });
});
