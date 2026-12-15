"use client";

import { useEffect } from "react";

declare global {
  interface Window {
    __openPblInitialChunks?: { mounted(): void; report(reason: unknown): boolean };
  }
}

export function isChunkLoadError(value: unknown): boolean {
  const text = typeof value === "string" ? value : value instanceof Error ? `${value.name}: ${value.message}`
    : value && typeof value === "object" && "message" in value ? String(value.message) : "";
  return /ChunkLoadError|Failed to load chunk|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed/i.test(text);
}

// An older document without the early probe can still use the error boundary's
// manual reload. A late dynamic import on an active page cannot claim a refresh.
export function recoverFromChunkLoadError(reason: unknown): boolean {
  return isChunkLoadError(reason) && (window.__openPblInitialChunks?.report(reason) ?? false);
}

export function ChunkLoadRecovery() {
  useEffect(() => { window.__openPblInitialChunks?.mounted(); }, []);
  return null;
}
