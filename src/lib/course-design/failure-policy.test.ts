import { describe, expect, it } from "vitest";
import { invalidGeneratedOutput } from '@/lib/openmaic/generation/generated-output-retry';
import { assertCourseContextCapacity } from '@/lib/openmaic/generation/course-output-budget';
import {
  classifyCourseDesignFailure,
  createManagedRecoveryRequest,
  createTransientInfrastructureRecoveryRequest,
  formatFatalCourseDesignError,
  transientInfrastructureRetryDelayMs,
} from "./failure-policy";

describe("course design failure policy", () => {
  it('keeps real capacity diagnostics through causes and restored plain errors', () => {
    let capacityFailure: unknown;
    try {
      assertCourseContextCapacity({ system: '', prompt: '', estimatedTextTokens: 401000,
        maxOutputTokens: 32768, modelContextWindow: 262144 });
    } catch (error) { capacityFailure = error; }
    expect(capacityFailure).toMatchObject({ code: 'LLM_CONTEXT_CAPACITY_EXCEEDED' });
    for (const error of [new Error('课程设计失败', { cause: capacityFailure }),
      { message: '重启后恢复失败', cause: capacityFailure }]) {
      const message = formatFatalCourseDesignError(error);
      expect(classifyCourseDesignFailure(error)).toBe('fatal-infrastructure');
      expect(message).toContain('估算输入 401256 tokens');
      expect(message).toContain('预留输出 32768 tokens');
      expect(message).toContain('模型上下文 262144 tokens');
      expect(message).toContain('拆分当前小节');
      expect(message).toContain('配置更大上下文');
      expect(message).not.toContain('系统错误');
      expect(message).not.toContain('访问权限异常');
      expect(formatFatalCourseDesignError(new Error(message))).toBe(message);
    }
  });

  it('does not infer a capacity failure from authentication errors or prompt prose', () => {
    const error = Object.assign(new Error('401 unauthorized: prompt mentions LLM_CONTEXT_CAPACITY_EXCEEDED and context capacity'), {
      code: 401, contextBudget: { estimatedInputTokens: 9000, modelContextWindow: 8192 },
    });
    expect(formatFatalCourseDesignError(error)).toContain('访问权限异常');
    expect(formatFatalCourseDesignError(error)).not.toContain('拆分当前小节');
    expect(formatFatalCourseDesignError(new Error('教材正文讲解 context capacity exceeded'))).not.toContain('拆分当前小节');
  });

  it('explains a genuine saved narration identity conflict without offering a blind retry', () => {
    const error = new Error('课程续跑失败', { cause: new Error('已保存小节主稿的来源或模型身份已变化，不能自动覆盖原稿') });
    const message = formatFatalCourseDesignError(error);
    expect(message).toContain('来源或模型设置不一致');
    expect(message).toContain('保留原稿');
    expect(message).toContain('备课版本');
    expect(message).not.toContain('系统错误');
    expect(formatFatalCourseDesignError(new Error(message))).toBe(message);
    expect(createManagedRecoveryRequest({ courseId: 'c', teacherBrief: 'b' }, error)).toBeNull();
  });
  it('reports a spoken source identity conflict as a concrete compilation failure', () => {
    const error = invalidGeneratedOutput(new Error('口播段落引用未知原文：missing-block'), '第4节：小节口播无法编译');
    const message = formatFatalCourseDesignError(error);
    expect(message).toContain('第4节');
    expect(message).toContain('missing-block');
    expect(message).toContain('无法编译为可执行页面');
    expect(message).not.toContain('系统错误');
    expect(message).not.toContain('质量验收');
    expect(formatFatalCourseDesignError(new Error(message))).toBe(message);
  });
  it("does not turn model structure or quality failures into a whole-course rewrite", () => {
    const error = new Error("主课脚本代理无法生成结构完整的数据：缺少知识点覆盖");
    expect(classifyCourseDesignFailure(error)).toBe("recoverable-generation");
    expect(createManagedRecoveryRequest({ courseId: "c", teacherBrief: "b" }, error))
      .toBeNull();
  });

  it("recovers malformed model JSON even when wrapped as a cause", () => {
    const error = new Error("个性化学习路径生成失败", { cause: new SyntaxError("Unexpected token") });
    expect(classifyCourseDesignFailure(error)).toBe("recoverable-generation");
  });

  it("does not restart the whole course after local knowledge-graph edits are exhausted", () => {
    const error = new Error(
      "目标与知识结构无法通过独立审校：边缘关系 edge-2 必要性不足，建议降级为 supports/helpful",
    );

    expect(classifyCourseDesignFailure(error)).toBe("terminal-quality");
    expect(createManagedRecoveryRequest({ courseId: "c", teacherBrief: "b" }, error)).toBeNull();
    expect(formatFatalCourseDesignError(error)).toContain("不会整项重跑");
  });

  it("does not duplicate an already formatted terminal-quality message", () => {
    const original = new Error("目标与知识结构无法通过独立审校：关系字段不完整");
    const once = formatFatalCourseDesignError(original);
    const twice = formatFatalCourseDesignError(new Error(once));

    expect(twice.match(/当前课程阶段未返回可保存的完整结构/g)).toHaveLength(1);
    expect(twice).toContain("关系字段不完整");
  });

  it("does not restart the whole course after the entry-package editor exhausts its local loop", () => {
    const cause = new Error("课程入口学习包无法通过发布校验：前测题选项重复");
    const error = new Error("个性化学习路径生成失败，未写入空白降级方案", { cause });

    expect(classifyCourseDesignFailure(error)).toBe("terminal-quality");
    expect(createManagedRecoveryRequest({ courseId: "c", teacherBrief: "b" }, error)).toBeNull();
    expect(formatFatalCourseDesignError(error)).toContain("不会整项重跑");
    expect(formatFatalCourseDesignError(error)).toContain("前测题选项重复");
  });

  it("reports exhausted blueprint repair as a quality failure with its actionable detail", () => {
    const error = new Error("教学蓝图缺少可用结构: 第 2 节核心概念缺少 term/concept 解释节点");

    expect(classifyCourseDesignFailure(error)).toBe("terminal-quality");
    const formatted = formatFatalCourseDesignError(error);
    expect(formatted).toContain("不会整项重跑");
    expect(formatted).toContain("第 2 节核心概念缺少");
    expect(formatFatalCourseDesignError(new Error(formatted))).toBe(formatted);
  });

  it("reports exhausted blueprint JSON repair without mislabeling it as infrastructure", () => {
    const error = new Error("教学蓝图 JSON 无法解析: Unexpected end of JSON input");

    expect(classifyCourseDesignFailure(error)).toBe("terminal-quality");
    expect(formatFatalCourseDesignError(error)).toContain("JSON 无法解析");
  });

  it("identifies blueprint failure categories and keeps the formatted message stable", () => {
    const error = Object.assign(new Error("教学蓝图缺少可用结构：教学要求未覆盖；先备解释节点不存在；图示容量不足；局部修复已用 2 次"), {
      generationFailureKind: "invalid-generated-output", isRetryable: true,
    });
    const formatted = formatFatalCourseDesignError(error);
    expect(formatted).toContain("问题类型：教学内容或要求、先备引用、图示容量、局部修复耗尽");
    expect(formatFatalCourseDesignError(new Error(formatted))).toBe(formatted);
  });

  it("reports an unbound mandatory textbook figure as a concrete design failure", () => {
    const error = new Error("必用教材原图 figure-1 没有可绑定的首次知识讲解页。");
    expect(classifyCourseDesignFailure(error)).toBe("terminal-quality");
    expect(formatFatalCourseDesignError(error)).toContain("figure-1 没有可绑定的首次知识讲解页");
  });

  it("reports exhausted invalid model output as a concrete structure failure", () => {
    const error = Object.assign(new Error("知识结构存在必要依赖循环: kp-a、kp-b"), {
      generationFailureKind: "invalid-generated-output",
      isRetryable: true,
    });

    expect(classifyCourseDesignFailure(error)).toBe("terminal-quality");
    expect(formatFatalCourseDesignError(error)).toContain("知识结构存在必要依赖循环");
    expect(formatFatalCourseDesignError(error)).not.toContain("系统错误");
  });

  it("classifies network failures without automatically replaying a paid stage", () => {
    const network = new Error("fetch failed: ECONNRESET");
    expect(classifyCourseDesignFailure(network)).toBe("transient-infrastructure");
    expect(createTransientInfrastructureRecoveryRequest({
      courseId: "c",
      teacherBrief: "b",
    }, network)).toBeNull();
    expect(classifyCourseDesignFailure(new Error("LLM 调用失败：401 unauthorized")))
      .toBe("fatal-infrastructure");
    expect(formatFatalCourseDesignError(network)).toContain("网络或 AI 模型服务");
  });

  it("explains a terminated model stream and preserves credential failures as terminal", () => {
    const disconnected = new TypeError("terminated", { cause: new Error("closed") });
    const networkMessage = formatFatalCourseDesignError(disconnected);
    expect(networkMessage).toContain("流式连接中断");
    expect(formatFatalCourseDesignError(new Error(networkMessage))).toBe(networkMessage);
    const credentialMessage = formatFatalCourseDesignError(new TypeError("terminated", {
      cause: new Error("401 unauthorized"),
    }));
    expect(credentialMessage).toContain("访问权限异常");
    expect(formatFatalCourseDesignError(new Error(credentialMessage))).toBe(credentialMessage);
  });

  it("uses bounded durable backoff and stops after the infrastructure retry budget", () => {
    const network = new Error("fetch failed: ECONNREFUSED");
    expect(transientInfrastructureRetryDelayMs(1)).toBe(15_000);
    expect(transientInfrastructureRetryDelayMs(2)).toBe(15_000);
    expect(transientInfrastructureRetryDelayMs(3)).toBe(15_000);
    expect(createTransientInfrastructureRecoveryRequest({
      courseId: "c",
      teacherBrief: "b",
      transientRecoveryCount: 3,
    }, network)).toBeNull();
  });

  it("keeps the legacy managed-recovery export disabled", () => {
    const error = new Error("课程设计代理未能补齐必要结构");
    expect(createManagedRecoveryRequest({
      courseId: "c",
      teacherBrief: "b",
    }, error)).toBeNull();
    expect(formatFatalCourseDesignError(error)).not.toContain("必要结构");
  });
});
