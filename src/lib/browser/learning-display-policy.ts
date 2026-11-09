/** Browser readings, in their original CSS/DIP units; do not pre-scale by DPR. */
export type LearningDisplaySnapshot = {
  userAgent: string;
  userAgentDataMobile?: boolean;
  platform?: string;
  maxTouchPoints?: number;
  pointerCoarse?: boolean;
  screenWidth?: number;
  screenHeight?: number;
  innerWidth?: number;
  innerHeight?: number;
  outerWidth?: number;
  outerHeight?: number;
  visualViewportScale?: number;
  /** Deliberately not used as a zoom factor: it also includes OS/display scale. */
  devicePixelRatio?: number;
  displayMode?: "browser" | "standalone" | "fullscreen";
};

export type LearningDisplayIssue = { kind: "phone" } | { kind: "zoom"; percent: number };

// Browser menu zoom factors. Unknown/custom factors remain unknown rather than
// turning a browser sidebar's arbitrary width into an apparent zoom percentage.
const PAGE_ZOOM_FACTORS = [0.25, 0.3, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.2, 1.25, 4 / 3, 1.5, 1.7, 1.75, 2, 2.4, 2.5, 3, 4, 5];
const TABLET_SHORT_EDGE = 600;

function positive(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function screenShortEdge(snapshot: LearningDisplaySnapshot) {
  return positive(snapshot.screenWidth) && positive(snapshot.screenHeight)
    ? Math.min(snapshot.screenWidth, snapshot.screenHeight)
    : undefined;
}

function isTablet(snapshot: LearningDisplaySnapshot) {
  const ua = snapshot.userAgent;
  // iPadOS can advertise a Macintosh UA. A narrow split-view window is still
  // an iPad; neither window width nor its pinch zoom should classify it a phone.
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua)) return true;
  if ((/Macintosh/i.test(ua) || snapshot.platform === "MacIntel") && (snapshot.maxTouchPoints ?? 0) > 1) return true;
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return true;
  const shortEdge = screenShortEdge(snapshot);
  return !/iPhone|iPod|Windows Phone|IEMobile/i.test(ua)
    && (snapshot.maxTouchPoints ?? 0) > 0
    && shortEdge !== undefined && shortEdge >= TABLET_SHORT_EDGE
    && (snapshot.userAgentDataMobile === true || /Android.*Mobile/i.test(ua));
}

function isPhone(snapshot: LearningDisplaySnapshot) {
  const ua = snapshot.userAgent;
  if (/iPhone|iPod|Windows Phone|IEMobile|BlackBerry|BB10/i.test(ua)) return true;
  const shortEdge = screenShortEdge(snapshot);
  const phoneSizedScreen = shortEdge === undefined || shortEdge < TABLET_SHORT_EDGE;
  if (snapshot.userAgentDataMobile === true && phoneSizedScreen) return true;
  if (/\bMobile\b/i.test(ua) && phoneSizedScreen) return true;
  // Some phone browsers request a desktop UA. Screen dimensions plus touch
  // capability can still identify a small mobile device, without penalizing a
  // desktop window merely resized to 390 px. An explicit desktop UA-CH result
  // takes precedence over this fallback.
  return snapshot.userAgentDataMobile !== false && shortEdge !== undefined
    && shortEdge < TABLET_SHORT_EDGE && (snapshot.maxTouchPoints ?? 0) > 1
    && snapshot.pointerCoarse === true;
}

function isDesktop(snapshot: LearningDisplaySnapshot) {
  return /Windows NT|Macintosh|\bX11\b|\bCrOS\b|Linux (?:x86_64|i[3-6]86)/i.test(snapshot.userAgent)
    || /^(?:Win32|Win64|MacIntel|Linux x86_64)$/i.test(snapshot.platform ?? "");
}

function inferPageZoom(snapshot: LearningDisplaySnapshot): number | undefined {
  // The following geometry inference is limited to desktop Chromium/Firefox.
  // Safari and privacy-reduced/spoofed geometry do not establish page zoom.
  if (!/(?:Chrome|Chromium|Edg|Firefox)\//i.test(snapshot.userAgent)) return undefined;
  const { innerWidth, innerHeight, outerWidth, outerHeight } = snapshot;
  if (![innerWidth, innerHeight, outerWidth, outerHeight].every(positive)) return undefined;
  const width = innerWidth!, height = innerHeight!, frameWidth = outerWidth!, frameHeight = outerHeight!;
  if (width < 160 || height < 120 || frameWidth < 240 || frameHeight < 240
    || Math.max(width, height, frameWidth, frameHeight) > 32768) return undefined;

  const mode = snapshot.displayMode ?? "browser";
  const candidates = PAGE_ZOOM_FACTORS.filter(factor => {
    const horizontalChrome = frameWidth - width * factor;
    const verticalChrome = frameHeight - height * factor;
    // A normal browser can have small window borders; a large unexplained
    // horizontal gap is a sidebar or docked DevTools, not evidence of zoom.
    if (horizontalChrome < -2 || horizontalChrome > (mode === "fullscreen" ? 2 : 24)) return false;
    if (mode === "fullscreen") return Math.abs(verticalChrome) <= 2;
    if (mode === "standalone") return verticalChrome >= -2 && verticalChrome <= 64;
    // Validate both axes. A sidebar normally leaves the full content height,
    // causing a negative/implausibly small inferred toolbar at its fake factor.
    // Large bottom-docked DevTools leaves an implausibly tall toolbar instead.
    return verticalChrome >= 56 && verticalChrome <= 144;
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * Return only an actionable display issue; null also means "cannot determine".
 * This is a conservative browser heuristic, not a browser-zoom API. A sidebar
 * combined with other browser chrome can be geometrically indistinguishable
 * from page zoom. Unsupported or inconsistent readings must stay unblocked.
 *
 * DPR mixes OS/display density and page zoom, while VisualViewport.scale
 * measures pinch zoom. No first-visit DPR baseline or permission prompt is used.
 * https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio
 * https://developer.mozilla.org/en-US/docs/Web/API/Window/outerWidth
 * https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport/scale
 */
export function getLearningDisplayIssue(snapshot: LearningDisplaySnapshot): LearningDisplayIssue | null {
  if (isTablet(snapshot)) return null;
  if (isPhone(snapshot)) return { kind: "phone" };
  if (!isDesktop(snapshot)) return null;

  const pinch = snapshot.visualViewportScale;
  if (positive(pinch) && Math.abs(pinch - 1) > 0.02 && pinch >= 0.25 && pinch <= 5) {
    return { kind: "zoom", percent: Math.round(pinch * 100) };
  }
  const pageZoom = inferPageZoom(snapshot);
  return pageZoom !== undefined && Math.abs(pageZoom - 1) > 0.02
    ? { kind: "zoom", percent: Math.round(pageZoom * 100) }
    : null;
}
