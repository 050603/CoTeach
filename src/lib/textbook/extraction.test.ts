import { describe, expect, it } from "vitest";
import { extractTextbookKnowledge } from "./extraction";
import type { ParsedTextbookDocument } from "./types";

function documentFixture(level = 2): ParsedTextbookDocument {
  return { title: "教材", author: "", warnings: [], figures: [],
    sections: [{ key: "s", parentKey: null, title: "学习原理", path: "学习原理",
      kind: level === 1 ? "CHAPTER" : "SECTION", level, position: 0 }],
    blocks: [
      { key: "heading", sectionKey: "s", type: "HEADING", position: 0, content: "学习原理", metadata: {} },
      { key: "uncertain", sectionKey: "s", type: "PARAGRAPH", position: 1,
        content: "例如，疑难识别中的数字不是可靠证据。", metadata: { reviewStatus: "needs_review" } },
      { key: "accepted", sectionKey: "s", type: "PARAGRAPH", position: 2,
        content: "学习者主动形成认知结构。", metadata: { reviewStatus: "accepted" } },
      { key: "corrected", sectionKey: "s", type: "PARAGRAPH", position: 3,
        content: "例如，教师核对过的案例可以用于讲授。", metadata: { reviewStatus: "corrected" } },
    ] };
}

function hierarchyFixture(rootLevel = 1): ParsedTextbookDocument {
  const sections: ParsedTextbookDocument["sections"] = [
    { key: "chapter", parentKey: null, title: "系统原理", path: "系统原理", level: rootLevel, kind: "CHAPTER", position: 0 },
    { key: "topic", parentKey: "chapter", title: "核心机制", path: "系统原理 / 核心机制", level: rootLevel + 1, kind: "SECTION", position: 10 },
    { key: "first", parentKey: "topic", title: "基础定义", path: "系统原理 / 核心机制 / 基础定义", level: rootLevel + 2, kind: "SUBSECTION", position: 20 },
    { key: "second", parentKey: "topic", title: "应用方法", path: "系统原理 / 核心机制 / 应用方法", level: rootLevel + 2, kind: "SUBSECTION", position: 30 },
    { key: "empty", parentKey: "topic", title: "只有标题", path: "系统原理 / 核心机制 / 只有标题", level: rootLevel + 2, kind: "SUBSECTION", position: 40 },
  ];
  return { title: "合成多级教材", author: "", figures: [], warnings: [], sections: [...sections].reverse(),
    blocks: [...sections.map(section => ({ key: `heading-${section.key}`, sectionKey: section.key,
      type: "HEADING" as const, position: section.position, content: section.title, metadata: { reviewStatus: "accepted" } })),
    { key: "first-body", sectionKey: "first", type: "PARAGRAPH" as const, position: 21,
      content: "该定义保留明确的适用条件。", metadata: { reviewStatus: "accepted" } },
    { key: "uncertain-body", sectionKey: "first", type: "PARAGRAPH" as const, position: 22,
      content: "疑难识别不能成为任何层级的定义。", metadata: { reviewStatus: "needs_review" } },
    { key: "second-body", sectionKey: "second", type: "PARAGRAPH" as const, position: 31,
      content: "例如，先验证输入，再按照实际条件应用方法。", metadata: { reviewStatus: "corrected" } },
    { key: "empty-body", sectionKey: "empty", type: "PARAGRAPH" as const, position: 41,
      content: "   ", metadata: {} },
    ].reverse(),
  };
}

function crossPageDocument(): ParsedTextbookDocument {
  const document = documentFixture();
  const locations = [1, 2, 3].map(pageNumber => ({ pageNumber, bbox: { x: 0.1, y: 0.2, width: 0.8, height: 0.3 } }));
  const contents = ['例如，学生先分析', '数据，再根据', '条件解释结果。'];
  document.blocks = [document.blocks[0]!, ...contents.map((content, index) => ({
    key: `fragment-${index + 1}`, sectionKey: 's', type: 'PARAGRAPH' as const, position: index + 1, content,
    metadata: { ...locations[index], reviewStatus: 'accepted',
      continuation: { ...(index ? { previous: locations[index - 1] } : {}), ...(index < 2 ? { next: locations[index + 1] } : {}) },
      ...(index === 0 ? { raw: { text: contents.join('') } } : {}),
    },
  })),
  { key: 'second-unit', sectionKey: 's', type: 'PARAGRAPH', position: 4, content: '这是一条独立的后续解释。', metadata: {} },
  { key: 'third-unit', sectionKey: 's', type: 'PARAGRAPH', position: 5, content: '不应挤占前两条解释的位置。', metadata: {} }];
  return document;
}

describe("textbook structure evidence", () => {
  it('treats a confirmed multi-page paragraph as one explanation and one complete example without changing physical quotes', () => {
    const document = crossPageDocument();
    const before = structuredClone(document);
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts[0]).toMatchObject({
      explanation: '例如，学生先分析数据，再根据条件解释结果。\n这是一条独立的后续解释。',
      evidenceBlockKeys: ['fragment-1', 'fragment-2', 'fragment-3', 'second-unit'],
    });
    expect(knowledge.examples).toHaveLength(1);
    expect(knowledge.examples[0]).toMatchObject({ content: '例如，学生先分析数据，再根据条件解释结果。',
      sourceBlockKey: 'fragment-1', sourceBlockKeys: ['fragment-1', 'fragment-2', 'fragment-3'] });
    expect(document).toEqual(before);
    expect(document.blocks.find(block => block.key === 'fragment-1')?.content).toBe('例如，学生先分析');
  });

  it('keeps an unresolved continuation fragment out of both explanations and examples, including raw merged provider text', () => {
    const document = crossPageDocument();
    document.blocks.find(block => block.key === 'fragment-2')!.metadata.reviewStatus = 'needs_review';
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts[0]?.evidenceBlockKeys).not.toContain('fragment-2');
    expect(knowledge.concepts[0]?.explanation).not.toContain('数据，再根据');
    expect(knowledge.examples[0]).toMatchObject({ content: '例如，学生先分析', sourceBlockKeys: ['fragment-1'] });
  });

  it("uses clean source blocks for explanations, examples and original figures while retaining the UI document", () => {
    const document = documentFixture();
    document.figures = [{ key: "dubious-figure", sectionKey: "s", sourceBlockKey: "uncertain",
      relationshipId: "image", archivePath: "page.png", originalName: "page.png", mimeType: "image/png",
      bytes: new Uint8Array(), caption: "疑难图注", position: 0, width: 100, height: 100 }];
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts[0]?.evidenceBlockKeys).toEqual(["accepted", "corrected"]);
    expect(knowledge.concepts[0]?.explanation).not.toContain("疑难");
    expect(knowledge.examples.map((example) => example.sourceBlockKey)).toEqual(["corrected"]);
    expect(knowledge.conceptFigureKeys).toEqual([]);
    expect(document.blocks).toHaveLength(4);
    expect(document.blocks[1]?.content).toContain("疑难");
  });

  it("extracts an actual top-level PDF chapter without inventing a deeper heading", () => {
    const document = documentFixture(1);
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts).toHaveLength(1);
    expect(knowledge.concepts[0]).toMatchObject({ name: "学习原理", sectionKey: "s" });
    expect(document.sections[0]?.level).toBe(1);
  });

  it("does not create an unsupported concept from an unreviewed heading or empty evidence", () => {
    const document = documentFixture();
    document.blocks[0]!.metadata = { reviewStatus: "needs_review" };
    expect(extractTextbookKnowledge(document).concepts).toEqual([]);
    document.blocks = [];
    expect(extractTextbookKnowledge(document).concepts).toEqual([]);
  });

  it.each([0, 1])("keeps real heading-only ancestors and their hierarchy across source heading levels (root=%s)", rootLevel => {
    const document = hierarchyFixture(rootLevel);
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts.map(concept => concept.sectionKey)).toEqual(["chapter", "topic", "first", "second"]);
    expect(knowledge.concepts.find(concept => concept.sectionKey === "chapter"))
      .toMatchObject({ name: "系统原理", explanation: "系统原理", evidenceBlockKeys: ["heading-chapter"] });
    expect(knowledge.concepts.find(concept => concept.sectionKey === "topic"))
      .toMatchObject({ explanation: "核心机制", evidenceBlockKeys: ["heading-topic"] });
    expect(knowledge.relations.filter(relation => relation.relationType === "PARENT_OF")
      .map(relation => [relation.sourceConceptKey, relation.targetConceptKey])).toEqual([
      ["concept-chapter", "concept-topic"], ["concept-topic", "concept-first"], ["concept-topic", "concept-second"],
    ]);
    // PRECEDES is the author's sibling order; it does not imply that one
    // sibling causes, requires, or defines the other.
    expect(knowledge.relations.filter(relation => relation.relationType === "PRECEDES")
      .map(relation => [relation.sourceConceptKey, relation.targetConceptKey])).toEqual([["concept-first", "concept-second"]]);
    for (const concept of knowledge.concepts) for (const key of concept.evidenceBlockKeys) {
      const source = document.blocks.find(block => block.key === key)!;
      expect(source.sectionKey).toBe(concept.sectionKey);
      expect(source.metadata.reviewStatus).not.toBe("needs_review");
    }
    expect(JSON.stringify(knowledge)).not.toContain("疑难识别");
  });

  it("prefers a parent's own body definition over its navigation title or child prose", () => {
    const document = hierarchyFixture();
    document.blocks.push({ key: "topic-definition", sectionKey: "topic", type: "PARAGRAPH", position: 11,
      content: "核心机制必须同时满足两个条件。", metadata: { reviewStatus: "accepted" } });
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts.find(concept => concept.sectionKey === "topic"))
      .toMatchObject({ explanation: "核心机制必须同时满足两个条件。", evidenceBlockKeys: ["topic-definition"] });
    expect(knowledge.concepts.find(concept => concept.sectionKey === "first")?.evidenceBlockKeys).toEqual(["first-body"]);
  });

  it("does not invent parent concepts when descendants have only unresolved or explicitly ineligible evidence", () => {
    const document = hierarchyFixture();
    document.blocks.find(block => block.key === "first-body")!.metadata = { reviewStatus: "needs_review" };
    document.blocks.find(block => block.key === "second-body")!.metadata = { reviewStatus: "corrected", evidenceEligible: false };
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts).toEqual([]);
    expect(knowledge.relations).toEqual([]);
    expect(knowledge.examples).toEqual([]);
  });

  it("excludes an unreviewed actual parent title without discarding trusted children", () => {
    const document = hierarchyFixture();
    document.blocks.find(block => block.key === "heading-chapter")!.metadata = { reviewStatus: "needs_review" };
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts.map(concept => concept.sectionKey)).toEqual(["topic", "first", "second"]);
    expect(knowledge.relations.some(relation => relation.sourceConceptKey === "concept-chapter"
      || relation.targetConceptKey === "concept-chapter")).toBe(false);
    expect(knowledge.concepts.find(concept => concept.sectionKey === "topic")?.evidenceBlockKeys).toEqual(["heading-topic"]);
  });

  it("does not let an unresolved heading later in a chapter erase that chapter's trusted parent concept", () => {
    const document = hierarchyFixture();
    document.blocks.push({ key: "unresolved-subheading", sectionKey: "chapter", type: "HEADING", position: 5,
      content: "疑难侧标题", metadata: { reviewStatus: "needs_review" } });
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts.find(concept => concept.sectionKey === "chapter")?.evidenceBlockKeys).toEqual(["heading-chapter"]);
    expect(JSON.stringify(knowledge)).not.toContain("疑难侧标题");
  });

  it("bounds malformed cyclic ancestry without manufacturing hierarchical relations or hanging example and figure extraction", () => {
    const document = hierarchyFixture();
    document.sections.find(section => section.key === "chapter")!.parentKey = "topic";
    document.blocks.push({ key: "chapter-body", sectionKey: "chapter", type: "PARAGRAPH", position: 1,
      content: "章内独立可用的原文。", metadata: {} });
    document.figures.push({ key: "unassigned-image", sectionKey: "empty", sourceBlockKey: null, relationshipId: "image",
      archivePath: "figure.png", originalName: "figure.png", mimeType: "image/png", bytes: new Uint8Array(),
      caption: "可用图片", position: 0, width: null, height: null });
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts.map(concept => concept.sectionKey)).toEqual(["chapter", "first", "second"]);
    expect(knowledge.relations).toEqual([]);
    expect(knowledge.examples[0]?.conceptKeys).toEqual(["concept-second"]);
    expect(knowledge.conceptFigureKeys).toEqual([]);
  });

  it("does not turn a malformed self-parent link into a self-relation", () => {
    const document = documentFixture();
    document.sections[0]!.parentKey = "s";
    const knowledge = extractTextbookKnowledge(document);
    expect(knowledge.concepts).toHaveLength(1);
    expect(knowledge.relations).toEqual([]);
    expect(knowledge.examples[0]?.conceptKeys).toEqual(["concept-s"]);
  });
});
