'use client';

import * as React from 'react';
import { KEYS, NodeApi, PathApi, PointApi, RangeApi, TextApi, type TElement, type TRange, type TText, type TSuggestionText, type Value } from 'platejs';
import { Plate, usePlateEditor } from 'platejs/react';
import { withAIBatch } from '@platejs/ai';
import {
  AIChatPlugin,
  acceptAISuggestions,
  applyAISuggestions,
  rejectAISuggestions,
} from '@platejs/ai/react';
import { getCommentKey } from '@platejs/comment';
import { BlockSelectionPlugin } from '@platejs/selection/react';
import { getSuggestionProps, getTransientSuggestionKey } from '@platejs/suggestion';
import { deserializeMd } from '@platejs/markdown';

import { EditorKit } from '@/components/editor/editor-kit';
import {
  OpenPblEditorProvider,
  type OpenPblEditorAiContext,
  type EditorAiMemberControls,
} from '@/components/editor/openpbl-editor-context';
import { aiChatPlugin } from '@/components/editor/plugins/ai-kit';
import {
  type AiPendingCommentSuggestion,
  discussionPlugin,
  type TDiscussion,
} from '@/components/editor/plugins/discussion-kit';
import { suggestionPlugin } from '@/components/editor/plugins/suggestion-kit';
import { Editor, EditorContainer } from '@/components/ui/editor';
import { SuggestionLineBreak } from '@/components/ui/suggestion-node';
import { TooltipProvider } from '@/components/ui/tooltip';
import type {
  DocumentAiCommentThread,
  DocumentBlockCandidate,
} from '@/lib/ai-collaboration/document-comment-types';
import { documentAiCommentStatus } from '@/lib/ai-collaboration/document-comment-types';
import { documentAiCommentBlockCandidates } from '@/lib/block-discussion-index';
import { captureDocumentPasteUndo, type DocumentPasteUndo } from '@/lib/browser/document-paste-undo';
import { DOCUMENT_BLOCK_ID_ATTRIBUTE, indexDocumentComments, isDocumentBlockId, resolveDocumentCommentAnchor, withoutDocumentBlockIds } from '@/lib/ai-collaboration/document-comment-anchor';
import type { DelegatedWorkDocumentAction } from '@/lib/ai-collaboration/document-policy';
import { rebaseDocumentActions } from '@/lib/ai-collaboration/document-edit-anchor';
import { resolveDocumentTextTarget } from '@/lib/ai-collaboration/document-target';
import { normalizeMonitorText } from '@/lib/project-practice/content-monitor-text';

const TABLE_STRUCTURE_TYPES = new Set(['table', 'tr', 'td', 'th']);
// The shared suggestion wrapper is a div inside a block's children. Table
// structure cannot contain that wrapper; its visible marks belong inside cells.
// Configure only this document editor, leaving other editor surfaces unchanged.
const documentSuggestionPlugin = suggestionPlugin.configure({
  render: {
    belowNodes: props => TABLE_STRUCTURE_TYPES.has(props.element.type)
      ? undefined : SuggestionLineBreak(props),
  },
});
const documentEditorKit = EditorKit.map(plugin => plugin.key === suggestionPlugin.key ? documentSuggestionPlugin : plugin);

export type PlateSelectionPoint = { path: number[]; offset: number };

export type PlateDocumentSelection = {
  anchor: PlateSelectionPoint;
  focus: PlateSelectionPoint;
  text: string;
  rect?: { left: number; top: number };
};

/** Observes browser pastes only; editor/AI transforms never emit this event. */
export type PlateDocumentPaste = {
  text: string;
  beforeText: string;
  blockId?: string;
  internalTransfer?: boolean;
  /** Captured from Plate nodes after the native paste has actually applied. */
  documentText?: string;
  undo?: DocumentPasteUndo;
};

export type PlateAiPreviewResult = {
  ok: boolean;
  reason?: string;
  beforeHtml?: string;
  afterHtml?: string;
  presentation?: 'inline' | 'blocks';
};

export type PlateDocumentEditorHandle = {
  getBlockCandidates: () => DocumentBlockCandidate[];
  rebaseDocumentActions: (actions: DelegatedWorkDocumentAction[], snapshotBlocks: DocumentBlockCandidate[]) => DelegatedWorkDocumentAction[] | null;
  getReviewBaseHtml: () => string | undefined;
  rebaseDocumentSelection: (selection: PlateDocumentSelection, snapshotBlocks: DocumentBlockCandidate[]) => PlateDocumentSelection | null;
  resolveCommentSelection: (input: {
    blockId?: string;
    anchorVersion?: 1;
    blockIndex: number;
    expectedBlockText: string;
    targetText: string;
  }) => PlateDocumentSelection | null;
  replaceRange: (input: PlateDocumentSelection & { replacement: string }) => {
    ok: boolean;
    reason?: string;
    beforeHtml?: string;
    afterHtml?: string;
  };
  insertAtCursor: (text: string) => {
    ok: boolean;
    reason?: string;
    beforeHtml?: string;
    afterHtml?: string;
  };
  applyDelegatedWorkPlan: (actions: DelegatedWorkDocumentAction[]) => {
    ok: boolean;
    reason?: string;
    beforeHtml?: string;
    afterHtml?: string;
  };
  previewDelegatedWorkPlan: (actions: DelegatedWorkDocumentAction[]) => PlateAiPreviewResult;
  previewAiSuggestion: (input:
    | ({ operation: 'replace'; replacement: string } & PlateDocumentSelection)
    | { operation: 'insert'; replacement: string }
  ) => PlateAiPreviewResult;
  resolveAiSuggestion: (decision: 'accepted' | 'rejected') => PlateAiPreviewResult;
  focus: () => void;
};

type PlateDocumentEditorProps = {
  value: string;
  onChange: (html: string) => void;
  aiContext?: OpenPblEditorAiContext;
  appliedAiEdit?: {
    title: string;
    onUndo: () => void;
  };
  aiCommentThreads?: DocumentAiCommentThread[];
  pendingAiCommentSuggestion?: AiPendingCommentSuggestion;
  onSelectionChange?: (selection: PlateDocumentSelection | null) => void;
  onDocumentPaste?: (paste: PlateDocumentPaste) => void;
  onOpenAiMember?: () => void;
  onDiscussSelection?: (selection: PlateDocumentSelection | null) => void;
  aiMemberControls?: EditorAiMemberControls;
  containedWorkspace?: boolean;
  onAiCommentRead?: (input: { threadId: string }) => Promise<void>;
  onAiCommentReply?: (input: { threadId: string; message: string }) => Promise<void>;
  onAiCommentStatusChange?: (input: { threadId: string; status: 'open' | 'resolved' | 'deferred' | 'not-applicable' }) => Promise<void>;
  onAiSuggestionDecision?: (decision: 'accepted' | 'rejected') => void;
  placeholder?: string;
  minHeight?: number;
  stickyToolbarTop?: number;
  onImageUpload?: (file: File) => Promise<string>;
  /** Human-readable name of the editable proxy shown in status/error copy. */
  workspaceLabel?: string;
};

const EMPTY_VALUE: Value = [{ type: 'p', children: [{ text: '' }] }];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^(https?:|mailto:|\/)/i.test(trimmed) ? escapeHtml(trimmed) : '';
}

function serializeText(node: TText & Record<string, unknown>): string {
  let html = escapeHtml(node.text).replace(/\n/g, '<br>');
  if (node.code) html = `<code>${html}</code>`;
  if (node.bold) html = `<strong>${html}</strong>`;
  if (node.italic) html = `<em>${html}</em>`;
  if (node.underline) html = `<u>${html}</u>`;
  if (node.strikethrough) html = `<s>${html}</s>`;
  if (node.highlight) html = `<mark>${html}</mark>`;
  if (node.superscript) html = `<sup>${html}</sup>`;
  if (node.subscript) html = `<sub>${html}</sub>`;

  const styles = [
    typeof node.fontSize === 'string' ? `font-size:${escapeHtml(node.fontSize)}` : '',
    typeof node.color === 'string' ? `color:${escapeHtml(node.color)}` : '',
    typeof node.backgroundColor === 'string'
      ? `background-color:${escapeHtml(node.backgroundColor)}`
      : '',
    typeof node.fontFamily === 'string'
      ? `font-family:${escapeHtml(node.fontFamily)}`
      : '',
  ]
    .filter(Boolean)
    .join(';');

  return styles ? `<span style="${styles}">${html}</span>` : html;
}

function serializeChildren(nodes: (Value[number] | TText)[]): string {
  const parts: string[] = [];
  let pending: (TText & Record<string, unknown>) | undefined;
  let pendingFormat: string | undefined;
  const flush = () => {
    if (pending) parts.push(serializeText(pending));
    pending = undefined;
  };

  for (const node of nodes) {
    if (TextApi.isText(node)) {
      // Comment marks split Slate leaves without changing saved formatting.
      // Compare the actual serialized formats, keeping editor nodes untouched.
      const format = serializeText({ ...node, text: '' });
      if (pending && format === pendingFormat) {
        pending.text += node.text;
      } else {
        flush();
        pending = { ...node };
        pendingFormat = format;
      }
    } else {
      flush();
      parts.push(serializeNode(node));
    }
  }
  flush();
  return parts.join('');
}

function serializeNode(node: Value[number] | TText): string {
  const html = serializeNodeContent(node);
  if (TextApi.isText(node) || !isDocumentBlockId(node.id)) return html;
  const tag = (node as TElement).type === 'img' ? /<img\b/ : /^<(?:p|h[1-6]|blockquote|table|tr|td|th|pre|hr)\b/;
  return html.replace(tag, (opening) => `${opening} ${DOCUMENT_BLOCK_ID_ATTRIBUTE}="${node.id}"`);
}

function serializeNodeContent(node: Value[number] | TText): string {
  if ('text' in node) {
    return serializeText(node as TText & Record<string, unknown>);
  }

  const element = node as TElement & Record<string, unknown>;
  const children = serializeChildren(element.children);
  const styles = [
    typeof element.align === 'string' ? `text-align:${escapeHtml(element.align)}` : '',
    typeof element.lineHeight === 'number' || typeof element.lineHeight === 'string'
      ? `line-height:${escapeHtml(String(element.lineHeight))}`
      : '',
    typeof element.indent === 'number' && element.indent > 0
      ? `margin-left:${element.indent * 24}px`
      : '',
  ]
    .filter(Boolean)
    .join(';');
  const style = styles ? ` style="${styles}"` : '';

  switch (element.type) {
    case 'h1': return `<h1${style}>${children}</h1>`;
    case 'h2': return `<h2${style}>${children}</h2>`;
    case 'h3': return `<h3${style}>${children}</h3>`;
    case 'h4': return `<h4${style}>${children}</h4>`;
    case 'h5': return `<h5${style}>${children}</h5>`;
    case 'h6': return `<h6${style}>${children}</h6>`;
    case 'blockquote': return `<blockquote${style}>${children}</blockquote>`;
    case 'a': {
      const href = safeUrl(element.url);
      return href ? `<a href="${href}" target="_blank" rel="noreferrer">${children}</a>` : children;
    }
    case 'img': {
      const src = safeUrl(element.url);
      return src ? `<figure><img src="${src}" alt="项目文档图片"></figure>` : '';
    }
    case 'table': return `<table><tbody>${children}</tbody></table>`;
    case 'tr': return `<tr>${children}</tr>`;
    case 'td': return `<td>${children}</td>`;
    case 'th': return `<th>${children}</th>`;
    case 'code_block': return `<pre><code>${children}</code></pre>`;
    case 'code_line': return `${children}\n`;
    case 'hr': return '<hr>';
    default: {
      const listType = typeof element.listStyleType === 'string' ? element.listStyleType : '';
      if (listType) return `<p${style} data-list-style="${escapeHtml(listType)}">${children}</p>`;
      return `<p${style}>${children}</p>`;
    }
  }
}

export function serializePlateDocument(value: Value): string {
  return serializeChildren(value);
}

export function hasTransientPlateSuggestion(value: Value): boolean {
  const transientKey = getTransientSuggestionKey();

  const visit = (node: Value[number] | TText): boolean => {
    const record = node as (Value[number] | TText) & Record<string, unknown>;
    if (record[transientKey]) return true;
    if (!('children' in record) || !Array.isArray(record.children)) return false;
    return record.children.some((child) => visit(child as Value[number] | TText));
  };

  return value.some((node) => visit(node));
}

export function insertTransientPlateSuggestion(
  editor: Parameters<typeof deserializeMd>[0],
  markdown: string,
): void {
  const suggestionId = `ai-task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const transientKey = getTransientSuggestionKey();
  const markNode = (node: Value[number] | TText): Value[number] | TText => {
    if ('text' in node) {
      return {
        ...node,
        ...getSuggestionProps(editor, node, { id: suggestionId, transient: true }),
      } as TText;
    }

    return {
      ...node,
      ...getSuggestionProps(editor, node, { id: suggestionId, transient: true }),
      [transientKey]: true,
      children: node.children.map((child) => markNode(child as Value[number] | TText)),
    } as Value[number];
  };

  const nodes = deserializeMd(editor, markdown).map((node) => markNode(node)) as Value;
  editor.tf.insertFragment(nodes);
}

type PlanTextBlock = { path: number[]; from: number; to: number; text: string };

// Slice text leaves rather than flattening them: unrelated marks, links and text
// on either side of a sentence remain part of the original document.
function slicePlanInline(children: TElement['children'], from: number, to: number): TElement['children'] {
  let offset = 0;
  return children.flatMap(child => {
    const length = NodeApi.string(child).length;
    const start = Math.max(0, from - offset);
    const end = Math.min(length, to - offset);
    offset += length;
    if (start >= end) return [];
    if (start === 0 && end === length) return [child];
    return [TextApi.isText(child)
      ? { ...child, text: child.text.slice(start, end) }
      : { ...child, children: slicePlanInline(child.children, start, end) }];
  });
}

// Resolve every action against one snapshot before changing anything. The text
// projection includes nested paragraphs/cells, separated exactly like the HTML
// adapter on the server; offsets always refer to real leaves, never a table's
// concatenated top-level string.
function planDelegatedDocumentValue(
  editor: Parameters<typeof deserializeMd>[0],
  beforeValue: Value,
  actions: DelegatedWorkDocumentAction[],
  workspaceNoun: string,
): Value {
  let text = '';
  const blocks: PlanTextBlock[] = [];
  const containers: Array<PlanTextBlock & { type: string }> = [];
  const visit = (node: TElement['children'][number], path: number[]) => {
    if (TextApi.isText(node)) return;
    const firstBlock = blocks.length;
    const hasBlocks = node.children.some(child => !TextApi.isText(child) && !editor.api.isInline(child));
    if (hasBlocks) node.children.forEach((child, index) => visit(child, [...path, index]));
    else {
      if (blocks.length) text += '\n';
      const blockText = NodeApi.string(node);
      const from = text.length;
      text += blockText;
      blocks.push({ path, from, to: text.length, text: blockText });
    }
    if (blocks.length > firstBlock && ['tr', 'td', 'th'].includes(String(node.type))) {
      const from = blocks[firstBlock].from;
      const to = blocks[blocks.length - 1].to;
      containers.push({ path, from, to, text: text.slice(from, to), type: String(node.type) });
    }
  };
  beforeValue.forEach((node, index) => visit(node, [index]));
  const equalText = (left: string, right: string) =>
    resolveDocumentTextTarget(left, right).ok && resolveDocumentTextTarget(right, left).ok;
  const plans = actions.filter(action => action.operation !== 'none').map((action, order) => {
    const nodes = action.content ? deserializeMd(editor, action.content) : [];
    if (action.operation !== 'delete' && !nodes.length) {
      throw new Error('AI 计划中有一项操作缺少可写入的内容。');
    }
    if (action.operation === 'append') return { action, nodes, order, from: text.length + 1, to: text.length + 1, selected: [] as PlanTextBlock[], container: undefined };
    let section = text, offset = 0;
    if (action.anchorBlockId) {
      const indices = (id: string) => beforeValue.flatMap((node, i) => node.id === id ? [i] : []);
      const first = indices(action.anchorBlockId), last = indices(action.anchorEndBlockId ?? action.anchorBlockId);
      if (first.length !== 1 || last.length !== 1 || first[0] > last[0]) throw new Error('原来的段落已移动或删除，无法确认修改位置。');
      const scoped = blocks.filter(block => block.path[0] >= first[0] && block.path[0] <= last[0]);
      if (!scoped.length) throw new Error('原来的段落没有可定位的文字。');
      offset = scoped[0].from;
      section = text.slice(offset, scoped[scoped.length - 1].to);
    }
    const match = resolveDocumentTextTarget(section, action.targetText);
    if (!match.ok) throw new Error(match.reason === 'ambiguous'
      ? `${workspaceNoun}中存在多个相同的目标位置：“${action.targetText.slice(0, 80)}”`
      : `AI 计划定位的文字已经发生变化：“${action.targetText.slice(0, 80)}”`);
    match.from += offset;
    match.to += offset;
    const selected = blocks.filter(block => block.from < match.to && block.to > match.from);
    const container = containers.find(item => item.from <= match.from && item.to >= match.to && equalText(item.text, match.text));
    return { action, nodes, order, from: match.from, to: match.to, selected, container };
  });
  const targeted = plans.filter(plan => plan.action.operation !== 'append');
  for (let index = 0; index < targeted.length; index++) {
    if (targeted.slice(index + 1).some(other => targeted[index].from < other.to && other.from < targeted[index].to)) {
      throw new Error('AI 计划中的修改范围互相重叠，请合并这些修改后重试。');
    }
  }
  let next = [...beforeValue];
  const getNode = (path: number[]): TElement => {
    let children: TElement['children'] = next;
    let node: TElement['children'][number] = next[path[0]];
    for (const index of path) {
      node = children[index];
      children = (node as TElement).children;
    }
    return node as TElement;
  };
  const splice = (path: number[], count: number, nodes: Value) => {
    const update = (children: TElement['children'], depth: number): TElement['children'] => {
      const result = [...children];
      const index = path[depth];
      if (depth === path.length - 1) result.splice(index, count, ...nodes);
      else {
        const node = children[index] as TElement;
        result[index] = { ...node, children: update(node.children, depth + 1) };
      }
      return result;
    };
    next = update(next, 0) as Value;
  };
  // Later offsets first keep paths/leaf offsets stable for multiple independent
  // changes in a paragraph, a cell, or neighboring rows.
  const applicationOffset = (plan: typeof targeted[number]) => plan.action.operation === 'insert-before'
    ? (plan.container?.from ?? plan.selected[0]?.from ?? plan.from) - 0.5
    : plan.action.operation === 'insert-after'
      ? (plan.container?.to ?? plan.selected.at(-1)?.to ?? plan.to) + 0.5 : plan.from;
  for (const plan of [...targeted].sort((a, b) => applicationOffset(b) - applicationOffset(a))) {
    const { action, selected, container, nodes } = plan;
    if (container?.type === 'tr') {
      const row = getNode(container.path);
      if (action.operation === 'delete') { splice(container.path, 1, []); continue; }
      const inserting = action.operation !== 'replace';
      const markdownTable = nodes.length === 1 && nodes[0].type === 'table' ? nodes[0] : undefined;
      let rows: TElement['children'][][] = [];
      if (markdownTable) {
        const table = getNode(container.path.slice(0, -1));
        const header = table.children[0] as TElement;
        let sourceRows = markdownTable.children as TElement[];
        if (sourceRows.length > 1) {
          if (!inserting || sourceRows[0].children.length !== header.children.length
            || !header.children.every((cell, index) => equalText(NodeApi.string(cell), NodeApi.string(sourceRows[0].children[index])))) {
            throw new Error('续接表格时，需要沿用原表的列名和列数。');
          }
          sourceRows = sourceRows.slice(1);
        }
        rows = sourceRows.map(item => item.children.map(cell => (cell as TElement).children));
      } else {
        const lines = action.content.trim().split(/\r?\n/);
        if (lines.length === row.children.length) rows = [lines.map(line => deserializeMd(editor, line))];
      }
      if (!rows.length || rows.some(cells => cells.length !== row.children.length || cells.some(children => !children.length))) {
        throw new Error('表格行的修改需要与原有单元格一一对应，请按单元格提供内容。');
      }
      const replacementRows: TElement[] = rows.map(cells => ({
        ...(inserting ? { type: 'tr' } : row),
        children: row.children.map((cell, index) => {
          if (inserting) return { type: 'td', children: cells[index] };
          return equalText(NodeApi.string(cell), cells[index].map(child => NodeApi.string(child)).join('\n'))
            ? cell : { ...cell, children: cells[index] };
        }),
      }));
      const path = [...container.path];
      if (action.operation === 'insert-after') path[path.length - 1]++;
      splice(path, inserting ? 0 : 1, replacementRows);
      continue;
    }
    // A paragraph followed by a template table can be one complete replacement.
    // Only whole adjacent text-based blocks qualify; a partial cell or an
    // unquoted embedded image must never disappear with the template.
    const firstTop = selected[0]?.path[0], lastTop = selected.at(-1)?.path[0];
    if (firstTop !== undefined && lastTop !== undefined && !container
      && selected.some(block => block.path.length > 1) && (firstTop !== lastTop || beforeValue[firstTop].type === 'table')) {
      const topLevelBlocks = blocks.filter(block => block.path[0] >= firstTop && block.path[0] <= lastTop);
      const plainStructure = (node: TElement['children'][number]): boolean => TextApi.isText(node)
        || (/^(?:p|h[1-6]|table|tr|td|th)$/.test(String(node.type)) && node.children.every(plainStructure));
      if (topLevelBlocks.every(block => !block.text.slice(0, Math.max(0, plan.from - block.from)).trim()
        && !block.text.slice(Math.max(0, plan.to - block.from)).trim())
        && beforeValue.slice(firstTop, lastTop + 1).every(plainStructure)) {
        if (action.operation === 'replace' || action.operation === 'delete') {
          splice([firstTop], lastTop - firstTop + 1, nodes);
        } else {
          splice([action.operation === 'insert-after' ? lastTop + 1 : firstTop], 0, nodes);
        }
        continue;
      }
    }
    if (container && selected.length > 1 && (action.operation === 'replace' || action.operation === 'delete')) {
      const cell = getNode(container.path);
      splice(container.path, 1, [{ ...cell, children: action.operation === 'delete' ? [{ type: 'p', children: [{ text: '' }] }] : nodes }]);
      continue;
    }
    if (!selected.length) throw new Error('没有找到可修改的文字位置。');
    const first = selected[0], last = selected[selected.length - 1];
    if (action.operation === 'insert-before' || action.operation === 'insert-after') {
      const anchor = action.operation === 'insert-before' ? first : last;
      const path = [...anchor.path];
      if (action.operation === 'insert-after') path[path.length - 1]++;
      const original = getNode(anchor.path);
      const inserted = nodes.map(node => original.listStyleType && (node as TElement).type === 'p'
        ? { ...node, listStyleType: original.listStyleType, indent: original.indent } : node);
      splice(path, 0, inserted);
      continue;
    }
    const wholeBlocks = selected.every(block => !block.text.trim() || equalText(block.text, text.slice(Math.max(plan.from, block.from), Math.min(plan.to, block.to))));
    const sameParent = selected.every(block => block.path.slice(0, -1).join('.') === first.path.slice(0, -1).join('.'));
    if (wholeBlocks && sameParent) {
      const original = getNode(first.path);
      const inCell = first.path.slice(0, -1).some((_, index) => ['td', 'th'].includes(String(getNode(first.path.slice(0, index + 1)).type)));
      const replacement = action.operation === 'delete'
        ? (inCell ? [{ ...original, children: [{ text: '' }] }] : [])
        : nodes.map((node, index) => index === 0 && ((original.listStyleType && (node as TElement).type === 'p') || (inCell && nodes.length === 1 && (node as TElement).type === original.type))
          ? { ...original, children: (node as TElement).children } : node);
      splice(first.path, selected.length, replacement);
      continue;
    }
    if (selected.length !== 1) throw new Error('这段文字跨越不同结构，请将修改分别定位到对应句子或单元格。');
    const block = getNode(first.path);
    const prefix = slicePlanInline(block.children, 0, plan.from - first.from);
    const suffix = slicePlanInline(block.children, plan.to - first.from, NodeApi.string(block).length);
    if (action.operation === 'delete') {
      splice(first.path, 1, [{ ...block, children: [...prefix, ...suffix].length ? [...prefix, ...suffix] : [{ text: '' }] }]);
    } else {
      // Keep structural Markdown as blocks, while a sentence replacement stays
      // within its original paragraph and retains its surrounding rich text.
      if (nodes.some(node => (node as TElement).type !== 'p')) {
        const fragments: Value = [...(prefix.length ? [{ ...block, children: prefix }] : []), ...nodes, ...(suffix.length ? [{ ...block, ...(prefix.length ? { id: undefined } : {}), children: suffix }] : [])];
        splice(first.path, 1, fragments);
      } else {
        const replacement = nodes.map((node, index) => ({ ...block, ...(index > 0 ? { id: undefined } : {}), children: [
          ...(index === 0 ? prefix : []), ...(node as TElement).children, ...(index === nodes.length - 1 ? suffix : []),
        ] }));
        splice(first.path, 1, replacement);
      }
    }
  }
  for (const plan of plans.filter(item => item.action.operation === 'append')) next.push(...plan.nodes);
  return next;
}

function cloneSelection(selection: TRange, text: string): PlateDocumentSelection {
  return {
    anchor: { path: [...selection.anchor.path], offset: selection.anchor.offset },
    focus: { path: [...selection.focus.path], offset: selection.focus.offset },
    text,
  };
}

function pointAtBlockOffset(block: Value[number], blockIndex: number, offset: number): PlateSelectionPoint | null {
  let consumed = 0;
  for (const [leaf, path] of NodeApi.texts(block)) {
    if (offset <= consumed + leaf.text.length) return { path: [blockIndex, ...path], offset: offset - consumed };
    consumed += leaf.text.length;
  }
  return null;
}

function findUniqueTextRange(
  block: Value[number],
  blockIndex: number,
  targetText: string,
): TRange | null {
  const blockText = NodeApi.string(block);
  const startOffset = blockText.indexOf(targetText);
  if (
    startOffset < 0
    || blockText.indexOf(targetText, startOffset + targetText.length) >= 0
  ) return null;

  const anchor = pointAtBlockOffset(block, blockIndex, startOffset);
  const focus = pointAtBlockOffset(block, blockIndex, startOffset + targetText.length);
  return anchor && focus ? { anchor, focus } : null;
}

function documentBlockCandidates(value: Value): DocumentBlockCandidate[] {
  return value.map((node, blockIndex) => ({
    blockId: typeof (node as TElement).id === 'string' ? (node as TElement).id as string : undefined,
    blockIndex,
    text: NodeApi.string(node).trim(),
    type: String((node as TElement).type ?? ''),
  })).filter(candidate => candidate.text.length > 0);
}

function hasMeaningfulAiComment(value: string): boolean {
  return value.replace(/[\p{P}\p{S}\s]/gu, '').length >= 2;
}

export const PlateDocumentEditor = React.forwardRef<PlateDocumentEditorHandle, PlateDocumentEditorProps>(
  function PlateDocumentEditor({
    aiContext,
    appliedAiEdit,
    aiCommentThreads = [],
    minHeight = 650,
    onChange,
    onImageUpload,
    onOpenAiMember,
    onDiscussSelection,
    aiMemberControls,
    containedWorkspace = false,
    onAiCommentRead,
    onAiCommentReply,
    onAiCommentStatusChange,
    onAiSuggestionDecision,
    onSelectionChange,
    onDocumentPaste,
    pendingAiCommentSuggestion,
    placeholder = '在这里输入内容…',
    stickyToolbarTop = 0,
    value,
    workspaceLabel = '文档',
  }, ref) {
    const workspaceNoun = workspaceLabel;
    const editor = usePlateEditor({ plugins: documentEditorKit, value: value || EMPTY_VALUE });
    const unifiedEditorStyle = React.useMemo<React.CSSProperties>(
      () => ({ minHeight: containedWorkspace ? `${minHeight}px` : `max(${minHeight}px, calc(100vh - 210px))` }),
      [minHeight, containedWorkspace]
    );
    const shellRef = React.useRef<HTMLDivElement>(null);
    const editorRef = React.useRef<HTMLDivElement>(null);
    const copiedDocumentTextRef = React.useRef('');
    const pendingPastesRef = React.useRef<Array<{ paste: PlateDocumentPaste; beforeHtml?: string; expectedText?: string; expiresAt: number }>>([]);
    const lastControlledValueRef = React.useRef(value);
    const lastEmittedRef = React.useRef<string | null>(null);
    if (lastEmittedRef.current === null) {
      // Hydrated/legacy HTML may contain redundant adjacent format wrappers.
      // Normalizing that baseline must not count as a student edit.
      lastEmittedRef.current = serializePlateDocument(editor.children);
    }
    const aiPreviewRef = React.useRef<{
      beforeHtml: string;
      beforeValue: Value;
      presentation: 'inline' | 'blocks';
      delegated?: boolean;
    } | null>(null);

    // Read the student's current document while red/green suggestions are on
    // screen. Keep original (red) text and ordinary edits, omit proposed
    // (green) nodes. The preview never becomes an autosave or undo baseline.
    const reviewBaseValue = React.useCallback((nodes: Value): Value => {
      const transient = getTransientSuggestionKey();
      const project = (children: TElement['children']): TElement['children'] => children.flatMap<TElement['children'][number]>(node => {
        if (node[transient] && editor.getApi(suggestionPlugin).suggestion.suggestionData(node as TElement | TSuggestionText)?.type === 'insert') return [];
        if (TextApi.isText(node)) return [node];
        return [{ ...node, children: project(node.children) }];
      });
      return project(nodes) as Value;
    }, [editor]);

    React.useEffect(() => {
      document.body.classList.add('plate-default-theme');

      return () => {
        document.body.classList.remove('plate-default-theme');
      };
    }, []);

    function observePendingPastes(nodes: Value, html: string, previous: string | null) {
      if (!onDocumentPaste || !pendingPastesRef.current.length) return;
      const documentText = nodes.map(node => NodeApi.string(node)).join('\n');
      const normalized = normalizeMonitorText(documentText);
      const pending = pendingPastesRef.current;
      pendingPastesRef.current = [];
      for (const captured of pending) {
        if (captured.expiresAt < Date.now()) continue;
        const pasted = normalizeMonitorText(captured.paste.text);
        if (!pasted || !normalized.includes(pasted)) {
          pendingPastesRef.current.push(captured);
          continue;
        }
        // Rich pastes can emit intermediate values. The complete expected
        // selection replacement also identifies the paste when React coalesces changes.
        const exactSelection = captured.expectedText === normalized;
        const immediate = pending.length === 1 && previous === captured.beforeHtml;
        const undo = captured.beforeHtml !== undefined && (exactSelection || immediate)
          ? captureDocumentPasteUndo(captured.beforeHtml, html) : undefined;
        try { onDocumentPaste({ ...captured.paste, documentText, undo }); } catch { /* Monitoring cannot disrupt saving. */ }
      }
    }

    React.useEffect(() => {
      if (!onDocumentPaste) pendingPastesRef.current = [];
    }, [onDocumentPaste]);

    React.useEffect(() => {
      if (value === lastControlledValueRef.current) return;
      lastControlledValueRef.current = value;
      if (value === lastEmittedRef.current) return;
      pendingPastesRef.current = [];
      const nextValue = (value ? editor.api.html.deserialize({ element: value }) : EMPTY_VALUE) as Value;
      lastEmittedRef.current = serializePlateDocument(nextValue);
      editor.tf.setValue(nextValue);
      lastEmittedRef.current = serializePlateDocument(editor.children);
    }, [editor, value]);

    React.useEffect(() => {
      editor.setOption(aiChatPlugin, 'chatOptions', {
        api: '/api/ai/command',
        body: aiContext ?? {},
      });
    }, [aiContext, editor]);

    React.useEffect(() => {
      editor.setOption(
        discussionPlugin,
        'onAiRead',
        onAiCommentRead
          ? ({ discussionId }) => onAiCommentRead({ threadId: discussionId })
          : undefined,
      );
      editor.setOption(
        discussionPlugin,
        'onAiReply',
        onAiCommentReply
          ? ({ discussionId, message }) => onAiCommentReply({ threadId: discussionId, message })
          : undefined,
      );
      editor.setOption(
        discussionPlugin,
        'onAiStatusChange',
        onAiCommentStatusChange
          ? ({ discussionId, status }) => onAiCommentStatusChange({ threadId: discussionId, status })
          : undefined,
      );
      editor.setOption(
        discussionPlugin,
        'onAiSuggestionDecision',
        onAiSuggestionDecision,
      );
      editor.setOption(
        discussionPlugin,
        'pendingAiCommentSuggestion',
        pendingAiCommentSuggestion,
      );
    }, [editor, onAiCommentRead, onAiCommentReply, onAiCommentStatusChange, onAiSuggestionDecision, pendingAiCommentSuggestion]);

    const currentCommentIndex = React.useMemo(() => {
      let previous: Value | undefined;
      let index: ReturnType<typeof indexDocumentComments>;
      return () => {
        // Slate replaces the root on text edits, moves, and Undo/Redo.
        if (previous !== editor.children) {
          index = indexDocumentComments(aiCommentThreads, () => documentAiCommentBlockCandidates(editor));
          previous = editor.children;
        }
        return index;
      };
    }, [editor, aiCommentThreads]);

    React.useEffect(() => {
      const existingDiscussions = editor
        .getOption(discussionPlugin, 'discussions')
        .filter((discussion) => discussion.source !== 'ai-proactive');
      const aiDiscussions: TDiscussion[] = currentCommentIndex().active.map((thread) => ({
        id: thread.id,
        comments: thread.comments
          .filter((comment) =>
            comment.role === 'student' || hasMeaningfulAiComment(comment.content)
          )
          .map((comment) => ({
          id: comment.id,
          contentRich: [{ type: 'p', children: [{ text: comment.content }] }],
          support: comment.support,
          createdAt: new Date(comment.createdAt),
          discussionId: thread.id,
          isEdited: false,
          userId: comment.role === 'student' ? 'student' : 'ai-member',
          })),
        createdAt: new Date(thread.createdAt),
        documentContent: thread.targetText,
        aiAnchor: {
          blockId: thread.blockId,
          anchorVersion: thread.anchorVersion,
          blockIndex: thread.blockIndex,
          blockText: thread.blockText,
          targetText: thread.targetText,
        },
        isResolved: false,
        aiStatus: documentAiCommentStatus(thread),
        isUnread: (() => {
          const latestAssistantAt = thread.comments
            .filter((comment) => comment.role === 'assistant')
            .map((comment) => Date.parse(comment.createdAt))
            .sort((left, right) => right - left)[0];
          return Boolean(
            latestAssistantAt
            && (!thread.readAt || Date.parse(thread.readAt) < latestAssistantAt)
          );
        })(),
        source: 'ai-proactive',
        userId: 'ai-member',
      }));
      editor.setOption(discussionPlugin, 'discussions', [
        ...existingDiscussions,
        ...aiDiscussions,
      ]);

    }, [currentCommentIndex, editor, value]);

    // Server-owned AI comments are a view of the current document. Applying
    // split/set/unset transforms here would enter Undo history; skipping their
    // history instead would leave earlier text operations with stale leaf paths.
    // Decorations keep both the document tree and its real edit history intact.
    const decorateAiComments = React.useCallback<
      NonNullable<React.ComponentProps<typeof Editor>['decorate']>
    >(({ entry: [node, path] }) => {
      if (path.length !== 1 || TextApi.isText(node)) return [];
      const threads = currentCommentIndex().byBlock.get(path[0]);
      if (!threads) return [];
      return threads.flatMap((thread) => {
        const range = findUniqueTextRange(node as Value[number], path[0], thread.targetText);
        return range ? [{ ...range, [KEYS.comment]: true, [getCommentKey(thread.id)]: true }] : [];
      });
    }, [currentCommentIndex]);

    React.useImperativeHandle(ref, () => ({
      focus: () => editorRef.current?.focus(),
      getBlockCandidates: () => documentBlockCandidates(aiPreviewRef.current?.delegated ? reviewBaseValue(editor.children) : editor.children),
      rebaseDocumentActions: (actions, snapshotBlocks) => rebaseDocumentActions(actions, snapshotBlocks,
        documentBlockCandidates(aiPreviewRef.current?.delegated ? reviewBaseValue(editor.children) : editor.children)),
      getReviewBaseHtml: () => aiPreviewRef.current?.delegated ? serializePlateDocument(reviewBaseValue(editor.children)) : undefined,
      rebaseDocumentSelection: (selection, snapshotBlocks) => {
        const [start, end] = RangeApi.edges(selection);
        const first = snapshotBlocks.find(block => block.blockIndex === start.path[0]);
        const last = snapshotBlocks.find(block => block.blockIndex === end.path[0]);
        if (!first?.blockId || !last?.blockId) return null;
        const current = documentBlockCandidates(editor.children);
        const anchored = rebaseDocumentActions([{ operation: 'replace', targetText: selection.text, content: '', description: '',
          anchorBlockId: first.blockId, anchorEndBlockId: last.blockId }], snapshotBlocks, current)?.[0];
        if (!anchored) return null;
        const firstIndex = current.find(block => block.blockId === anchored.anchorBlockId)?.blockIndex;
        const lastIndex = current.find(block => block.blockId === anchored.anchorEndBlockId)?.blockIndex;
        if (firstIndex === undefined || lastIndex === undefined) return null;
        const nodes = editor.children.slice(firstIndex, lastIndex + 1);
        const parts = nodes.map(node => NodeApi.string(node));
        const match = resolveDocumentTextTarget(parts.join('\n\n'), anchored.targetText);
        if (!match.ok) return null;
        const lastStart = parts.slice(0, -1).reduce((n, part) => n + part.length + 2, 0);
        const anchor = pointAtBlockOffset(nodes[0], firstIndex, match.from);
        const focus = pointAtBlockOffset(nodes[nodes.length - 1], lastIndex, match.to - lastStart);
        return anchor && focus ? { anchor, focus, text: match.text } : null;
      },
      resolveCommentSelection: (input) => {
        const resolvedIndex = resolveDocumentCommentAnchor({ ...input, blockText: input.expectedBlockText },
          documentBlockCandidates(editor.children));
        if (resolvedIndex < 0) return null;

        const range = findUniqueTextRange(editor.children[resolvedIndex], resolvedIndex, input.targetText);
        return range ? { ...range, text: input.targetText } : null;
      },
      insertAtCursor: (text) => {
        pendingPastesRef.current = [];
        try {
          const beforeHtml = serializePlateDocument(editor.children);
          editor.getApi(suggestionPlugin).suggestion.withoutSuggestions(() => {
            if (editor.selection && editor.api.isExpanded()) {
              editor.tf.collapse({ edge: 'end' });
            }
            editor.tf.insertText(text);
          });
          const afterHtml = serializePlateDocument(editor.children);
          if (beforeHtml === afterHtml) return { ok: false, reason: '内容未能写入，请将光标放到希望插入的位置后重试。' };
          return { ok: true, beforeHtml, afterHtml };
        } catch {
          return { ok: false, reason: `当前插入位置已经失效，请将光标放到${workspaceNoun}中后重试。` };
        }
      },
      applyDelegatedWorkPlan: (actions) => {
        pendingPastesRef.current = [];
        const beforeValue = structuredClone(editor.children) as Value;
        try {
          const beforeHtml = serializePlateDocument(editor.children);
          const afterValue = planDelegatedDocumentValue(editor, beforeValue, actions, workspaceNoun);
          editor.getApi(suggestionPlugin).suggestion.withoutSuggestions(() => {
            editor.tf.setValue(afterValue);
          });
          const afterHtml = serializePlateDocument(editor.children);
          if (beforeHtml === afterHtml) {
            return { ok: false, reason: `这份交付不包含需要写入${workspaceNoun}的变化。` };
          }
          return { ok: true, beforeHtml, afterHtml };
        } catch (error) {
          editor.tf.setValue(beforeValue);
          return {
            ok: false,
            reason: error instanceof Error
              ? `${error.message} 请退回交付，让 AI 根据最新文档重新规划。`
              : `${workspaceNoun}操作计划无法应用，已恢复原文。请退回交付后重新规划。`,
          };
        }
      },
      previewDelegatedWorkPlan: (actions) => {
        pendingPastesRef.current = [];
        if (aiPreviewRef.current || hasTransientPlateSuggestion(editor.children)) {
          return { ok: false, reason: `${workspaceNoun}中已有一项待确认的修改，请先接受或拒绝后再继续。` };
        }
        const beforeValue = structuredClone(editor.children) as Value;
        const beforeHtml = serializePlateDocument(beforeValue);
        const previousUserId = editor.getOption(suggestionPlugin, 'currentUserId');
        try {
          const afterValue = planDelegatedDocumentValue(editor, beforeValue, actions, workspaceNoun);
          if (serializePlateDocument(afterValue) === beforeHtml) {
            return { ok: false, reason: `这份交付不包含需要写入${workspaceNoun}的变化。` };
          }
          editor.setOption(suggestionPlugin, 'currentUserId', 'ai-member');
          const transientKey = getTransientSuggestionKey();
          const id = `ai-plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          let markIndex = 0;
          const mark = (node: TElement['children'][number], deletion: boolean): TElement['children'][number] => {
            const marked = {
              ...node,
              ...getSuggestionProps(editor, node, {
                id: `${id}-${markIndex++}`,
                suggestionDeletion: deletion,
                transient: true,
              }),
              [transientKey]: true,
            };
            const markCellContents = (child: TElement['children'][number]): TElement['children'][number] =>
              !TextApi.isText(child) && TABLE_STRUCTURE_TYPES.has(child.type)
                ? { ...child, children: child.children.map(markCellContents) } : mark(child, deletion);
            return !TextApi.isText(node) && TABLE_STRUCTURE_TYPES.has(node.type)
              ? { ...marked, children: node.children.map(markCellContents) } : marked;
          };
          const previewChildren = (before: TElement['children'], after: TElement['children']): TElement['children'] => {
            const preview: TElement['children'] = [];
            let beforeIndex = 0;
            let afterIndex = 0;
            for (let index = 0; index < after.length; index++) {
              const node = after[index] as TElement;
              let originalIndex = before.indexOf(node);
              // A changed table retains its containers. Put suggestions inside
              // cells, never around tr/td or between tbody and its rows.
              if (originalIndex < 0 && ['table', 'tr', 'td', 'th'].includes(String(node.type))) {
                originalIndex = before.findIndex((candidate, candidateIndex) => {
                  const original = candidate as TElement;
                  return candidateIndex >= beforeIndex && original.type === node.type
                    && (node.id ? original.id === node.id : candidateIndex === index)
                    && (['td', 'th'].includes(String(node.type)) || original.children.length === node.children.length);
                });
              }
              if (originalIndex < 0) continue;
              while (beforeIndex < originalIndex) preview.push(mark(before[beforeIndex++], true));
              while (afterIndex < index) preview.push(mark(after[afterIndex++], false));
              preview.push(before[originalIndex] === node ? node : {
                ...node, children: previewChildren((before[originalIndex] as TElement).children, node.children),
              });
              beforeIndex++;
              afterIndex++;
            }
            while (beforeIndex < before.length) preview.push(mark(before[beforeIndex++], true));
            while (afterIndex < after.length) preview.push(mark(after[afterIndex++], false));
            return preview;
          };
          const preview = previewChildren(beforeValue, afterValue) as Value;
          aiPreviewRef.current = { beforeHtml, beforeValue, presentation: 'blocks', delegated: true };
          withAIBatch(editor, () => editor.tf.setValue(preview));
          return { ok: true, beforeHtml, presentation: 'blocks' };
        } catch (error) {
          editor.tf.setValue(beforeValue);
          aiPreviewRef.current = null;
          return { ok: false, reason: error instanceof Error ? error.message : '无法生成段落修改预览，请退回交付后重新规划。' };
        } finally {
          editor.setOption(suggestionPlugin, 'currentUserId', previousUserId);
        }
      },
      replaceRange: (input) => {
        pendingPastesRef.current = [];
        try {
          const range: TRange = {
            anchor: { path: [...input.anchor.path], offset: input.anchor.offset },
            focus: { path: [...input.focus.path], offset: input.focus.offset },
          };
          if (editor.api.string(range) !== input.text) {
            return { ok: false, reason: '这段文字在 AI 思考期间发生了变化，请重新选择后再试。' };
          }
          const beforeHtml = serializePlateDocument(editor.children);
          editor.getApi(suggestionPlugin).suggestion.withoutSuggestions(() => {
            editor.tf.select(range);
            editor.tf.insertText(input.replacement);
          });
          const afterHtml = serializePlateDocument(editor.children);
          if (beforeHtml === afterHtml) return { ok: false, reason: '修改未能写入，请重新选择后再试。' };
          return { ok: true, beforeHtml, afterHtml };
        } catch {
          return { ok: false, reason: '原选区已经失效，请重新选择文字并生成建议。' };
        }
      },
      previewAiSuggestion: (input) => {
        pendingPastesRef.current = [];
        try {
          if (aiPreviewRef.current || hasTransientPlateSuggestion(editor.children)) {
            return { ok: false, reason: `${workspaceNoun}中已有一项待确认的修改，请先接受或拒绝后再继续。` };
          }

          const beforeValue = structuredClone(editor.children) as Value;
          const beforeHtml = serializePlateDocument(beforeValue);
          let presentation: 'inline' | 'blocks' = 'inline';
          let blockReplacementEntries: ReturnType<typeof editor.api.blocks> | null = null;

          editor.setOption(AIChatPlugin, '_replaceIds', []);
          editor.setOption(AIChatPlugin, 'mode', 'chat');
          editor.setOption(AIChatPlugin, 'toolName', 'edit');

          if (input.operation === 'replace') {
            const range: TRange = {
              anchor: { path: [...input.anchor.path], offset: input.anchor.offset },
              focus: { path: [...input.focus.path], offset: input.focus.offset },
            };
            const selectedFragment = editor.api.fragment(range);
            const selectedText = selectedFragment.map((node) => NodeApi.string(node)).join('\n\n');
            if (selectedText !== input.text) {
              return { ok: false, reason: '这段文字在 AI 思考期间发生了变化，请重新选择后再试。' };
            }

            editor.tf.select(range);
            const blocks = editor.api.blocks({ at: range, mode: 'highest' });
            const [rangeStart, rangeEnd] = RangeApi.edges(range);
            const firstBlockStart = blocks[0] ? editor.api.start(blocks[0][1]) : undefined;
            const lastBlockEnd = blocks.at(-1) ? editor.api.end(blocks.at(-1)![1]) : undefined;
            const selectsWholeBlocks = Boolean(
              blocks.length > 1
              && firstBlockStart
              && lastBlockEnd
              && PointApi.equals(rangeStart, firstBlockStart)
              && PointApi.equals(rangeEnd, lastBlockEnd),
            );
            const isIdElement = (node: TElement | TText): node is TElement & { id: string } =>
              'children' in node && typeof (node as TElement & { id?: unknown }).id === 'string';
            const selectedElements = selectedFragment.filter(isIdElement);
            const blockElements = blocks
              .map(([node]) => node)
              .filter(isIdElement);
            const useBlockReplacement = selectsWholeBlocks
              && (blocks.length > 1 || input.text.length >= 220);

            presentation = useBlockReplacement ? 'blocks' : 'inline';
            blockReplacementEntries = useBlockReplacement ? blocks : null;
            editor.setOption(
              AIChatPlugin,
              'chatNodes',
              selectsWholeBlocks
                ? blockElements
                : blocks.length > 1
                  ? [{
                      id: 'ai-selected-fragment',
                      type: 'p',
                      children: [{ text: input.text }],
                    }]
                  : selectedElements,
            );
            editor.setOption(AIChatPlugin, 'chatSelection', range);
          } else {
            if (!editor.selection) {
              return { ok: false, reason: '请先把光标放到希望新增内容的位置。' };
            }
            if (editor.api.isExpanded()) editor.tf.collapse({ edge: 'end' });
            editor.setOption(AIChatPlugin, 'chatNodes', []);
            editor.setOption(AIChatPlugin, 'chatSelection', editor.selection);
            presentation = input.replacement.includes('\n\n') || input.replacement.length >= 220
              ? 'blocks'
              : 'inline';
          }

          const previousSuggestionUserId = editor.getOption(suggestionPlugin, 'currentUserId');
          editor.setOption(suggestionPlugin, 'currentUserId', 'ai-member');
          try {
            withAIBatch(editor, () => {
              if (input.operation === 'insert') {
                insertTransientPlateSuggestion(editor, input.replacement);
              } else if (blockReplacementEntries?.length) {
                const transientKey = getTransientSuggestionKey();
                const lastPath = blockReplacementEntries.at(-1)![1];
                const insertedBlocks = deserializeMd(editor, input.replacement).map((node, index) => ({
                  ...node,
                  ...getSuggestionProps(editor, node, {
                    id: `ai-task-insert-${Date.now().toString(36)}-${index}`,
                    transient: true,
                  }),
                  [transientKey]: true,
                }));

                editor.tf.withoutNormalizing(() => {
                  blockReplacementEntries?.forEach(([node, path], index) => {
                    editor.tf.setNodes({
                      ...getSuggestionProps(editor, node, {
                        id: `ai-task-remove-${Date.now().toString(36)}-${index}`,
                        suggestionDeletion: true,
                        transient: true,
                      }),
                      [transientKey]: true,
                    }, { at: path });
                  });
                  editor.tf.insertNodes(insertedBlocks, { at: PathApi.next(lastPath) });
                });
              } else if (input.replacement.length === 0 && editor.selection) {
                editor.tf.setNodes(
                  getSuggestionProps(editor, { text: '' }, {
                    id: `ai-task-remove-${Date.now().toString(36)}`,
                    suggestionDeletion: true,
                    transient: true,
                  }),
                  {
                    at: editor.selection,
                    match: (node) => TextApi.isText(node),
                    split: true,
                  },
                );
              } else {
                applyAISuggestions(editor, input.replacement);
              }
            });
          } finally {
            editor.setOption(suggestionPlugin, 'currentUserId', previousSuggestionUserId);
          }

          if (!hasTransientPlateSuggestion(editor.children)) {
            editor.tf.setValue(beforeValue);
            return { ok: false, reason: 'AI 建议与当前内容相同，没有需要确认的修改。' };
          }

          aiPreviewRef.current = { beforeHtml, beforeValue, presentation };
          return { ok: true, beforeHtml, presentation };
        } catch {
          return { ok: false, reason: '无法在当前选区生成修改标记，请重新选择目标内容后再试。' };
        }
      },
      resolveAiSuggestion: (decision) => {
        pendingPastesRef.current = [];
        const preview = aiPreviewRef.current;
        if (!preview) return { ok: false, reason: '当前没有待确认的 AI 修改。' };
        const reviewBase = preview.delegated ? reviewBaseValue(editor.children) : undefined;
        const beforeHtml = reviewBase ? serializePlateDocument(reviewBase) : preview.beforeHtml;
        try {
          withAIBatch(editor, () => {
            if (decision === 'accepted') acceptAISuggestions(editor);
            else rejectAISuggestions(editor);
          });
          editor.setOption(AIChatPlugin, '_replaceIds', []);
          editor.setOption(AIChatPlugin, 'chatNodes', []);
          editor.setOption(AIChatPlugin, 'chatSelection', null);
          const afterHtml = serializePlateDocument(editor.children);
          aiPreviewRef.current = null;
          return {
            ok: true,
            beforeHtml,
            afterHtml,
            presentation: preview.presentation,
          };
        } catch {
          // Restore the current student copy, even if confirmation failed after
          // intervening edits. Deserialization strips transient suggestion marks.
          editor.tf.setValue(reviewBase ? editor.api.html.deserialize({ element: beforeHtml }) as Value : preview.beforeValue);
          aiPreviewRef.current = null;
          return { ok: false, reason: `修改确认失败，已恢复生成建议前的${workspaceNoun}。` };
        }
      },
    }), [editor, workspaceNoun, reviewBaseValue]);

    const updateSelection = React.useCallback((selection: PlateDocumentSelection) => {
      window.requestAnimationFrame(() => {
        const domSelection = window.getSelection();
        const shell = shellRef.current;
        if (!domSelection?.rangeCount || !shell) return onSelectionChange?.(selection);
        const range = domSelection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const shellRect = shell.getBoundingClientRect();
        const nextSelection = {
          ...selection,
          rect: {
            left: Math.min(shellRect.width - 28, Math.max(28, rect.left - shellRect.left + rect.width / 2)),
            top: Math.max(54, rect.bottom - shellRect.top),
          },
        };
        onSelectionChange?.(nextSelection);
      });
    }, [onSelectionChange]);

    return (
      <OpenPblEditorProvider value={{
        ai: aiContext,
        appliedAiEdit,
        openAiMember: onOpenAiMember,
        discussSelection: onDiscussSelection ? () => {
          const blocks = editor.getApi(BlockSelectionPlugin).blockSelection.getNodes({ sort: true });
          const range = blocks.length ? editor.api.nodesRange(blocks) : editor.selection;
          const text = range && editor.api.fragment(range).map(node => NodeApi.string(node)).join('\n\n');
          const selected = range && text?.trim() ? cloneSelection(range, text) : null;
          if (editor.getOption(AIChatPlugin, 'open')) editor.getApi(AIChatPlugin).aiChat.hide({ focus: false });
          onDiscussSelection(selected);
        } : undefined,
        aiMember: aiMemberControls,
        uploadImage: onImageUpload,
      }}>
        <TooltipProvider>
        <div
          className="pbl-document-editor relative box-border w-full min-w-0 overflow-visible bg-white"
          ref={shellRef}
          style={{
            ...unifiedEditorStyle,
            '--plate-toolbar-sticky-top': `${stickyToolbarTop}px`,
          } as React.CSSProperties}
        >
          <Plate
            editor={editor}
            onSelectionChange={({ editor: activeEditor, selection }) => {
              if (!selection) return onSelectionChange?.(null);
              const text = activeEditor.api.fragment(selection)
                .map((node) => NodeApi.string(node))
                .join('\n\n');
              if (!text.trim()) {
                onSelectionChange?.(null);
                return;
              }
              updateSelection(cloneSelection(selection, text));
            }}
            onValueChange={({ value: nextValue }) => {
              // Plate's native AI edit flow writes transient red/green diff
              // nodes into the editor. Keep those changes local until the
              // student accepts or rejects the suggestion.
              const hasPreview = hasTransientPlateSuggestion(nextValue);
              if (hasPreview && !aiPreviewRef.current?.delegated) return;
              const html = serializePlateDocument(hasPreview ? reviewBaseValue(nextValue) : nextValue);
              const previous = lastEmittedRef.current;
              lastEmittedRef.current = html;
              if (previous !== null && withoutDocumentBlockIds(html) === withoutDocumentBlockIds(previous)) return;
              onChange(html);
              if (!onDocumentPaste) { pendingPastesRef.current = []; return; }
              observePendingPastes(nextValue, html, previous);
            }}
          >
            <EditorContainer
              className="overflow-y-visible bg-white"
              style={unifiedEditorStyle}
              onCopyCapture={() => {
                copiedDocumentTextRef.current = editor.selection
                  ? editor.api.fragment(editor.selection).map(node => NodeApi.string(node)).join('\n')
                  : '';
              }}
              onCutCapture={() => {
                copiedDocumentTextRef.current = editor.selection
                  ? editor.api.fragment(editor.selection).map(node => NodeApi.string(node)).join('\n')
                  : '';
              }}
              onPasteCapture={(event) => {
                if (!onDocumentPaste) return;
                // Do not preventDefault or return true: Plate must retain its
                // native rich-text, table, and image paste behaviour.
                try {
                  let text = event.clipboardData.getData('text/plain');
                  if (!text) {
                    const document = new DOMParser().parseFromString(event.clipboardData.getData('text/html'), 'text/html');
                    document.querySelectorAll('script,style').forEach(node => node.remove());
                    document.querySelectorAll('p,li,tr,br').forEach(node => node.append('\n'));
                    text = document.body.textContent ?? '';
                  }
                  if (!text.trim()) return;
                  const beforeHtml = hasTransientPlateSuggestion(editor.children) ? undefined : serializePlateDocument(editor.children);
                  // Drain the previous paste against its own result before a second
                  // clipboard event can introduce another insertion into the same React update.
                  if (pendingPastesRef.current.length && beforeHtml !== undefined) {
                    observePendingPastes(editor.children, beforeHtml, lastEmittedRef.current);
                    for (const older of pendingPastesRef.current) older.beforeHtml = undefined;
                  }
                  let expectedText: string | undefined;
                  const first = editor.api.start([]);
                  const last = editor.api.end([]);
                  if (editor.selection && first && last) {
                    const [start, end] = RangeApi.edges(editor.selection);
                    const left = editor.api.fragment({ anchor: first, focus: start }).map(node => NodeApi.string(node)).join('\n');
                    const right = editor.api.fragment({ anchor: end, focus: last }).map(node => NodeApi.string(node)).join('\n');
                    expectedText = normalizeMonitorText([left, text, right].join('\n'));
                  }
                  const block = editor.selection ? editor.children[editor.selection.anchor.path[0]] : undefined;
                  pendingPastesRef.current.push({ paste: {
                    text,
                    beforeText: editor.children.map(node => NodeApi.string(node)).join('\n'),
                    ...(block && isDocumentBlockId(block.id) ? { blockId: block.id } : {}),
                    internalTransfer: Boolean(copiedDocumentTextRef.current)
                      && copiedDocumentTextRef.current.replace(/\s/gu, '') === text.replace(/\s/gu, ''),
                  }, beforeHtml, expectedText, expiresAt: Date.now() + 5_000 });
                } catch {
                  // Optional monitoring must never break the paste itself.
                }
              }}
            >
              <Editor
                decorate={decorateAiComments}
                className="bg-white pb-16"
                placeholder={placeholder}
                ref={editorRef}
                style={unifiedEditorStyle}
                variant="default"
              />
            </EditorContainer>
          </Plate>
        </div>
        </TooltipProvider>
      </OpenPblEditorProvider>
    );
  }
);
