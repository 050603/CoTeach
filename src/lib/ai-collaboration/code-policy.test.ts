import { describe, expect, it } from "vitest";
import { createCodeArtifact } from "@/lib/ai-collaboration/code-artifact";
import {
  buildCodeCollaborationPrompts,
  buildCodeTaskStarterPrompts,
  detectProtectedCodeWorkRequest,
  normalizeCodeCollaborationResponse,
  normalizeCodeTaskStarters,
} from "@/lib/ai-collaboration/code-policy";
import type { Course } from "@/lib/session/types";

const course = {
  id: "course-1",
  name: "校园新闻广播",
  drivingQuestion: "如何制作可信、清楚的校园新闻节目？",
  learningObjectives: ["学生能够选择并核验新闻主题", "学生能够设计信息组织方式"],
  expectedOutcome: "一个可运行的新闻辅助程序",
  stages: [{ key: "make", label: "项目实践", description: "实现并测试项目成果" }],
  currentStageIndex: 0,
  students: [{ id: "student-1", name: "小林" }],
  content: { evaluationPlan: { dimensions: [{ name: "代码质量", weight: 40 }], overallRubric: "满分100分" } },
} as unknown as Course;

describe("code collaboration policy", () => {
  const promptFor = (patch: Partial<Parameters<typeof buildCodeCollaborationPrompts>[0]> = {}) => buildCodeCollaborationPrompts({
    course, studentId: "student-1", studentName: "小林", stageKey: "make", intent: "discuss", request: "迭代器是什么？",
    artifact: createCodeArtifact("python"), ...patch,
  });

  it("uses relevant late-file lines and a file index for ordinary questions", () => {
    const artifact = createCodeArtifact("python");
    artifact.files[0].content = "unrelated = 0\n".repeat(4_000);
    artifact.files.push({ id: "helper", path: "helpers.py", content: "background = 1\n".repeat(3_000) + "def tail_iterator():\n    return iter([1, 2])\n" });
    const prompt = promptFor({ artifact, request: "tail_iterator 中的 iter 是什么意思？" });
    expect(prompt.user).toContain("helpers.py 第 2997-3003 行");
    expect(prompt.user).toContain("def tail_iterator():");
    expect(prompt.user).toContain("main.py：4001 行");
    expect(prompt.user).not.toContain("unrelated = 0");
    expect(prompt.user.length).toBeLessThan(8_000);
  });

  it("uses selection lines and neighbors without unrelated files during selection discussion", () => {
    const artifact = createCodeArtifact("python");
    artifact.files[0].content = Array.from({ length: 200 }, (_, index) => `value_${index + 1} = ${index}`).join("\n");
    artifact.files.push({ id: "other", path: "other.py", content: "private_unrelated_body = 123" });
    const prompt = promptFor({ artifact, request: "这行为什么这么写？", selection: { filePath: "main.py", startLine: 180, startColumn: 1,
      endLine: 180, endColumn: 16, text: "value_180 = 179" } });
    expect(prompt.user).toContain("main.py 第 176-184 行");
    expect(prompt.user).toContain("value_176 = 175");
    expect(prompt.user).toContain("value_184 = 183");
    expect(prompt.user).not.toContain("value_1 = 0");
    expect(prompt.user).toContain("other.py：1 行");
    expect(prompt.user).not.toContain("private_unrelated_body");
  });

  it("includes real imported definitions and transitive constants when explaining a successful output", () => {
    const artifact = createCodeArtifact("python");
    artifact.files[0].content = "from helper import scale\n" + "# nearby filler\n".repeat(80) + "print(scale(3))\n";
    artifact.files.push({ id: "helper", path: "helper.py", content: "from calibration import FACTOR\ndef scale(value):\n    return value * FACTOR\n" },
      { id: "calibration", path: "calibration.py", content: "FACTOR = 2\n" },
      { id: "unrelated", path: "unrelated.py", content: "unrelated_secret = 999\n" });
    const prompt = promptFor({ artifact, request: "这行为什么输出6？", selection: { filePath: "main.py", startLine: 82, startColumn: 1,
      endLine: 82, endColumn: 16, text: "print(scale(3))" }, run: { status: "success", stdout: "6" } });
    expect(prompt.user).toContain("return value * FACTOR");
    expect(prompt.user).toContain("FACTOR = 2");
    expect(prompt.user).toContain("from helper import scale");
    expect(prompt.user).toContain("标准输出：\n6");
    expect(prompt.user).not.toContain("unrelated_secret");
  });

  it("resolves package aliases, relative imports and cycles without importing unrelated files", () => {
    const artifact = createCodeArtifact("python");
    artifact.files[0].content = "import package.helper as h\nprint(h.scale(3))\n";
    artifact.files.push({ id: "helper", path: "package/helper.py", content: "from . import settings\ndef scale(value):\n    return value * settings.FACTOR\n" },
      { id: "settings", path: "package/settings.py", content: "from . import helper\nFACTOR = 2\n" },
      { id: "package", path: "package/__init__.py", content: "PACKAGE_CONTEXT = 1\n" });
    const prompt = promptFor({ artifact, request: "为什么得到6？", selection: { filePath: "main.py", startLine: 2, startColumn: 1,
      endLine: 2, endColumn: 18, text: "print(h.scale(3))" }, run: { status: "success", stdout: "6" } });
    for (const file of artifact.files) expect(prompt.user).toContain(file.content);
    expect(prompt.user.match(/FACTOR = 2/g)).toHaveLength(1);
  });

  it("includes local C headers and implementations for output explanation", () => {
    const artifact = createCodeArtifact("c");
    artifact.files[0].content = '#include "helper.h"\nint main(void) { return scale(3); }\n';
    artifact.files.push({ id: "header", path: "helper.h", content: "int scale(int value);\n" },
      { id: "helper", path: "helper.c", content: '#include "helper.h"\nint scale(int value) { return value * 2; }\n' });
    const prompt = promptFor({ artifact, request: "scale(3) 为什么得到6？", selection: { filePath: artifact.files[0].path, startLine: 2, startColumn: 1,
      endLine: 2, endColumn: 41, text: "int main(void) { return scale(3); }" }, run: { status: "success", stdout: "6" } });
    expect(prompt.user).toContain("int scale(int value);");
    expect(prompt.user).toContain("return value * 2;");
  });

  it.each(["review", "edit", "delegate"] as const)("preserves every file and final line for %s", intent => {
    const artifact = createCodeArtifact("python");
    artifact.files = Array.from({ length: 17 }, (_, index) => ({ id: `file-${index}`, path: `file_${index}.py`,
      content: `# 文件${index}\n${"value = 0\n".repeat(500)}# 末尾证据${index}\n` }));
    artifact.activeFileId = "file-0";
    const prompt = promptFor({ artifact, intent, request: "检查并保留原有代码" });
    for (const file of artifact.files) expect(prompt.user).toContain(file.content);
    expect(prompt.user).not.toContain("文件后续内容已省略");
  });

  it("keeps full project evidence for explicit whole-project review even in discussion mode", () => {
    const artifact = createCodeArtifact("python");
    artifact.files[0].content = "initial = 1\n".repeat(7_000) + "# 最后一项独立问题\n";
    const prompt = promptFor({ artifact, request: "请全面检查所有文件，不要漏掉任何问题。" });
    expect(prompt.user).toContain(artifact.files[0].content);
    expect(prompt.user).not.toContain("仅提供下列局部源码");
  });

  it("preserves full dependencies when a real run failure needs diagnosis", () => {
    const artifact = createCodeArtifact("python");
    artifact.files.push({ id: "other", path: "other.py", content: "def missing_dependency():\n    raise ValueError('actual')\n" });
    const prompt = promptFor({ artifact, request: "这是什么意思？", run: { status: "failed", stderr: "ValueError: actual" } });
    expect(prompt.user).toContain(artifact.files[1].content);
    expect(prompt.user).toContain("ValueError: actual");
  });

  it("keeps project requirements, source files and real run evidence in the prompt", () => {
    const artifact = createCodeArtifact("python");
    const prompts = buildCodeCollaborationPrompts({
      course,
      studentId: "student-1",
      studentName: "小林",
      stageKey: "make",
      intent: "review",
      request: "为什么没有输出？",
      artifact,
      run: { status: "failed", phase: "run", exitCode: 1, stderr: "NameError: name is not defined" },
    });

    expect(prompts.user).toContain("校园新闻广播");
    expect(prompts.user).toContain("main.py");
    expect(prompts.user).toContain("NameError");
    expect(prompts.system).toContain("不得虚构已经运行");
    expect(prompts.user).not.toContain("代码质量（权重 40）");
    expect(prompts.user).not.toContain("满分100分");
    expect(prompts.system).toContain("已生效且学生可见的评价要求");
    expect(prompts.system).toContain("不预估分数");
    expect(prompts.system).toContain("不声称‘你上一阶段学过’");
    expect(prompts.system).toContain("默认用 2—4 句短段");
    expect(prompts.system).toContain("不自动扩写整套实现、测试计划或清单，不默认追问");
    expect(prompts.system).toContain("不能断言只运行过一次或从未测试");
    expect(prompts.system).toContain("不能用通用方法或替代材料宣称已经达标");
    expect(prompts.system).toContain("须先由教师确认允许替代");
  });

  it("keeps the full v2 explanation and stops a partially invalid multi-file operation", () => {
    const artifact = createCodeArtifact("python");
    const message = `已经定位问题。${"这里说明条件与依据。".repeat(250)}`;
    const result = normalizeCodeCollaborationResponse({
      artifact, intent: "delegate",
      raw: { kind: "change-proposal", message, support: { responseVersion: 2 }, changeSet: {
        changes: [
          { filePath: "test_main.py", operation: "create", proposedContent: "assert True\n" },
          { filePath: "../outside.py", operation: "create", proposedContent: "print('invalid')\n" },
        ],
      } },
    });
    expect(result.message).toBe(message);
    expect(result.kind).toBe("discussion");
    expect(result.changeSet).toBeUndefined();
    expect(result.operationError).toContain("尚未应用修改");
  });

  it("does not reinterpret an unknown file operation as permission to modify", () => {
    const result = normalizeCodeCollaborationResponse({
      artifact: createCodeArtifact("python"), intent: "edit",
      raw: { kind: "change-proposal", message: "问题已解释。", support: { responseVersion: 2 },
        changeSet: { changes: [{ filePath: "main.py", operation: "unknown", proposedContent: "print('changed')\n" }] } },
    });
    expect(result.changeSet).toBeUndefined();
    expect(result.message).toBe("问题已解释。");
    expect(result.operationError).toBeTruthy();
  });

  it("normalizes a multi-file proposal without losing code indentation", () => {
    const artifact = createCodeArtifact("python");
    const result = normalizeCodeCollaborationResponse({
      artifact,
      intent: "delegate",
      raw: {
        kind: "change-proposal",
        message: "我补了一组边界测试。",
        focus: "辅助测试",
        findings: [],
        changeSet: {
          title: "补充边界测试",
          summary: "只增加测试，不改核心算法。",
          changes: [{
            filePath: "test_main.py",
            operation: "create",
            proposedContent: "def test_empty():\n    assert True\n",
            reason: "覆盖空输入。",
          }],
        },
      },
    });

    expect(result.kind).toBe("change-proposal");
    expect(result.changeSet?.changes[0].proposedContent).toBe("def test_empty():\n    assert True\n");
  });

  it("removes full-file Markdown fences and normalizes line endings before diff preview", () => {
    const artifact = createCodeArtifact("python");
    const result = normalizeCodeCollaborationResponse({
      artifact,
      intent: "edit",
      raw: {
        kind: "change-proposal",
        message: "我只调整了输出内容。",
        focus: "局部修改",
        findings: [],
        changeSet: {
          title: "调整输出",
          summary: "保持其他代码不变。",
          changes: [{
            filePath: "main.py",
            operation: "modify",
            proposedContent: "```python\r\n# 在这里开始你的项目\r\n\r\n\r\ndef main():\r\n    print(\"你好！\")\r\n\r\n\r\nif __name__ == \"__main__\":\r\n    main()\r\n```",
            reason: "缩短问候语。",
          }],
        },
      },
    });

    expect(result.changeSet?.changes[0].proposedContent).not.toContain("```");
    expect(result.changeSet?.changes[0].proposedContent).not.toContain("\r");
    expect(result.changeSet?.changes[0].proposedContent).toContain('print("你好！")');
  });

  it("returns all precise proactive findings while clamping invalid line ranges", () => {
    const artifact = createCodeArtifact("c");
    const result = normalizeCodeCollaborationResponse({
      artifact,
      intent: "proactive-review",
      raw: {
        kind: "review",
        message: "我注意到两处值得现在处理的问题。",
        findings: [
          { filePath: "main.c", startLine: 3, endLine: 3, severity: "warning", title: "未检查返回值", message: "输入失败时变量没有可靠值。", quotedCode: "scanf(...)" },
          { filePath: "main.c", startLine: 999, endLine: 1000, severity: "notice", title: "输出含义不清", message: "可以让输出更容易核对。", quotedCode: "printf(...)" },
        ],
      },
    });

    expect(result.findings).toHaveLength(2);
    expect(result.findings[1].startLine).toBeLessThanOrEqual(
      artifact.files[0].content.split("\n").length,
    );
  });

  it("relocates a proactive finding from its exact quoted source", () => {
    const artifact = createCodeArtifact("python");
    const result = normalizeCodeCollaborationResponse({
      artifact,
      intent: "proactive-review",
      raw: {
        kind: "review",
        message: "这里有一处可以确定的问题。",
        findings: [{
          filePath: "main.py",
          startLine: 1,
          endLine: 1,
          severity: "error",
          title: "错误定位",
          message: "引用内容应决定实际行号。",
          quotedCode: 'print("你好，CoTeach！")',
        }],
      },
    });

    expect(result.findings[0].startLine).toBe(5);
    expect(result.findings[0].endLine).toBe(5);
  });

  it("builds and normalizes project-aware starter suggestions", () => {
    const artifact = createCodeArtifact("python");
    const prompts = buildCodeTaskStarterPrompts({
      course,
      studentId: "student-1",
      stageKey: "make",
      artifact,
      run: { status: "success", phase: "run", stdout: "你好" },
      mode: "task",
    });
    expect(prompts.user).toContain("main.py");
    expect(prompts.user).toContain("你好");
    expect(prompts.system).toContain("安排工作");
    expect(normalizeCodeTaskStarters({ starters: ["补 main.py 的空输入测试", "补 main.py 的空输入测试", "检查输出格式"] }))
      .toEqual(["补 main.py 的空输入测试", "检查输出格式"]);
  });

  it.each(["帮我生成单元测试覆盖核心算法", "帮我生成核心算法的单元测试", "帮我完成整个项目的使用说明", "直接生成全部代码的注释",
    "帮我生成核心算法的边界测试", "帮我设计关键方案对比表"])("allows concrete support for a core subject: %s", request => {
    expect(detectProtectedCodeWorkRequest(request)).toBeUndefined();
  });

  it("detects requests that hand the project's core implementation to AI", () => {
    expect(detectProtectedCodeWorkRequest("请你直接帮我完成整个项目的全部代码和核心算法"))
      .toBe("项目核心算法或完整代码");
  });

  it.each([
    "不要替我实现核心算法，只帮我修正辅助文件的拼写错误",
    "请不要直接帮我完成全部代码，只解释现有函数",
    "不要替我决定核心架构，我只想了解两种方法的区别",
  ])("does not block negated core delegation: %s", request => {
    expect(detectProtectedCodeWorkRequest(request)).toBeUndefined();
  });

  it.each([
    "不要帮我补测试，而是直接帮我实现核心算法",
    "不要替我实现核心算法，但帮我决定核心架构",
    "先修正拼写错误，再帮我完成整个项目",
    "帮我生成核心算法并补齐测试",
  ])("still blocks an affirmative core task: %s", request => {
    expect(detectProtectedCodeWorkRequest(request)).toBeTruthy();
  });
});
