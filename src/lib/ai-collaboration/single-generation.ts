import { createHash } from 'node:crypto';
import { parseLLMJson } from '@/lib/llm/client';
import { completedDocumentReplyText } from './collaboration-text-stream';
import { DocumentModelStructureError } from './document-model-response';
import { PlatformError } from '@/lib/platform/repository';
import type { StructuredModelAttempt } from './recorded-structured-response';

export const SINGLE_GENERATION_VERSION = 'course-member-single-v2';

/** Keep the original paid bytes and recover only unambiguous student-facing content. */
export function parseSingleGeneration(raw: string, allowTextReply = false): Record<string, unknown> {
  const parse = (text: string): Record<string, unknown> | undefined => {
    try {
      const value = parseLLMJson<unknown>(text);
      return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined;
    } catch { return undefined; }
  };
  const text = raw.trim();
  const unfenced = text.replace(/^```(?:json)?\s*\n/iu, '').replace(/\n?```$/u, '').trim();
  if (allowTextReply && !unfenced) {
    throw new DocumentModelStructureError(1, 'EMPTY_MESSAGE');
  }
  // Parse the entire envelope here. Fragment extraction could turn one object
  // inside a broken or ambiguous array into an apparently valid edit proposal.
  if (/^\[\s*(?:[[{"\]\d-]|null\b|true\b|false\b)/u.test(unfenced)) {
    let items: unknown;
    try { items = JSON.parse(unfenced); }
    catch { throw new DocumentModelStructureError(1, 'INVALID_JSON'); }
    if (allowTextReply && Array.isArray(items)) {
      const item: unknown = items[0];
      if (items.length === 1 && item && typeof item === 'object' && !Array.isArray(item)) {
        return item as Record<string, unknown>;
      }
      if (items.length === 0 || items.every(value => value === null || ['boolean', 'number'].includes(typeof value))) {
        throw new DocumentModelStructureError(1, 'EMPTY_MESSAGE');
      }
    }
    throw new DocumentModelStructureError(1, 'EXPECTED_OBJECT');
  }
  if (allowTextReply && text && !/^[{"]|^\[\s*(?:[[{"\]\d-]|null\b|true\b|false\b)|^```(?:json)?\s*[\r\n]+\s*[\[{]/iu.test(text)
    && !/"(?:kind|decision|message|deliverable|support)"\s*:/u.test(text)) {
    return { kind: 'discussion', message: text };
  }
  const complete = parse(raw);
  if (complete) return complete;
  if (text.startsWith('{') && /[}\]]$/.test(text)) {
    const recovered = parse(`${text}}`);
    if (recovered) return recovered;
  }
  // A readable Markdown answer can be delivered in chat even without an edit
  // envelope. Never expose pieces of an unfinished structured response.
  if (allowTextReply && text) {
    const message = completedDocumentReplyText(text);
    if (message) return { kind: 'discussion', message };
  }
  throw new DocumentModelStructureError(1, 'INVALID_JSON');
}

/** Paid output is checkpointed before parsing/audit. A reconnect never buys a review. */
export async function singleGeneration(input: {
  fingerprint: string;
  prepared?: Record<string, unknown>;
  generate: () => Promise<string>;
  checkpoint: (patch: Record<string, unknown>) => Promise<void>;
  record: (attempt: StructuredModelAttempt) => Promise<void>;
  signal: AbortSignal;
  allowTextReply?: boolean;
}): Promise<Record<string, unknown>> {
  input.signal.throwIfAborted();
  const saved = input.prepared?.singleGeneration as { fingerprint?: unknown; raw?: unknown } | undefined;
  if (typeof saved?.raw === 'string' && saved.fingerprint !== input.fingerprint) {
    throw new PlatformError('AI_REQUEST_CONTEXT_CHANGED', '课程或任务上下文已变化，请基于当前内容重新提问。', 409);
  }
  let raw = saved?.fingerprint === input.fingerprint && typeof saved.raw === 'string' ? saved.raw : undefined;
  if (raw === undefined) {
    raw = await input.generate();
    await input.checkpoint({ singleGeneration: { fingerprint: input.fingerprint, raw } });
  }
  const attempt = { raw, sha256: createHash('sha256').update(raw).digest('hex'), attempt: 1 };
  let parsed: Record<string, unknown>;
  try { parsed = parseSingleGeneration(raw, input.allowTextReply); }
  catch (error) {
    const invalidSchema = error instanceof DocumentModelStructureError && error.reason !== 'INVALID_JSON';
    await input.record({ ...attempt, validation: invalidSchema ? 'invalid-schema' : 'invalid-json' });
    throw error;
  }
  await input.record({ ...attempt, validation: 'valid' });
  input.signal.throwIfAborted();
  return parsed;
}
