"use client";

import { useEffect, useMemo, useState } from "react";
import { teacherPlatformFetch } from "@/lib/platform/client";
import type { BrowseState } from "@/lib/textbook/browse-model";
import type { TextbookDetailPayload } from "@/app/teacher/textbooks/textbook-view-types";

type ReaderPart = Partial<TextbookDetailPayload>;

export function useTextbookReaderContent(overview: TextbookDetailPayload | null, state: BrowseState, pdfOpen: boolean) {
  const id = overview?.textbook.id;
  const revision = overview?.revision;
  const version = JSON.stringify([id, revision?.id, revision?.updatedAt]);
  const [cache, setCache] = useState<{ version: string; parts: Map<string, ReaderPart> }>();
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ url: string; error?: string }>();
  const path = id && revision ? `/api/textbooks/${encodeURIComponent(id)}` : "";
  const fullUrl = path ? `${path}?revisionId=${encodeURIComponent(revision!.id)}` : "";
  let url = "";
  if (overview?.reader && revision) {
    if (pdfOpen && state.view === "read") url = fullUrl;
    else if (state.sectionId !== "all" || state.conceptId || state.view === "graph") {
      const query = new URLSearchParams({ view: "reader-content", revisionId: revision.id });
      if (state.view === "read" && state.sectionId !== "all") query.set("sectionId", state.sectionId);
      if (state.conceptId) query.set("conceptId", state.conceptId);
      if (state.view === "graph") query.set("graph", "1");
      url = `${path}?${query}`;
    }
  }
  const parts = cache?.version === version ? cache.parts : undefined;
  const full = parts?.get(fullUrl);
  const part = full ?? parts?.get(url);
  useEffect(() => {
    if (!url || part) return;
    const controller = new AbortController();
    async function read() {
      try {
        const response = await teacherPlatformFetch(url, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "暂时无法读取教材内容");
        if (controller.signal.aborted) return;
        setCache(previous => {
          const next = new Map(previous?.version === version ? previous.parts : []);
          if (next.size >= 8) next.delete(next.keys().next().value!);
          next.set(url, data);
          return { version, parts: next };
        });
        setResult({ url });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ url, error: error instanceof Error ? error.message : "教材内容加载失败" });
      }
    }
    void read();
    return () => controller.abort();
  }, [url, part, version, attempt]);

  const payload = useMemo(() => {
    if (!overview || !part) return overview;
    if (full) return { ...overview, ...full };
    const selected = new Map(part.concepts?.map(concept => [concept.id, concept]));
    return { ...overview, ...part, concepts: overview.concepts?.map(concept => selected.get(concept.id) ?? concept) };
  }, [overview, part, full]);
  return { payload, pending: Boolean(url && !part), error: !part && result?.url === url ? result?.error : undefined,
    retry: () => { setResult(undefined); retry(n => n + 1); } };
}
