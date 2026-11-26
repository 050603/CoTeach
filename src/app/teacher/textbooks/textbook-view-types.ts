export type TextbookRevisionSummary = {
  id: string;
  version?: number;
  status?: string;
  error?: string | null;
  progress?: number | null;
  createdAt?: string;
  updatedAt?: string;
  format?: string;
  pageCount?: number | null;
  metadata?: Record<string, unknown> | null;
};

export type TextbookListItem = {
  id: string;
  title: string;
  author?: string | null;
  authors?: string | null;
  status?: string;
  archivedAt?: string | null;
  currentRevision?: TextbookRevisionSummary | null;
  createdAt?: string;
  updatedAt?: string;
};

export type TextbookSection = {
  id: string;
  parentId?: string | null;
  title: string;
  path?: string | string[] | null;
  level?: number;
  position?: number;
  order?: number;
};

export type TextbookRecommendation = {
  book: TextbookListItem;
  section?: Pick<TextbookSection, "id" | "title">;
};

export type TextbookRecommendations = {
  items: TextbookRecommendation[];
  related: boolean;
};

export type TextbookSourceBlock = {
  id: string;
  sectionId?: string | null;
  blockKey?: string;
  blockType?: string;
  position?: number;
  content: string;
  metadata?: Record<string, unknown> | null;
};

export type TextbookBlockLocation = Pick<TextbookSourceBlock, "id" | "blockKey" | "metadata">;

export type TextbookEvidence = {
  sourceBlockId: string;
  quoteStart?: number;
  quoteEnd?: number;
  quote?: string;
};

export type TextbookConcept = {
  id: string;
  kind?: string;
  origin?: string;
  sectionId?: string | null;
  name?: string;
  title?: string;
  explanation?: string | null;
  summary?: string | null;
  sourceExcerpt?: string | null;
  sourceBlockIds?: string[];
  aliases?: string[];
  evidence?: TextbookEvidence[];
};

export type TextbookRelation = {
  id?: string;
  sourceConceptId?: string;
  sourceId?: string;
  targetConceptId?: string;
  targetId?: string;
  relationType?: string;
  type?: string;
  origin?: string;
  inferred?: boolean;
  sourceBlockId?: string | null;
  confidence?: number | null;
};

export type TextbookExample = {
  id: string;
  conceptId?: string | null;
  conceptIds?: string[];
  title?: string | null;
  content?: string;
  description?: string;
  sourceExcerpt?: string | null;
  evidence?: TextbookEvidence[];
};

export type TextbookFigure = {
  id: string;
  sourceBlockId?: string | null;
  position?: number;
  width?: number | null;
  height?: number | null;
  conceptId?: string | null;
  conceptIds?: string[];
  sectionId?: string | null;
  caption?: string | null;
  alt?: string | null;
  url?: string | null;
  fileAssetId?: string | null;
  assetId?: string | null;
};

export type TextbookDetailPayload = {
  reader?: { figureCount: number; reviewCount: number; firstReviewBlock: TextbookBlockLocation | null; blockSections: Record<string, string> };
  textbook: TextbookListItem & { description?: string | null; revisions?: TextbookRevisionSummary[] };
  revision?: TextbookRevisionSummary | null;
  sections?: TextbookSection[];
  sourceBlocks?: TextbookSourceBlock[];
  concepts?: TextbookConcept[];
  relations?: TextbookRelation[];
  examples?: TextbookExample[];
  figures?: TextbookFigure[];
  source?: { url: string; format?: string; pageCount?: number | null } | null;
  canMaintain?: boolean;
  pages?: { pageNumber: number; status: string; diagnostics: string[] }[];
  job?: { id?: string; revisionId?: string; pageCount?: number | null; processedPages?: number | null; needsReviewCount?: number | null; status?: string; progress?: number | null; step?: string | null; message?: string | null; error?: string | null } | null;
};

/** Only measurements supplied by the parser; missing measurements stay unknown. */
export function textbookPageFacts(revision?: TextbookRevisionSummary | null) {
  const metadata = revision?.metadata;
  const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  return {
    pageCount: count(revision?.pageCount) ?? count(metadata?.pageCount),
    processedPages: count(metadata?.processedPages),
    needsReviewCount: count(metadata?.needsReviewCount),
    usableBlockCount: count(metadata?.usableBlockCount),
  };
}

export function textbookBlockPage(block: TextbookBlockLocation): number | null {
  const value = block.metadata?.pageNumber;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function textbookBlockBbox(block?: TextbookSourceBlock | null): { x: number; y: number; width: number; height: number } | null {
  const value = block?.metadata?.bbox;
  if (!value || typeof value !== "object") return null;
  const box = value as Record<string, unknown>;
  if (![box.x, box.y, box.width, box.height].every(v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1)) return null;
  const { x, y, width, height } = box as { x: number; y: number; width: number; height: number };
  return width > 0 && height > 0 && x + width <= 1.001 && y + height <= 1.001 ? { x, y, width, height } : null;
}
