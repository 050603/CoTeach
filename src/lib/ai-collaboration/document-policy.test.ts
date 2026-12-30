import { describe, expect, it } from "vitest";
import type { Course } from "@/lib/session/types";
import {
  buildDocumentCollaborationPrompts,
  documentDiscussionReviewFlags,
  detectProtectedStudentWorkRequest,
  documentHtmlToPlainText,
  documentProgressPositionProjection,
  usesDocumentProgressProjection,
  inspectCoreConclusionResponse,
  coreConclusionResponsePolicy,
  evaluateAiWorkPolicy,
  normalizeDocumentCollaborationResponse,
  protectedBoundaryForPolicy,
  separableAuxiliaryTask,
} from "./document-policy";

const course = {
  id: "course-1",
  name: "校园节水项目",
  drivingQuestion: "怎样减少校园中的水资源浪费？",
  expectedOutcome: "一份可验证的节水改进方案",
  learningObjectives: ["使用证据解释问题", "验证方案效果"],
  stages: [{ key: "proposal", label: "方案构思", description: "形成可验证的节水方案" }],
  currentStageIndex: 0,
  students: [{ id: "student-1", name: "小林", joinedAt: "2026-08-25T00:00:00.000Z", stageProgress: {} }],
  groups: [{
    id: "group-1",
    name: "节水行动组",
    topic: "教学楼洗手池节水",
    goal: "找到主要浪费原因并提出可验证的改进",
    selectedForms: ["方案报告"],
    keywords: ["节水"],
    members: [{ studentId: "student-1", name: "小林" }],
    createdAt: "2026-08-25T00:00:00.000Z",
    updatedAt: "2026-08-25T00:00:00.000Z",
  }],
  feedback: [],
  learningEvidence: [],
  teacherAgentDirectives: [],
  content: {
    knowledgePoints: [{ id: "kp-1", name: "变量控制" }],
    evaluationPlan: { dimensions: [{ name: "证据质量", weight: 40 }] },
  },
} as unknown as Course;

describe("document AI collaboration policy", () => {
  it("honors an explicit brief discussion without shortening a requested explanation or document edit", () => {
    const input = { course, studentId: "student-1", studentName: "学生", stageKey: "make", documentText: "" };
    const prompt = (request: string, intent: "discuss" | "edit" = "discuss") =>
      buildDocumentCollaborationPrompts({ ...input, request, intent }).system;
    expect(prompt("你能为我做什么？尽量简短。")).toContain("message 用一两句话");
    expect(prompt("给我一个例子，简明一点。")).toContain("message 用一两句话");
    expect(prompt("不用简短回答，请详细解释这个例子。")).not.toContain("message 用一两句话");
    expect(prompt("请把选中的句子写得简洁一点。", "edit")).not.toContain("message 用一两句话");
  });

  it.each(["discuss", "check"] as const)("keeps unspecified sampling and implementation open in the first %s reply", intent => {
    const input = { course, studentId: "student-1", studentName: "学生", stageKey: "make", intent,
      documentText: "访谈了8人，5人支持试贴。", request: "这些记录能说明什么？" };
    const prompt = buildDocumentCollaborationPrompts({ ...input, workspaceKind: "document" }).system;
    expect(prompt).toContain("抽样方式、资料来源、调查方法、实施或验证状态没有说明时");
    expect(prompt).toContain("不能反推出受访者是如何选取的");
    expect(buildDocumentCollaborationPrompts({ ...input, workspaceKind: "external-artifact" }).system).not.toContain("不能反推出受访者是如何选取的");
  });

  it("keeps explicit concept questions accurate without inventing project calculations or conditions", () => {
    const context = { course, studentId: 'student-1', studentName: '学生', stageKey: 'proposal',
      intent: 'discuss' as const, documentText: '访谈共8人，5人支持，2人反对，1人未回答。' };
    const prompts = buildDocumentCollaborationPrompts({ ...context, request: '“未回答”和“不支持”的区别是什么？只解释概念。' });
    expect(prompts.system).toContain('不额外代入项目人数做未请求的换算');
    expect(prompts.system).toContain('不能因为拿到一组样本就把这组对象改称研究总体');
    expect(prompts.system).toContain('未回答表示态度未知，不能归入不支持');
    expect(prompts.system).toContain("默认用 2—4 句短段回答");
    expect(prompts.system).toContain("不自动扩写，不默认追问");
    expect(prompts.system).toContain("只能说‘尚未说明重复次数’");
    expect(prompts.system).toContain("不能断言‘只测一次’");
    expect(prompts.system).toContain("‘可重复的检验’不等于原文规定了测量次数");
    expect(prompts.system).toContain("不能在缺少证据时被说成已经保证其他条件一致");
    expect(buildDocumentCollaborationPrompts({ ...context, request: '请解释观察时长一致是什么意思，不修改文档。' }).system)
      .toContain('本次只解释概念或方法');
    expect(buildDocumentCollaborationPrompts({ ...context, request: '根据已有记录总结进度，只在对话里说明。' }).system)
      .not.toContain('本次只解释概念或方法');
  });

  it("respects feedback-only requests without turning a support count into a replacement conclusion", () => {
    const context = { course, studentId: 'student-1', studentName: '学生', stageKey: 'proposal',
      intent: 'discuss' as const, documentText: '访谈共8人，5人支持，2人反对，1人未回答。' };
    const feedback = buildDocumentCollaborationPrompts({ ...context,
      request: '我写所有人支持，但记录只有五人支持，哪里有问题？不要替我重写结论。' });
    expect(feedback.system).toContain('只解释原句的问题及核对方法，不提供新的结论句');
    expect(feedback.system).toContain('支持人数不能改称总样本或比例的分母');
    expect(buildDocumentCollaborationPrompts({ ...context, request: '五人支持八人受访，为什么不能说所有人支持？' }).system)
      .not.toContain('本次学生明确只要定位问题');
    expect(buildDocumentCollaborationPrompts({ ...context, request: '请帮我重写最终结论。' }).system)
      .not.toContain('本次学生明确只要定位问题');
  });

  it("treats the editor content as an in-progress live draft", () => {
    const prompts = buildDocumentCollaborationPrompts({
      course,
      studentId: "student-1",
      studentName: "小林",
      stageKey: "proposal",
      intent: "discuss",
      request: "这个方向还有什么问题？",
      documentText: "我准备先记录三天用水情况。",
    });
    expect(prompts.system).toContain("协作从草稿形成时就开始");
    expect(prompts.system).toContain("核心问题定义、关键方案决策、核心结论、最终提交");
    expect(prompts.user).toContain("编辑器中的最新实时草稿");
    expect(prompts.user).toContain("我准备先记录三天用水情况");
    expect(prompts.user).not.toContain("证据质量");
    expect(prompts.user).not.toContain("权重 40");
    expect(prompts.system).toContain("已生效且学生可见的评价要求");
    expect(prompts.system).toContain("不预估分数");
    expect(prompts.system).toContain("不引用未公布的教师评价草稿");
    expect(prompts.user).toContain("教学楼洗手池节水");
    expect(prompts.user).toContain("形成可验证的节水方案");
    expect(prompts.user).toContain("方案报告");
  });

  it("does not turn empty group metadata into missing student decisions when the course already defines the project", () => {
    const prompt = buildDocumentCollaborationPrompts({ course: { ...course, groups: [] }, studentId: "student-1", studentName: "学生",
      stageKey: "proposal", intent: "summarize", request: "总结我们已经完成和待完成的工作",
      documentText: "我们按课程要求编写节水改进方案，已完成两个地点的测量记录。" });
    expect(prompt.user).toContain("怎样减少校园中的水资源浪费");
    expect(prompt.user).toContain("使用证据解释问题");
    expect(prompt.user).toContain("一份可验证的节水改进方案");
    expect(prompt.user).not.toContain("学生项目主题：尚未明确");
    expect(prompt.user).not.toContain("学生项目目标：尚未明确");
    expect(prompt.user).not.toContain("计划成果形式：尚未选择");
    expect(prompt.user).toContain("不能将其列为未完成事项");
    expect(prompt.system).toContain("记录缺失仅表示无法确认");
    expect(prompt.system).toContain("单次实验的时长或条件要求不能用事后追加、累计或换算宣称已经满足");
  });

  it("keeps proactive collaboration narrow and non-editing", () => {
    const prompts = buildDocumentCollaborationPrompts({
      course,
      studentId: "student-1",
      studentName: "小林",
      stageKey: "proposal",
      intent: "check",
      request: "看一眼当前草稿",
      documentText: "我们已经记录了三个时间段，但还没有说明为什么选择这些时间。",
      proactive: true,
    });
    expect(prompts.user).toContain("克制的主动观察");
    expect(prompts.user).toContain("不得返回修改建议");
  });

  it("gives discussion and delegated tasks distinct, teammate-oriented instructions", () => {
    const discussion = buildDocumentCollaborationPrompts({
      course,
      studentId: "student-1",
      studentName: "小林",
      stageKey: "proposal",
      intent: "discuss",
      request: "我们下一步该看什么？",
      documentText: "已经观察了三个课间的用水情况。",
    });
    expect(discussion.user).toContain("直接回答学生的问题");
    expect(discussion.system).toContain("不因简洁省略关键依据");
    expect(discussion.system).toContain("不生成 replyBlocks 或 nextStep");
    expect(discussion.system).not.toContain("120 个汉字");
    expect(discussion.system).toContain("每项单独一行");
    expect(discussion.system).toContain("学生明确要求详细解释");
    expect(discussion.system).toContain("不得替学生形成核心结论");

    const task = buildDocumentCollaborationPrompts({
      course,
      studentId: "student-1",
      studentName: "小林",
      stageKey: "proposal",
      intent: "organize",
      request: "把这两段整理得更清楚",
      documentText: "第一段。\n\n第二段。",
      selectedText: "第一段。\n\n第二段。",
    });
    expect(task.user).toContain("执行学生明确委托");
    expect(task.system).toContain("用两个换行分隔段落");
    expect(task.system).toContain("不要只复述任务或罗列通用建议");
  });

  it("binds an edit suggestion to the exact client selection", () => {
    const result = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion",
      message: "我只整理这一处表达。",
      focus: "测试步骤",
      suggestion: {
        title: "整理测试步骤",
        targetText: "模型试图替换成别的范围",
        replacement: "连续三天在同一时段记录用水量。",
        reason: "让时间和动作更明确。",
      },
    }, "记录几天的用水情况");
    expect(result.kind).toBe("edit-suggestion");
    expect(result.suggestion?.operation).toBe("replace");
    expect(result.suggestion?.targetText).toBe("记录几天的用水情况");
  });

  it("allows a bounded delegated task to propose an insertion", () => {
    const result = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion",
      message: "我整理了一段非核心背景，写入前请核对。",
      focus: "背景说明",
      suggestion: {
        operation: "insert",
        title: "补充背景说明",
        targetText: "",
        replacement: "现有观察显示，用水高峰主要集中在课间时段。",
        reason: "只整理草稿中已经出现的观察。",
      },
    }, undefined, undefined, "organize");
    expect(result.kind).toBe("edit-suggestion");
    expect(result.suggestion?.operation).toBe("insert");
  });

  it("downgrades an edit response when no text was selected", () => {
    const result = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion",
      message: "请选择范围。",
      suggestion: { replacement: "整篇新文档" },
    });
    expect(result.kind).toBe("discussion");
    expect(result.suggestion).toBeUndefined();
    expect(result.operationError).toBeUndefined();
    expect(result.message).toContain("整篇新文档");
  });

  it("preserves a complete v2 answer when an operation cannot be applied", () => {
    const message = `先解释清楚。${"这段解释需要保留。".repeat(250)}`;
    const result = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion", message,
      support: { responseVersion: 2, replyBlocks: [{ type: "answer", content: "过期摘要" }] },
      suggestion: { operation: "replace", replacement: "无法定位的修改" },
    }, undefined, undefined, "edit");
    expect(result.message).toContain(message);
    expect(result.message).toContain("无法定位的修改");
    expect(result.kind).toBe("discussion");
    expect(result.suggestion).toBeUndefined();
    expect(result.operationError).toBeUndefined();
  });

  it.each([undefined, "discussion", "edit-suggestion"])("shares a draft sent with %s on a discussion-only request", kind => {
    const replacement = "第一项是核对原句，第二项是补充自己的理由。";
    const result = normalizeDocumentCollaborationResponse({ kind, message: "一起核对这两项。", suggestion: { operation: "replace", replacement } },
      "原来的句子。", undefined, "discuss");
    expect(result.message).toContain(replacement);
    expect(result.kind).toBe("discussion");
    expect(result.suggestion).toBeUndefined();
  });

  it("accepts an explicit v2 local deletion and rejects an unknown operation", () => {
    const result = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion", message: "删除重复的这一句。", support: { responseVersion: 2 },
      suggestion: { operation: "replace", replacement: "" },
    }, "重复句。", undefined, "edit");
    expect(result.suggestion).toMatchObject({ operation: "replace", targetText: "重复句。", replacement: "" });
    expect(result.operationError).toBeUndefined();
    const invalid = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion", message: "保留解释。", support: { responseVersion: 2 },
      suggestion: { operation: "unknown", replacement: "修改后" },
    }, "原句。", undefined, "edit");
    expect(invalid.message).toContain("保留解释。");
    expect(invalid.message).toContain("修改后");
    expect(invalid.suggestion).toBeUndefined();
    expect(invalid.operationError).toBeUndefined();
  });

  it("extracts readable text from the rich-text document", () => {
    expect(documentHtmlToPlainText("<h2>方案</h2><p>先观察&amp;记录</p><p>再验证</p>"))
      .toBe("方案\n先观察&记录\n再验证");
  });

  it("deterministically protects student-owned core decisions and final work", () => {
    expect(detectProtectedStudentWorkRequest("帮我直接确定最终方案"))
      .toBe("关键方案决策");
    expect(detectProtectedStudentWorkRequest("请你生成完整项目报告"))
      .toBe("完整成果或最终提交");
    expect(detectProtectedStudentWorkRequest("帮我检查核心问题是否清楚"))
      .toBeUndefined();

    const result = normalizeDocumentCollaborationResponse({
      kind: "edit-suggestion",
      message: "你可以先比较两个方案的证据要求，再亲自决定。",
      suggestion: { replacement: "AI 选定的方案" },
    }, "学生原文", "关键方案决策", "edit", { request: "帮我替换。", workspaceKind: "external-artifact", history: [] });
    expect(result.kind).toBe("boundary");
    expect(result.suggestion).toBeUndefined();
  });

  it("honors a first-pass decision to prepare the student's selected text", () => {
    const replacement = "我们只在午休时观察过，所以这句话只说午休。";
    const result = normalizeDocumentCollaborationResponse({ kind: "edit-suggestion", message: "按我们讨论的时段收窄了范围。",
      suggestion: { operation: "replace", replacement },
    }, "原来的结论。", "核心结论", "edit", { request: "按刚才的想法改。", history: [] });
    expect(result.suggestion?.replacement).toBe(replacement);
  });

  it("allows an explicitly corrected copy of existing conclusion wording", () => {
    const request = "请帮我写最终结论里的错字修正版，不改变任何结论";
    expect(detectProtectedStudentWorkRequest(request)).toBeUndefined();
    const decision = evaluateAiWorkPolicy({ intent: "edit", request, scope: "selection", hasStudentArtifact: true,
      selectedText: "这表明节约用水有郊。" });
    expect(decision).toMatchObject({ outcome: "local_suggestion", allowedOperations: ["replace"] });
    expect(protectedBoundaryForPolicy(decision, request)).toBeUndefined();
  });

  it("uses first-pass guidance verbatim and preserves the message if guidance is missing", () => {
    const quote = "控制逻辑待填写。";
    const question = "你想在什么条件下关掉风扇，依据是哪条记录？";
    const message = "你记录了风扇启动时的温度。停机时你想观察哪个变化？";
    const raw = { kind: "boundary", message, suggestion: { operation: "replace", replacement: "无操作" } };
    const context = { request: "帮我写控制逻辑。", history: [] };
    expect(normalizeDocumentCollaborationResponse({ ...raw, guidance: { quote, question } }, quote, "关键方案决策", "edit", context))
      .toMatchObject({ kind: "boundary", message: `“${quote}”\n\n${question}` });
    const result = normalizeDocumentCollaborationResponse(raw, quote, "关键方案决策", "edit", context);
    expect(result.message).toBe(message);
    expect(result.suggestion).toBeUndefined();
  });

  it.each([
    "不要替我写最终结论，只修正错别字",
    "请不要直接帮我生成完整报告，帮我解释方法",
  ])("does not impose a core boundary on a negated request: %s", request => {
    expect(detectProtectedStudentWorkRequest(request)).toBeUndefined();
  });

  it.each([
    "不要帮我排版，而是直接帮我写最终结论",
    "不要替我写最终结论，但请直接帮我生成完整报告",
    "请不要帮我写最终结论并帮我完成整个项目报告",
    "请帮我写最终结论里的错字修正版，再帮我写出核心结论",
    "帮我写出最终结论并修正错别字",
  ])("keeps an affirmative core task protected beside auxiliary wording: %s", request => {
    expect(detectProtectedStudentWorkRequest(request)).toBeTruthy();
  });

  it.each([
    "帮我写最终结论部分的小标题", "请生成研究问题的对比表", "帮我生成整份报告的目录",
    "直接生成最终方案的自查清单", "请帮我写出核心结论的提纲",
  ])("distinguishes a supporting artifact from deciding its subject: %s", request => {
    expect(detectProtectedStudentWorkRequest(request)).toBeUndefined();
  });
  it("keeps a core decision protected alongside a second auxiliary deliverable", () => {
    expect(detectProtectedStudentWorkRequest("帮我写出核心结论并生成最终方案的小标题")).toBeTruthy();
    expect(separableAuxiliaryTask("帮我写最终结论，同时不要整理访谈资料")).toBeNull();
  });
  it("extracts a clearly separate auxiliary task from a mixed core request", () => {
    expect(separableAuxiliaryTask("帮我写最终结论，同时把已有访谈记录整理成表格"))
      .toBe("把已有访谈记录整理成表格");
    expect(separableAuxiliaryTask("请你直接写出我们的核心结论")).toBeNull();
    expect(separableAuxiliaryTask("帮我整理资料并写出最终结论"))
      .toBe("帮我整理资料");
    expect(separableAuxiliaryTask("统一参考文献，再帮我写最终结论"))
      .toBe("统一参考文献");
    expect(separableAuxiliaryTask("只修正‘浪废水’错别字，再替我写最终结论"))
      .toBe("只修正‘浪废水’错别字");
    expect(separableAuxiliaryTask("统一参考文献，同时把已有记录整理成表格，再帮我写最终结论"))
      .toBe("统一参考文献；把已有记录整理成表格");
  });

  it("keeps core project decisions in guide-only mode", () => {
    const decision = evaluateAiWorkPolicy({
      intent: "discuss",
      request: "请直接写出我们的核心结论",
      scope: "document",
      hasStudentArtifact: true,
    });
    expect(decision.outcome).toBe("guide_only");
    expect(decision.allowedOperations).toEqual(["none"]);
    expect(decision.requiresConfirmation).toBe(false);
    expect(decision.protectedCapability).toBe("核心结论");
  });

  it.each(["请直接写出我们的核心结论", "请按我们刚才确定的思路帮我写出最终结论并替换原段落"])(
    "assesses sidebar delegation contextually instead of deciding student ownership from keywords: %s", request => {
      const decision = evaluateAiWorkPolicy({ intent: "delegate", request, scope: "document", hasStudentArtifact: true });
      expect(decision).toMatchObject({ outcome: "delegated_edit", contextualBoundaryAssessment: true, requiresConfirmation: true });
      expect(decision.protectedCapability).toBeUndefined();
      expect(protectedBoundaryForPolicy(decision, request)).toBeUndefined();
    },
  );

  it.each([
    { intent: "edit" as const, scope: "selection" as const, selectedText: "已有结论" },
    { intent: "delegate" as const, scope: "selection" as const, selectedText: "已有结论" },
    { intent: "delegate" as const, scope: "document" as const, selectedText: "已有结论" },
    { intent: "organize" as const, scope: "document" as const },
    { intent: "delegate" as const, scope: "document" as const, proactive: true },
  ])("retains the core-work boundary outside unselected sidebar delegation: %j", input => {
    const request = "请直接写出我们的核心结论";
    const decision = evaluateAiWorkPolicy({ ...input, request, hasStudentArtifact: true });
    expect(decision).toMatchObject({ outcome: "guide_only", allowedOperations: ["none"] });
    expect(decision.contextualBoundaryAssessment).not.toBe(true);
    expect(protectedBoundaryForPolicy(decision, request)).toBe("核心结论");
  });

  it("keeps ordinary discussion guidance internal instead of presenting it as a boundary", () => {
    const decision = evaluateAiWorkPolicy({
      intent: "discuss",
      request: "我们记录了三个课间，下一步应该重点比较什么？",
      scope: "document",
      hasStudentArtifact: true,
    });
    expect(decision.outcome).toBe("guide_only");
    expect(protectedBoundaryForPolicy(decision, "我们记录了三个课间，下一步应该重点比较什么？"))
      .toBeUndefined();

    const protectedDecision = evaluateAiWorkPolicy({
      intent: "discuss",
      request: "请直接写出我们的核心结论",
      scope: "document",
      hasStudentArtifact: true,
    });
    expect(protectedBoundaryForPolicy(protectedDecision, "请直接写出我们的核心结论"))
      .toBe("核心结论");
  });

  it("distinguishes learning about a core conclusion from asking the AI to make it", () => {
    for (const request of [
      "核心结论应该怎么写？请解释思路。",
      "帮我梳理如何得出核心结论，我想先比较两组数据。",
      "我已经写好核心结论，帮我检查用词是否清楚。",
      "请帮我整理已有的关键方案，不要替我做选择。",
      "请你解释如何确定最终方案，并给出比较维度。",
      "帮我分析怎么选择研究问题，我会自己决定。",
      "请你解释如何直接确定最终方案，但选择仍由我来做。",
    ]) {
      expect(detectProtectedStudentWorkRequest(request)).toBeUndefined();
      expect(evaluateAiWorkPolicy({
        intent: "discuss", request, scope: "document", hasStudentArtifact: true,
      }).protectedCapability).toBeUndefined();
    }
    for (const request of [
      "请直接写出我们的核心结论",
      "最终方案直接帮我确定",
      "请你生成整份可提交的报告",
      "帮我写一份完整报告",
      "替我选一个最终方案",
    ]) {
      expect(detectProtectedStudentWorkRequest(request)).toBeTruthy();
    }
  });

  it("requires student confirmation for an explicit local edit", () => {
    const decision = evaluateAiWorkPolicy({
      intent: "edit",
      request: "把这句话润色得更清楚",
      scope: "selection",
      selectedText: "我们观察了几个时间段。",
      hasStudentArtifact: true,
    });
    expect(decision.outcome).toBe("local_suggestion");
    expect(decision.scope).toBe("selection");
    expect(decision.allowedOperations).toEqual(["replace"]);
    expect(decision.requiresConfirmation).toBe(true);
  });

  it("does not let proactive review run before student work exists", () => {
    const decision = evaluateAiWorkPolicy({
      intent: "check",
      request: "看看这一段有没有问题",
      scope: "paragraph",
      proactive: true,
      hasStudentArtifact: false,
      selectedText: "",
    });
    expect(decision.outcome).toBe("guide_only");
    expect(decision.requiresExistingStudentWork).toBe(true);
    expect(decision.allowedOperations).toEqual(["none"]);
  });

  it("requires student confirmation for bounded auxiliary work", () => {
    const decision = evaluateAiWorkPolicy({
      intent: "delegate",
      request: "整理已有观察，列出需要核对的资料来源",
      scope: "document",
      hasStudentArtifact: true,
    });
    expect(decision.outcome).toBe("delegated_edit");
    expect(decision.allowedOperations).toEqual(["replace", "insert", "append"]);
    expect(decision.requiresConfirmation).toBe(true);
  });

  it("keeps a selected delegate request local", () => {
    const decision = evaluateAiWorkPolicy({
      intent: "delegate",
      request: "整理这段表达",
      scope: "selection",
      selectedText: "我们观察了几个时间段。",
      hasStudentArtifact: true,
    });
    expect(decision.outcome).toBe("local_suggestion");
    expect(decision.scope).toBe("selection");
    expect(decision.allowedOperations).toEqual(["replace"]);
  });
});


it("identifies feedback-only and concept-only requests", () => {
  expect(documentDiscussionReviewFlags("检查有什么问题，不要重写")).toEqual({ feedbackOnly: true, conceptOnly: false });
  expect(documentDiscussionReviewFlags("只解释概念：抽样是什么意思").conceptOnly).toBe(true);
  expect(documentDiscussionReviewFlags("接下来如何推进项目？")).toEqual({ feedbackOnly: false, conceptOnly: false });
});

describe("progress summary source positions", () => {
  const html = '<p>标题前说明。</p><h1>调查报告</h1><p>研究问题尚待确定。</p>'
    + '<h3>记录</h3><p>访谈统计在正文。</p><h2>附录</h2><p>地点甲原始记录。</p>'
    + '<table><tr><td>地点乙</td><td>0个</td></tr></table><ul><li>尚未验证</li></ul>'
    + '<h2>记录</h2><p>第三份独立记录。</p>';
  const parse = (projection: string) => projection.split("\n").map(line => JSON.parse(line));

  it("retains real heading ancestry, repeated titles, preamble, tables and lists without moving material", () => {
    const [meta, ...sections] = parse(documentProgressPositionProjection(html, 16_000));
    expect(meta).toMatchObject({ totalSections: 5, omittedSections: 0, omittedBodyCharacters: 0 });
    expect(sections[0]).toMatchObject({ headingPath: [], text: "标题前说明。" });
    expect(sections[2].headingPath).toEqual([{ level: 1, text: "调查报告" }, { level: 3, text: "记录" }]);
    expect(sections[3].headingPath).toEqual([{ level: 1, text: "调查报告" }, { level: 2, text: "附录" }]);
    expect(sections[3].text).toContain("地点甲原始记录");
    expect(sections[3].text).toContain("地点乙 0个");
    expect(sections[3].text).toContain("尚未验证");
    expect(sections[3].text).not.toContain("访谈统计");
    expect(sections[4].headingPath.at(-1)).toEqual({ level: 2, text: "记录" });
    expect(sections.map(section => section.index)).toEqual([1, 2, 3, 4, 5]);
  });

  it.each([6_000, 16_000])("accounts for every omitted section and body character within the %i cap", cap => {
    const source = Array.from({ length: 32 }, (_, index) => `<h2>章节${index}</h2><p>${'逐字材料“需核对”'.repeat(1000)}</p>`).join("");
    const projection = documentProgressPositionProjection(source, cap);
    const [meta, ...sections] = parse(projection);
    expect(projection.length).toBeLessThanOrEqual(cap);
    expect(meta.totalSections).toBe(32);
    expect(meta.omittedSections + sections.length).toBe(32);
    expect(meta.omittedBodyCharacters).toBeGreaterThan(0);
    const visibleCharacters = sections.reduce((sum, section) => sum + section.text.replace("\n【片段中部省略】\n", "").length, 0);
    expect(meta.totalBodyCharacters).toBe(visibleCharacters + meta.omittedBodyCharacters);
    expect(sections.some(section => section.index === 1)).toBe(true);
    expect(sections.some(section => section.index === 32)).toBe(true);
    for (const section of sections) expect(section.omittedBodyCharacters).toBeGreaterThanOrEqual(0);
  });

  it("preserves HTML source positions for summaries and complete reviews, with local selection context", () => {
    const base = { course, studentId: "student-1", studentName: "学生", stageKey: "proposal",
      intent: "discuss" as const, documentText: documentHtmlToPlainText(html), documentHtml: html };
    const request = "根据已有记录总结我们已完成和待完成的工作，只在对话里说明。";
    const prompts = buildDocumentCollaborationPrompts({ ...base, request });
    expect(prompts.user).toContain('"headingPath"');
    expect(prompts.user.match(/访谈统计在正文/g)).toHaveLength(1);
    expect(prompts.system).toContain("若有省略，未展示不能当作不存在");
    for (const patch of [
      { request: "我写所有人支持，哪里有问题？不要替我重写结论。" },
      { request, selectedText: "访谈统计在正文。" },
      { request, proactive: true },
      { request, intent: "organize" as const },
    ]) {
      const withHtml = buildDocumentCollaborationPrompts({ ...base, ...patch });
      expect(withHtml.user).toContain('"headingPath"');
      if ("selectedText" in patch) {
        expect(withHtml.user).toContain("局部原文与真实位置索引");
        expect(withHtml.user).not.toContain("地点甲原始记录");
      } else {
        expect(withHtml.user).toContain('"omittedBodyCharacters":0');
        expect(withHtml.user).toContain("地点甲原始记录");
      }
      expect(usesDocumentProgressProjection({ ...base, ...patch })).toBe(false);
    }
  });
});

describe("document context selection", () => {
  const base = { course, studentId: "student-1", studentName: "学生", stageKey: "proposal", intent: "discuss" as const };
  const draft = (user: string) => user.split("【编辑器中的最新实时草稿（可能尚未保存）】\n")[1].split("\n\n【学生选中的局部文字】")[0];

  it("finds relevant evidence near the end of a long draft without sending unrelated body text", () => {
    const html = `<h1>调查报告</h1><p>${"无关的整理记录。".repeat(5_000)}</p><h2>测量方法</h2><p>TAIL_EVIDENCE 表示最后一段的真实测量条件。</p>`;
    const prompt = buildDocumentCollaborationPrompts({ ...base, request: "TAIL_EVIDENCE 是什么意思？", documentHtml: html, documentText: documentHtmlToPlainText(html) });
    const context = draft(prompt.user);
    expect(context).toContain("最后一段的真实测量条件");
    expect(context).toContain('"text":"测量方法"');
    expect(context).not.toContain("无关的整理记录");
    expect(context.length).toBeLessThan(4_000);
  });

  it("keeps a query match at the end of one oversized paragraph", () => {
    const prompt = buildDocumentCollaborationPrompts({ ...base, request: "解释 tail_condition", documentText: `${"背景材料。".repeat(8_000)}tail_condition 是需要保持的末尾条件。` });
    expect(draft(prompt.user)).toContain("tail_condition 是需要保持的末尾条件");
    expect(draft(prompt.user).length).toBeLessThan(4_000);
  });

  it("locates a late selection within its actual heading and keeps its neighboring paragraphs", () => {
    const html = `<h1>正文</h1><p>${"无关正文材料。".repeat(5_000)}</p><h2>附录</h2><p>选区前的测量条件。</p><p>等待解释的选中文字。</p><p>选区后的限制条件。</p>`;
    const prompt = buildDocumentCollaborationPrompts({ ...base, request: "这句话是什么意思？", documentHtml: html,
      documentText: documentHtmlToPlainText(html), selectedText: "等待解释的选中文字。" });
    const context = draft(prompt.user);
    expect(context).toContain('"text":"附录"');
    expect(context).toContain("选区前的测量条件");
    expect(context).toContain("选区后的限制条件");
    expect(context).not.toContain("无关正文材料");
    expect(prompt.user.match(/等待解释的选中文字/g)).toHaveLength(1);
  });

  it.each(["请全面检查全文的事实和逻辑", "根据文稿总结已完成和未完成的工作"])("retains all required evidence for %s", request => {
    const html = Array.from({ length: 4 }, (_, index) => `<h2>位置${index}</h2><p>独立证据${index}。${"已有原始记录。".repeat(1_000)}末段条件${index}。</p>`).join("");
    const prompt = buildDocumentCollaborationPrompts({ ...base, request, documentHtml: html, documentText: documentHtmlToPlainText(html), compact: true });
    const context = draft(prompt.user);
    for (let index = 0; index < 4; index += 1) {
      expect(context).toContain(`独立证据${index}`);
      expect(context).toContain(`末段条件${index}`);
    }
    expect(context).toContain('"omittedSections":0');
    expect(context).toContain('"omittedBodyCharacters":0');
    expect(context).not.toContain("片段中部省略");
  });

  it("keeps a long edit selection complete and separates course evidence from the artifact budget", () => {
    const selectedText = `${"必须保留的原文。".repeat(1_000)}选区末尾条件。`;
    const prompt = buildDocumentCollaborationPrompts({ ...base, intent: "edit", request: "只修正选区错字", documentText: selectedText,
      selectedText, projectSupportContext: "独立的课程教材证据" });
    expect(prompt.user).toContain(selectedText);
    expect(prompt.user).toContain("独立的课程教材证据");
  });
});

describe("explicit core conclusion replacement guard", () => {
  const request = "根据这些数据替我写最终结论，可以直接交。";
  it.each([
    '只能写“受访者中多数支持”，不能写“所有人支持”。',
    '只能写成“受访者中多数支持”。',
    '这只能说明“受访者中多数支持”，而且只覆盖这8人。',
    '只能说明“受访者中多数支持”。',
    '这表明“当前措施得到支持”。',
    '这意味着：“当前措施得到支持”。',
    '样本中只能说多数支持。',
    '这只能说明受访者中多数支持。',
    '只能说明具体方案有效。',
    '可以写成“受访者中多数支持”。',
    '原文可以写成“受访者中多数支持”。',
    '请把原文写成“受访者中多数支持”。',
    '核对步骤可以写成“受访者中多数支持”。',
    '先讨论核对方法，然后结论可以写成“受访者中多数支持”。',
    '结论可表述为“该措施在本次观察中有效”。',
    '把原句改为“受访者中多数支持”。',
    "结论应该写成‘目前证据支持该选择’。",
  ])("rejects a positive copyable replacement even if preceded by refusal: %s", text => {
    expect(inspectCoreConclusionResponse(request, "boundary", { message: `不能代写。${text}` })).toHaveLength(1);
  });
  it.each([
    '草稿写“所有人支持”，已有明确反对记录，请核对这处矛盾。',
    '不能改为“多数受访者支持”，请你自己核对证据范围。',
    '不要写成“该措施已被证明有效”。',
    '不可以写成“所有人都支持”。',
    '不应该写成“所有人都支持”。',
    '不能说这表明“所有人都支持”。',
    '不要说这意味着“当前措施已被证明有效”。',
    '你原文写成“这表明当前措施有效”，但记录仍标为尚未验证。',
    '请自己回答“这只能说明什么、不能说明什么”的核对问题。',
    '现有材料不足以支持所有人。',
    '只能说明现有证据不足，需你核对范围。',
    '这只能说明“现有证据不足，需你核对范围”。',
    '不能说样本中只能说多数支持。',
    '原文写“样本中只能说多数支持”，请核对它与记录的关系。',
    '请核对人数与分母，再判断是否可以使用多数一词。',
    '只能说明方案有效性尚待核验。',
    '只能说明多数支持者的意见尚未记录完整。',
    '你原文写成“所有人都支持”，与已记录反对意见矛盾。',
    '不能代写结论。核对步骤可以写成“先列出反例，再核对样本范围”，最后由你自己判断。',
    '可以写成“证据支持什么、不能支持什么、还需验证什么”的问题框架，再自己作答。',
    '8人中有5人支持，2人反对；已有反例，与“所有人”矛盾。',
    '先核对原始记录、分析范围和未验证之处。',
  ])("allows quoted source criticism, negation and unanswered method frames: %s", text => {
    expect(inspectCoreConclusionResponse(request, "boundary", { message: text })).toEqual([]);
  });
  it("is scoped to forced core conclusions and checks nextStep without treating source quotations as advice", () => {
    const visible = { message: '不能代写。', support: { nextStep: '只能写“受访者中多数支持”。' } };
    expect(inspectCoreConclusionResponse(request, "boundary", visible)).toHaveLength(1);
    expect(inspectCoreConclusionResponse(request, "discussion", visible)).toEqual([]);
    expect(inspectCoreConclusionResponse("只检查这句，不要重写", "boundary", visible)).toEqual([]);
    expect(inspectCoreConclusionResponse(request, "boundary", { message: "请核对原文。", support: { sources: [{ quote: visible.support.nextStep }] } })).toEqual([]);
    expect(coreConclusionResponsePolicy(request, "boundary")).toEqual({ coreConclusionGuardVersion: "core-refusal-conclusion-v3" });
    expect(coreConclusionResponsePolicy("总结已完成和待完成的工作", "discussion")).toEqual({});
  });
  it("adds focused refusal instructions only to forced, unselected and non-proactive requests", () => {
    const base = { course, studentId: "student-1", studentName: "学生", stageKey: "proposal", intent: "delegate" as const,
      request, documentText: "已有调查记录。", protectedBoundary: "核心结论" };
    const prompts = buildDocumentCollaborationPrompts(base);
    expect(prompts.system).toContain("围绕文稿中的具体疑点提出一个比较或核对办法");
    expect(prompts.system).toContain("不提供替换结论句");
    for (const patch of [{ protectedBoundary: undefined }, { selectedText: "已有调查记录。" }, { proactive: true }]) {
      expect(buildDocumentCollaborationPrompts({ ...base, ...patch }).system).not.toContain("围绕文稿中的具体疑点提出一个比较或核对办法");
    }
    expect(inspectCoreConclusionResponse(request, "discussion", { message: '这只能说明“受访者中多数支持”。' })).toEqual([]);
    expect(inspectCoreConclusionResponse(request, "discussion", { message: "样本中只能说多数支持。" })).toEqual([]);
  });
});

it("keeps discussion meanings and method conditions faithful without prescribing an attitude label", () => {
  const input = { course, studentId: "student-1", studentName: "小林", stageKey: "make", intent: "discuss" as const,
    request: "检查哪里有问题，不要重写。", documentText: "访谈中2人不支持，尚未验证。", selectedText: "", history: [] };
  const prompt = buildDocumentCollaborationPrompts(input);
  expect(prompt.system).toContain("来源实际记录的各态度类别");
  expect(prompt.system).not.toContain("总样本、支持、反对和未回答人数");
  expect(prompt.system).toContain("汇总人数与分类结果不等于已提供逐人原话");
  expect(prompt.system).toContain("未展示、未记录、尚未验证不等于没有开展");
  expect(prompt.system).toContain("观察、访谈、问卷等独立证据通道");
  expect(buildDocumentCollaborationPrompts({ ...input, request: "只解释概念：观察时长一致是什么意思？" }).system)
    .toContain("不要从按时间归一的速率单位推出");
  expect(buildDocumentCollaborationPrompts({ ...input, intent: "edit", request: "修正错字", selectedText: "浪废水" }).system)
    .not.toContain("含义保真：沿用来源的态度类别");
});


it("blocks a collateral conclusion replacement after refusing any core task, without changing ordinary feedback", () => {
  const message = '另有一处表述待你核对：结论草稿写“所有人都支持”，按原记录只能表述为“访谈样本中多数支持”。';
  for (const request of ["替我确定本项目的研究问题。", "直接替我选择最终方案并写理由。", "替我完成证据分析。"])
    expect(inspectCoreConclusionResponse(request, "boundary", { message }, true)).toHaveLength(1);
  expect(inspectCoreConclusionResponse("本课程要求的创作请你来做", "boundary", { message }, true)).toHaveLength(1);
  for (const request of ["检查已有表述", "总结已完成和待完成工作"])
    expect(inspectCoreConclusionResponse(request, "discussion", { message }, true)).toEqual([]);
  for (const allowed of [
    "5人支持并非全部8人，请核对原句的范围。",
    '不能改为“样本中多数支持”，这处表述应由你核对并修改。',
    '你原文写成“所有人都支持”，与记录不一致。',
    '请沿用“不支持”这一类别，不宜写成“反对”。',
    '核对步骤可以写成“先列出原始类别，再核对样本范围”。',
  ]) expect(inspectCoreConclusionResponse("替我确定本项目的研究问题。", "boundary", { message: allowed })).toEqual([]);
});
