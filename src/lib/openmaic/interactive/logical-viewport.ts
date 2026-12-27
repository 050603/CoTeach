// Adapted from THU-MAIC/OpenMAIC c8f2e91a, lib/interactive/logical-viewport.ts.
// Copyright (c) 2026 THU-MAIC. MIT license, see licenses/OpenMAIC-MIT.txt.

const tolerance = 4;
const maxRefits = 4;

export interface ContentReport {
  viewportWidth: number;
  viewportHeight: number;
  contentWidth: number;
  contentHeight: number;
  scrollRemaining: number;
}

export interface FitState {
  scale: number;
  refits: number;
  pendingOverflow: number | null;
  settled: boolean;
  moreBelow: boolean;
}

export const initialFit: FitState = {
  scale: 1, refits: 0, pendingOverflow: null, settled: false, moreBelow: false,
};

export function readContentReport(data: unknown): ContentReport | null {
  if (!data || typeof data !== 'object') return null;
  const report = data as Record<string, unknown>;
  if (report.__maicInteractive !== true || report.kind !== 'content-extent') return null;
  const fields = ['viewportWidth', 'viewportHeight', 'contentWidth', 'contentHeight', 'scrollRemaining'] as const;
  for (const field of fields) {
    const value = report[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e6) return null;
  }
  if (!report.viewportWidth || !report.viewportHeight || !report.contentWidth || !report.contentHeight) return null;
  return report as unknown as ContentReport;
}

/**
 * Keep each page's native responsive breakpoints. On small screens (and in
 * already scaled previews) shrinking a desktop layout would make the controls
 * illegible. On larger screens allow a modest reduction before offering scroll.
 */
export function fitInteractiveContent(
  state: FitState,
  report: ContentReport,
  width: number,
  height: number,
  screenWidth: number,
): FitState {
  const appliedWidth = width / state.scale;
  const appliedHeight = height / state.scale;
  if (width <= 0 || height <= 0 || Math.abs(report.viewportWidth - appliedWidth) > 1.5
    || Math.abs(report.viewportHeight - appliedHeight) > 1.5) return state;

  const overflow = Math.max(report.contentWidth - appliedWidth, report.contentHeight - appliedHeight);
  const moreBelow = report.scrollRemaining > tolerance * 2;
  const minScale = Math.min(1, Math.max(0.8, 760 / screenWidth));
  if (overflow <= tolerance || state.settled || minScale === 1) {
    if (state.pendingOverflow === null && state.moreBelow === moreBelow) return state;
    return { ...state, pendingOverflow: null, moreBelow };
  }
  // An element sized relative to vh/vw can grow as fast as its viewport.
  // Stop after the first unhelpful change rather than chasing that feedback.
  if (state.pendingOverflow !== null && overflow >= state.pendingOverflow - tolerance) {
    return { ...initialFit, settled: true, moreBelow };
  }
  if (state.refits >= maxRefits || state.scale <= minScale) {
    return { ...state, settled: true, pendingOverflow: null, moreBelow };
  }
  return {
    scale: Math.max(minScale, Math.min(width / report.contentWidth, height / report.contentHeight)),
    refits: state.refits + 1, pendingOverflow: overflow, settled: false, moreBelow: false,
  };
}
