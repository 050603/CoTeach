import { cleanProjectReplyText } from "./project-support-types";

type PrefixNode =
  | { kind: "string"; value: string; complete: boolean }
  | { kind: "object"; entries: Map<string, PrefixNode>; complete: boolean }
  | { kind: "array"; items: PrefixNode[]; complete: boolean }
  | { kind: "other"; value?: unknown; complete: boolean };

/** Read a JSON prefix without repairing it or treating nested fields as prose. */
function readJsonPrefix(source: string): PrefixNode | undefined {
  let offset = 0;
  const whitespace = () => { while (/\s/.test(source[offset] ?? "") && offset < source.length) offset += 1; };
  const string = (): Extract<PrefixNode, { kind: "string" }> | undefined => {
    offset += 1;
    let value = "";
    while (offset < source.length) {
      const character = source[offset++];
      if (character === '"') return { kind: "string", value, complete: true };
      if (character === "\\") {
        if (offset === source.length) break;
        const escape = source[offset++];
        if (escape === "u") {
          const digits = source.slice(offset, offset + 4);
          if (!/^[\da-f]{0,4}$/i.test(digits)) return undefined;
          if (digits.length < 4) break;
          value += String.fromCharCode(Number.parseInt(digits, 16));
          offset += 4;
        } else {
          const escaped: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
          if (!(escape in escaped)) return undefined;
          value += escaped[escape];
        }
      } else {
        if (character.charCodeAt(0) < 32) return undefined;
        value += character;
      }
    }
    // A split UTF-16 escape must never briefly render half an emoji.
    return { kind: "string", value: value.replace(/[\uD800-\uDBFF]$/, ""), complete: false };
  };
  const value = (depth = 0): PrefixNode | undefined => {
    if (depth > 48) return undefined;
    whitespace();
    const character = source[offset];
    if (character === '"') return string();
    if (character === "{") {
      offset += 1;
      const node: Extract<PrefixNode, { kind: "object" }> = { kind: "object", entries: new Map(), complete: false };
      whitespace();
      if (source[offset] === "}") { offset += 1; node.complete = true; return node; }
      while (offset < source.length) {
        if (source[offset] !== '"') return undefined;
        const key = string();
        if (!key) return undefined;
        if (!key.complete) return node;
        whitespace();
        if (offset === source.length) return node;
        if (source[offset++] !== ":") return undefined;
        whitespace();
        if (offset === source.length) return node;
        const child = value(depth + 1);
        if (!child) return undefined;
        node.entries.set(key.value, child);
        if (!child.complete) return node;
        whitespace();
        if (offset === source.length) return node;
        const separator = source[offset++];
        if (separator === "}") { node.complete = true; return node; }
        if (separator !== ",") return undefined;
        whitespace();
      }
      return node;
    }
    if (character === "[") {
      offset += 1;
      const node: Extract<PrefixNode, { kind: "array" }> = { kind: "array", items: [], complete: false };
      whitespace();
      if (source[offset] === "]") { offset += 1; node.complete = true; return node; }
      while (offset < source.length) {
        const child = value(depth + 1);
        if (!child) return undefined;
        node.items.push(child);
        if (!child.complete) return node;
        whitespace();
        if (offset === source.length) return node;
        const separator = source[offset++];
        if (separator === "]") { node.complete = true; return node; }
        if (separator !== ",") return undefined;
        whitespace();
      }
      return node;
    }
    const start = offset;
    while (offset < source.length && !/[\s,}\]]/.test(source[offset])) offset += 1;
    const token = source.slice(start, offset);
    if (!token) return undefined;
    try { return { kind: "other", value: JSON.parse(token), complete: true }; }
    catch {
      return offset === source.length && /^(?:t(?:r(?:u(?:e)?)?)?|f(?:a(?:l(?:s(?:e)?)?)?)?|n(?:u(?:l(?:l)?)?)?|-?(?:\d+(?:\.\d*)?(?:[eE][+-]?\d*)?)?)$/.test(token)
        ? { kind: "other", complete: false } : undefined;
    }
  };
  return value();
}

const blockKinds = new Set(["answer", "analysis", "reason", "suggestion", "next-step"]);
const field = (node: PrefixNode | undefined, key: string) => node?.kind === "object" ? node.entries.get(key) : undefined;
const visibleText = (value: string, limit: number) => value
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, limit);

/** A cut-off envelope can still contain complete student-facing paragraphs.
 * They can be read in chat, but a partial operation cannot modify a document. */
export function completedDocumentReplyText(source: string): string {
  const root = readJsonPrefix(source.trimStart().replace(/^```(?:json)?\s*\n/i, ""));
  const delivery = field(root, "deliverable");
  const actions = field(delivery, "documentActions");
  const fields = [field(root, "message"), field(root, "studentMessage"), field(delivery, "content"),
    field(field(root, "suggestion"), "replacement"),
    ...(actions?.kind === "array" ? actions.items.map(action => field(action, "content")) : [])];
  const parts: string[] = [];
  for (const node of fields) {
    if (node?.kind !== "string" || !node.complete) continue;
    const text = node.value.trim();
    if (text && !parts.some(part => part.includes(text))) parts.push(text);
  }
  return parts.join("\n\n");
}

/** Only allowlisted student-facing JSON strings can reach the live answer. */
export function createCollaborationTextProjector(
  publish: (text: string) => void,
  options: { responseVersion?: 2; documentTypeField?: "kind" | "decision" } = {},
): {
  push: (delta: string) => void;
  reset: () => void;
} {
  let draft = "";
  let lastText = "";
  let bodyComplete = false;
  return {
    push(delta) {
      // Source files and changes can be much larger than the visible reply.
      // Once its blocks close, leave the remaining JSON to the final parser.
      if (bodyComplete) return;
      draft += delta;
      // Overlarge or prefixed non-JSON output is left to the existing final parser.
      if (draft.length > 512_000) return;
      let source = draft.trimStart();
      if (source.startsWith("`")) {
        const fence = source.match(/^```(?:json)?\s*\n/i);
        if (!fence) return;
        source = source.slice(fence[0].length);
      }
      if (!source.startsWith("{")) return;
      const root = readJsonPrefix(source);
      if (options.documentTypeField) {
        const type = field(root, options.documentTypeField);
        if (type?.kind !== "string" || !type.complete) return;
        const allowed = options.documentTypeField === "kind"
          ? ["discussion", "edit-suggestion"] : ["accepted", "clarify"];
        // A guidance response renders the separate quote and question fields
        // together in its receipt, so do not stream a different introduction.
        if (!allowed.includes(type.value)) { bodyComplete = true; return; }
      }
      const support = field(root, "support");
      const version = field(support, "responseVersion");
      const message = field(root, "message");
      if (options.responseVersion === 2 || (version?.kind === "other" && version.value === 2)) {
        if (message?.kind !== "string") return;
        const text = cleanProjectReplyText(message.value, { partial: !message.complete });
        if (text && text !== lastText) { lastText = text; publish(text); }
        if (message.complete) bodyComplete = true;
        return;
      }
      const blocks = field(support, "replyBlocks");
      const texts = blocks?.kind === "array" ? blocks.items.slice(0, 5).flatMap((block) => {
        const kind = field(block, "type");
        const content = field(block, "content");
        if (kind?.kind !== "string" || !kind.complete || !blockKinds.has(kind.value.trim()) || content?.kind !== "string") return [];
        const text = visibleText(content.value, 1_600)
          .replace(/^(?:观察|具体观察|可执行支架|下一步验证|现状分析|为什么|建议做法|下一步)\s*[：:]\s*/u, "");
        return text ? [text] : [];
      }) : [];
      // A top-level summary can precede detailed replyBlocks. Wait until the
      // object closes before choosing it so summaries never replace the answer.
      const text = texts.length ? texts.join("\n\n")
        : root?.complete && message?.kind === "string" ? visibleText(message.value, 1_800) : "";
      if (text && text !== lastText) { lastText = text; publish(text); }
      if ((texts.length && blocks?.complete) || root?.complete) bodyComplete = true;
    },
    reset() { draft = ""; lastText = ""; bodyComplete = false; publish(""); },
  };
}
