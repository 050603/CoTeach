"use client";

import { useEffect, useState } from "react";

export function AiMemberProcessingBubble({ recovering = false, phase }: {
  recovering?: boolean;
  phase?: "sending" | "queued" | "running";
}) {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return <div aria-label="AI 组员正在处理" className="max-w-[94%] rounded-xl rounded-bl-sm border border-stone-200 bg-white px-3 py-2.5 text-xs text-stone-600" role="status">
    <span className="block text-[10px] font-semibold text-[var(--pbl-ai)]">AI 组员</span>
    <span className="mt-1 inline-flex items-center gap-2">
      <span>{recovering ? "正在查询已保存的回答…" : phase === "queued" ? "请求已排队…" : phase === "sending" ? "正在发送请求并等待回答…" : "正在等待 AI 回答…"}</span>
      {!reducedMotion ? <span aria-hidden="true" className="inline-flex items-end gap-0.5 motion-reduce:hidden">
        {[0, 1, 2].map((dot) => <i className="size-1 rounded-full bg-[var(--pbl-ai)] motion-safe:animate-pulse" key={dot} style={{ animationDelay: `${dot * 180}ms` }} />)}
      </span> : null}
    </span>
  </div>;
}
