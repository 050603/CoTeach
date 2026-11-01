import { describe, expect, it, vi } from "vitest";
import { createCollaborationTextProjector } from "./collaboration-text-stream";
import { cleanProjectReplyText, MAX_PROJECT_REPLY_LENGTH } from "./project-support-types";

describe("student-facing collaboration JSON projection", () => {
  it("streams a v2 message before support or the JSON envelope is complete", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish, { responseVersion: 2 });
    projector.push('{"message":"先比较两组');
    expect(publish).toHaveBeenLastCalledWith("先比较两组");
    projector.push('实验的条件。","support":{"responseVersion":2,"nextAction":"private-action","sourceIds":["private-source"]}}');
    expect(publish).toHaveBeenLastCalledWith("先比较两组实验的条件。");
    expect(publish.mock.calls.join("\n")).not.toContain("private-");
  });

  it("recognizes v2 metadata before message and never substitutes old reply blocks", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish);
    projector.push('{"support":{"responseVersion":2,"replyBlocks":[{"type":"answer","content":"old summary"}]},"message":"完整正文');
    expect(publish).toHaveBeenLastCalledWith("完整正文");
    projector.push('"}');
    expect(publish.mock.calls.join("\n")).not.toContain("old summary");
  });

  it("projects only v2 prose, with safe split escapes and matching final body cleanup", () => {
    const publish = vi.fn();
    const message = '依据 lecture:scene-1，比较两组条件。\n保留代码 `textbook:literal`。💡';
    const raw = JSON.stringify({ message, changes: [{ content: "private-change" }], support: { responseVersion: 2, nextAction: "private-action" } });
    const projector = createCollaborationTextProjector(publish, { responseVersion: 2 });
    for (const character of raw) projector.push(character);
    const texts = publish.mock.calls.map(([text]) => text as string);
    expect(texts.at(-1)).toBe(cleanProjectReplyText(message));
    expect(texts.join("\n")).not.toMatch(/lecture:|private-|changes|support/);
    expect(texts.some((text) => /[\uD800-\uDBFF]$/.test(text))).toBe(false);
  });

  it("preserves a full v2 answer up to the shared final body limit", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish, { responseVersion: 2 });
    projector.push(JSON.stringify({ message: "字".repeat(MAX_PROJECT_REPLY_LENGTH + 1), support: { responseVersion: 2 } }));
    expect(publish.mock.lastCall?.[0]).toHaveLength(MAX_PROJECT_REPLY_LENGTH);
  });

  it("streams only support reply content across every character and split escape", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish);
    const raw = '{"message":"summary-not-body","reasoning":"private-reasoning","changes":[{"content":"private-code"}],'
      + '"support":{"memoryUpdates":[{"content":"private-memory"}],"replyBlocks":['
      + '{"type":"answer","content":"中\\u6587\\n\\\"引号\\\"\\\\路径 \\uD83D\\uDCA1","sourceIds":["private-source"]},'
      + '{"type":"suggestion","content":"再试一步"}],"nextStep":"private-next-step"}}';
    for (const character of raw) projector.push(character);
    const texts = publish.mock.calls.map(([text]) => text as string);
    expect(texts.at(-1)).toBe('中文\n"引号"\\路径 💡\n\n再试一步');
    expect(texts).toContain("中");
    expect(texts.join("\n")).not.toMatch(/summary-not-body|private-|replyBlocks|sourceIds|memoryUpdates|reasoning|changes|\\u/);
    expect(texts.some((text) => /[\uD800-\uDBFF]$/.test(text))).toBe(false);
  });

  it("holds a top-level summary until it knows no valid reply block exists", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish);
    projector.push('{"message":"fallback","support":{"replyBlocks":[{"type":"internal","content":"private"}]}');
    expect(publish).not.toHaveBeenCalled();
    projector.push("}");
    expect(publish).toHaveBeenCalledExactlyOnceWith("fallback");
  });

  it("accepts content before a validated block type without exposing unknown block kinds", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish);
    projector.push('{"support":{"replyBlocks":[{"content":"student answer","type":"ans');
    expect(publish).not.toHaveBeenCalled();
    projector.push('wer"');
    expect(publish).toHaveBeenCalledExactlyOnceWith("student answer");
  });

  it("handles a fragmented JSON envelope and unfinished Markdown code fence within content", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish);
    for (const delta of ["`", "``j", "son\n", '{"support":{"replyBlocks":[{"type":"answer","content":"先看：\\n```py\\nprint(1)']) projector.push(delta);
    expect(publish).toHaveBeenLastCalledWith("先看：\n```py\nprint(1)");
    projector.push('\\n```"}]}}\n```');
    expect(publish).toHaveBeenLastCalledWith("先看：\n```py\nprint(1)\n```");
  });

  it("does not search arbitrary fields, prefixed reasoning, or malformed JSON for matching prose", () => {
    for (const raw of [
      '{"memory":{"message":"private","support":{"replyBlocks":[{"type":"answer","content":"private"}]}}}',
      'private reasoning {"message":"private"}',
      '{"support":{"replyBlocks":[{"type":"answer","content":"private\\q"}]}}',
    ]) {
      const publish = vi.fn();
      createCollaborationTextProjector(publish).push(raw);
      expect(publish).not.toHaveBeenCalled();
    }
  });

  it("resets a retry draft and applies the final response block limits", () => {
    const publish = vi.fn();
    const projector = createCollaborationTextProjector(publish);
    projector.push('{"support":{"replyBlocks":[{"type":"answer","content":"old');
    projector.reset();
    projector.push(JSON.stringify({ support: { replyBlocks: Array.from({ length: 6 }, (_, i) => ({ type: "answer", content: `${i}:${"字".repeat(1_700)}` })) } }));
    expect(publish.mock.calls[1]).toEqual([""]);
    expect((publish.mock.lastCall?.[0] as string).split("\n\n")).toHaveLength(5);
    expect((publish.mock.lastCall?.[0] as string).split("\n\n").every((part) => part.length === 1_600)).toBe(true);
    expect(publish.mock.lastCall?.[0]).not.toContain("old");
  });
});
