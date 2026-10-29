'use client';

import { AiMemberMarkdown } from './ai-member-markdown';

export function AiMemberStreamingAnswer({ text }: { text: string }) {
  if (!text.trim()) return null;
  return <article aria-label="AI 组员正在回答" aria-busy="true" className="max-w-[94%] rounded-xl rounded-bl-sm border border-stone-200 bg-white px-3 py-2.5 text-stone-800">
    <span className="mb-1 block text-[10px] font-semibold text-[var(--pbl-ai)]">AI 组员</span>
    <AiMemberMarkdown streaming content={text} />
  </article>;
}
