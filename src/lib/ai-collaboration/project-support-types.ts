export type ProjectSupportSource = {
  id: string;
  type: "textbook" | "web" | "lecture" | "rubric";
  title: string;
  locator?: string;
  excerpt: string;
  url?: string;
  revisionId?: string;
  sourceBlockId?: string;
  classroomId?: string;
  sceneId?: string;
  sectionId?: string;
  fingerprint?: string;
  templateVersionId?: string;
};

export type ProjectReplyBlock = {
  type: "answer" | "analysis" | "reason" | "suggestion" | "next-step";
  content: string;
  sourceIds: string[];
};

export type ProjectSupportDetails = {
  responseVersion?: 2;
  sources: ProjectSupportSource[];
  /** Read-only compatibility with replies saved before response version 2. */
  replyBlocks?: ProjectReplyBlock[];
  knowledgePointIds: string[];
  knowledgePoints: Array<{ id: string; label: string }>;
  nextStep?: string;
  nextAction?: string;
  /** Written by deterministic server validation, never accepted from model output. */
  operationError?: string;
  retrievalStatus:
    | "not-needed"
    | "textbook-supported"
    | "web-supplemented"
    | "unavailable";
  retrievalNote?: string;
};

export type ProjectMemoryKind =
  | "project-goal"
  | "student-decision"
  | "attempt-result"
  | "open-question";

export type ProjectMemoryEntry = {
  id: string;
  kind: ProjectMemoryKind;
  content: string;
  rationale?: string;
  stageKey: string;
  sourceMessageIds: string[];
  createdAt: string;
  updatedAt: string;
};

export type ProjectMemoryCandidate = {
  kind: ProjectMemoryKind;
  content: string;
  rationale?: string;
};

const memoryKinds = new Set<ProjectMemoryKind>([
  "project-goal",
  "student-decision",
  "attempt-result",
  "open-question",
]);
const replyBlockKinds = new Set<ProjectReplyBlock["type"]>([
  "answer", "analysis", "reason", "suggestion", "next-step",
]);

export const MAX_PROJECT_REPLY_LENGTH = 12_000;

const internalSourcePrefixes = ["textbook", "web", "lecture", "rubric"];
const partialSourcePrefix = new RegExp(`(?<![\\w:-])(?:${internalSourcePrefixes.flatMap((prefix) =>
  Array.from({ length: prefix.length }, (_, index) => prefix.slice(0, index + 1))).sort((left, right) => right.length - left.length).join("|")}):?$`, "u");

/** Source identifiers belong in support metadata; preserve literal code examples. */
export function cleanProjectReplyText(value: string, { partial = false, maxLength = MAX_PROJECT_REPLY_LENGTH }: { partial?: boolean; maxLength?: number } = {}): string {
  const parts = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$))/g);
  return parts.map((part, index) => {
    if (index % 2) return part;
    const cleaned = part.replace(/(?<![\w:-])\[?(?:textbook|web|lecture|rubric):[^\s，。；！？、（）【】\]>"'`]*\]?/gu, "");
    return partial && index === parts.length - 1 ? cleaned.replace(partialSourcePrefix, "") : cleaned;
  }).join("").trim().slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
}

function clean(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, maxLength)
    : "";
}

export function normalizeProjectSupportOutput(
  value: unknown,
  sources: ProjectSupportSource[],
  retrieval: Pick<ProjectSupportDetails, "retrievalStatus" | "retrievalNote">,
  knowledgePointLabels: Record<string, string> = {},
): { details: ProjectSupportDetails; memoryCandidates: ProjectMemoryCandidate[] } {
  const record = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const isNaturalReply = record.responseVersion === 2;
  const requestedKnowledgePointIds = Array.isArray(record.knowledgePointIds)
    ? [...new Set(record.knowledgePointIds
      .filter((item): item is string => typeof item === "string")
      .map((item) => clean(item, 120))
      .filter(Boolean))].slice(0, 6)
    : [];
  const knowledgePointIds = requestedKnowledgePointIds.filter((id) => id in knowledgePointLabels);
  const availableSources = new Map(sources.map((source) => [source.id, source]));
  const requestedSourceIds = (value: unknown): string[] => Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && availableSources.has(id))
    : [];
  const replyBlocks: ProjectReplyBlock[] = !isNaturalReply && Array.isArray(record.replyBlocks)
    ? record.replyBlocks.slice(0, 5).flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const block = item as Record<string, unknown>;
      const type = clean(block.type, 32) as ProjectReplyBlock["type"];
      const content = clean(block.content, 1_600)
        .replace(/^(?:观察|具体观察|可执行支架|下一步验证|现状分析|为什么|建议做法|下一步)\s*[：:]\s*/u, "");
      if (!replyBlockKinds.has(type) || !content) return [];
      return [{ type, content, sourceIds: [...new Set(requestedSourceIds(block.sourceIds))].slice(0, 5) }];
    })
    : [];
  const usedSourceIds = [...new Set([
    ...requestedSourceIds(record.sourceIds),
    ...replyBlocks.flatMap((block) => block.sourceIds),
  ])].slice(0, 5);
  const memoryCandidates = Array.isArray(record.memoryUpdates)
    ? record.memoryUpdates.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const candidate = item as Record<string, unknown>;
      const kind = clean(candidate.kind, 40) as ProjectMemoryKind;
      const content = clean(candidate.content, 500);
      if (!memoryKinds.has(kind) || !content) return [];
      return [{
        kind,
        content,
        rationale: clean(candidate.rationale, 300) || undefined,
      } satisfies ProjectMemoryCandidate];
    }).slice(0, 2)
    : [];
  return {
    details: {
      ...(isNaturalReply ? { responseVersion: 2 } : {}),
      sources: usedSourceIds.flatMap((id) => availableSources.get(id) ?? []),
      ...(replyBlocks.length ? { replyBlocks } : {}),
      knowledgePointIds,
      knowledgePoints: knowledgePointIds.map((id) => ({ id, label: knowledgePointLabels[id] ?? id })),
      nextStep: isNaturalReply || replyBlocks.some((block) => block.type === "next-step")
        ? undefined
        : clean(record.nextStep, 400) || undefined,
      ...(isNaturalReply ? { nextAction: cleanProjectReplyText(clean(record.nextAction, 400))
        .replace(/^(?:可以先做|下一步验证|下一步)\s*[：:]\s*/u, "") || undefined } : {}),
      retrievalStatus: retrieval.retrievalStatus,
      retrievalNote: retrieval.retrievalNote,
    },
    memoryCandidates,
  };
}

export function projectSupportJsonInstruction(responseStyle: "default" | "concise-document" = "default", classificationFirst?: "kind" | "decision"): string {
  return [
    (classificationFirst ? `先输出 ${classificationFirst}，紧接着输出顶层 message` : "先输出顶层 message") + "，作为完整且唯一的学生可见正文；响应 JSON 还必须包含 support 字段：",
    '{"responseVersion":2,"sourceIds":["本轮实际使用的服务端来源 ID"],"knowledgePointIds":["本轮实际关联的知识点 ID"],"nextAction":"仅在确有必要时给一个简短、具体的行动建议；否则为空","memoryUpdates":[{"kind":"project-goal|student-decision|attempt-result|open-question","content":"从学生本轮原话连续摘取、下次仍有用的事实","rationale":"保留原因"}]}',
    responseStyle === "concise-document"
      ? "普通问题默认用一小段自然回答；学生要求详细解释、完整示范或检查全文时充分展开。复杂内容按实际需要使用 Markdown 列表、对比或代码。"
      : "直接回答学生的问题，简单问题用一小段自然语言；复杂问题按内容需要使用 Markdown 列表、对比或代码。",
    "不生成 replyBlocks 或 nextStep，不套用现状、原因、建议、下一步等固定栏目。普通概念问答、简单确认、已完成的辅助工作不附行动建议；正文已包含做法、检查点、验证方法或步骤时 nextAction 留空，换一种说法复述也算重复。只有正文尚未说明、且学生确需推进或排查的一个具体动作才放 nextAction；不要为填字段另外追加测试次数、新任务或确认操作。",
    "来源 ID 只填在 support.sourceIds 中，且必须由本轮服务端提供并实际使用；正文不要出现 textbook:、lecture:、rubric: 或 web: 等内部 ID。可引用教材、讲授片段或已公布评价要求；没有依据时不编造出处，返回空 sourceIds。",
    "memoryUpdates 最多 2 条。AI 自己提出的建议、推测和未被学生采纳的方案不得写成学生决定；没有可靠新信息时返回空数组。",
  ].join("\n");
}
