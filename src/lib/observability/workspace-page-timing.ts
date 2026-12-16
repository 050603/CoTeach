import { browserAppPathname } from "@/lib/browser/campus-path";

// This module runs before hydration and is also used by the page components.
// Only the active transition keeps its destination URL. Stored samples contain fixed route labels.
const routes = {
  "teacher.assignmentNew": /^\/teacher\/assignments\/new\/?$/,
  "teacher.assignment": /^\/teacher\/assignments\/[^/]+\/?$/,
  "teacher.assignmentGrading": /^\/teacher\/assignments\/[^/]+\/grading\/?$/,
  "teacher.assignmentPresent": /^\/teacher\/assignments\/[^/]+\/present\/?$/,
  "teacher.assignmentEdit": /^\/teacher\/assignments\/[^/]+\/edit\/?$/,
  "teacher.templates": /^\/teacher\/templates\/?$/,
  "teacher.classes": /^\/teacher\/classes\/?$/,
  "teacher.class": /^\/teacher\/classes\/[^/]+\/?$/,
  "teacher.textbooks": /^\/teacher\/textbooks\/?$/,
  "teacher.textbook": /^\/teacher\/textbooks\/[^/]+\/?$/,
  "student.courses": /^\/student\/?$/,
  "student.course": /^\/student\/courses\/[^/]+\/?$/,
  "student.activity": /^\/student\/activities\/[^/]+\/?$/,
};

export type WorkspacePage = keyof typeof routes;
type Navigation = "document" | "reload" | "client" | "history";
export type PageOutcome = "content" | "empty" | "error";
type Sample = {
  page: WorkspacePage;
  navigation: Navigation;
  outcome: PageOutcome;
  source: "server" | "api" | "client-state";
  requestStartMs: number | null;
  visibleMs: number;
};
type Transition = { page: WorkspacePage; destination: string; navigation: Navigation; start: number; request?: number };
const storageKey = "coteach.page-timings.v1";
const sampleLimit = 200;
export const PAGE_TIMING_MEASURE = "coteach.page-visible";

export function summarizePageTimings(samples: Sample[]) {
  const groups = new Map<string, Sample[]>();
  for (const sample of samples) {
    const key = [sample.page, sample.navigation, sample.source, sample.outcome].join("/");
    const group = groups.get(key) ?? [];
    group.push(sample);
    groups.set(key, group);
  }
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? null;
  return [...groups.values()].map(group => {
    const { page, navigation, source, outcome } = group[0];
    return { page, navigation, source, outcome, count: group.length,
      visibleP95Ms: p95(group.map(s => s.visibleMs)),
      requestStartP95Ms: p95(group.flatMap(s => s.requestStartMs === null ? [] : [s.requestStartMs])) };
  });
}

declare global {
  interface Window { coTeachPageTimings?: () => ReturnType<typeof summarizePageTimings> }
}

let active: Transition | null = null;
let click: { destination: string; start: number } | null = null;
let lastView: { destination: string; page: WorkspacePage; outcome: PageOutcome } | null = null;
let samples: Sample[] | undefined;

function historySamples() {
  if (samples) return samples;
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(stored)) samples = stored.slice(-sampleLimit).filter(s => s && Object.hasOwn(routes, s.page)
      && ["document", "reload", "client", "history"].includes(s.navigation) && ["server", "api", "client-state"].includes(s.source)
      && ["content", "empty", "error"].includes(s.outcome) && Number.isFinite(s.visibleMs)
      && (s.requestStartMs === null || Number.isFinite(s.requestStartMs)));
  } catch { /* Private browsing may disable storage. */ }
  return samples ??= [];
}

function pageDestination(page: WorkspacePage, url: Pick<URL, "pathname" | "search">) {
  // The textbook reader restores its view and section in the URL after hydration.
  const path = browserAppPathname(url.pathname);
  return page === "teacher.textbook" ? path : path + url.search;
}

function begin(url: URL, navigation: Navigation, start: number) {
  const page = (Object.keys(routes) as WorkspacePage[]).find(key => routes[key].test(browserAppPathname(url.pathname)));
  active = page && !document.hidden ? { page, destination: pageDestination(page, url), navigation, start } : null;
}

export function beginWorkspaceNavigation(href: string, type: "push" | "replace" | "traverse") {
  const url = new URL(href, location.href);
  const now = performance.now();
  const fromClick = type !== "traverse" && click && click.destination === browserAppPathname(url.pathname) + url.search && now - click.start < 1500;
  begin(url, type === "traverse" ? "history" : "client", fromClick && click ? click.start : now);
  click = null;
}

function matches(page: WorkspacePage) {
  return active?.page === page && active.destination === pageDestination(page, location);
}

export function recordWorkspaceRequest(page: WorkspacePage) {
  if (active && matches(page) && active.request === undefined) active.request = performance.now();
}

/** Two frames allow the committed content a foreground paint opportunity. */
export function scheduleWorkspaceVisibility(page: WorkspacePage, outcome: PageOutcome, serverData: boolean) {
  const transition = active;
  if (!transition || !matches(page) || document.hidden) return;
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
    if (active !== transition || !matches(page) || document.hidden) return;
    const end = performance.now();
    const { start, request, navigation, destination } = transition;
    const sample: Sample = { page, navigation, outcome, source: request !== undefined ? "api" : serverData ? "server" : "client-state",
      requestStartMs: request === undefined ? null : Math.round(request - start), visibleMs: Math.round(end - start) };
    active = null;
    lastView = { destination, page, outcome };
    const history = historySamples();
    history.push(sample);
    if (history.length > sampleLimit) history.shift();
    try {
      if (performance.getEntriesByName(PAGE_TIMING_MEASURE).length >= sampleLimit) performance.clearMeasures(PAGE_TIMING_MEASURE);
      performance.measure(PAGE_TIMING_MEASURE, { start, end, detail: sample });
    } catch { /* Older browsers can still use the tab summary. */ }
  }); });
  return () => cancelAnimationFrame(frame);
}

export function installWorkspacePageTiming() {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  begin(new URL(location.href), nav?.type === "back_forward" ? "history" : nav?.type === "reload" ? "reload" : "document", 0);
  window.coTeachPageTimings = () => summarizePageTimings(historySamples());
  document.addEventListener("click", event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!link || link.origin !== location.origin || link.target && link.target !== "_self") return;
    click = { destination: browserAppPathname(link.pathname) + link.search, start: performance.now() };
  }, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) active = null; });
  window.addEventListener("pagehide", () => {
    if (samples) try { sessionStorage.setItem(storageKey, JSON.stringify(samples)); } catch { /* unavailable storage */ }
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted || !lastView || lastView.destination !== pageDestination(lastView.page, location)) return;
    // Other documents in this tab may have added new samples before BFCache restoration.
    samples = undefined;
    begin(new URL(location.href), "history", performance.now());
    scheduleWorkspaceVisibility(lastView.page, lastView.outcome, false);
  });
}
