import { afterEach, expect, it, vi } from "vitest";
import {
  beginWorkspaceNavigation, installWorkspacePageTiming, recordWorkspaceRequest,
  scheduleWorkspaceVisibility, summarizePageTimings, PAGE_TIMING_MEASURE,
} from "./workspace-page-timing";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); });

it("groups foreground page outcomes and sources across direct visits, navigation and history without saving destinations", () => {
  let now = 0, nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const measure = vi.fn();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal("performance", { now: () => now, measure, getEntriesByType: () => [], getEntriesByName: () => [] });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const paint = (end: number) => {
    now = end;
    for (let i = 0; i < 2; i++) for (const [id, callback] of [...frames]) { frames.delete(id); callback(now); }
  };

  history.replaceState(null, "", "/teacher/templates?scope=mine");
  installWorkspacePageTiming();
  scheduleWorkspaceVisibility("teacher.templates", "content", true);
  paint(110);
  expect(measure).toHaveBeenCalledWith(PAGE_TIMING_MEASURE, expect.objectContaining({ detail: {
    page: "teacher.templates", navigation: "document", outcome: "content", source: "server", requestStartMs: null, visibleMs: 110,
  } }));
  beginWorkspaceNavigation("/teacher/classes/private-id", "push");
  history.pushState(null, "", "/teacher/classes/private-id");
  now = 130;
  recordWorkspaceRequest("teacher.class");
  now = 135;
  recordWorkspaceRequest("teacher.class"); // Concurrent refresh cannot replace the main request's start.
  scheduleWorkspaceVisibility("teacher.class", "error", false);
  paint(210);
  beginWorkspaceNavigation("/teacher/templates?scope=mine", "traverse");
  history.pushState(null, "", "/teacher/templates?scope=mine");
  scheduleWorkspaceVisibility("teacher.templates", "empty", true);
  paint(240);
  expect(window.coTeachPageTimings?.()).toContainEqual({
    page: "teacher.class", navigation: "client", outcome: "error", source: "api", count: 1, visibleP95Ms: 100, requestStartP95Ms: 20,
  });
  expect(window.coTeachPageTimings?.()).toContainEqual({
    page: "teacher.templates", navigation: "history", outcome: "empty", source: "server", count: 1, visibleP95Ms: 30, requestStartP95Ms: null,
  });
  beginWorkspaceNavigation("/teacher/classes/private-id", "push");
  history.pushState(null, "", "/teacher/classes/private-id");
  scheduleWorkspaceVisibility("teacher.class", "content", false);
  beginWorkspaceNavigation("/teacher/settings", "push"); // An abandoned route never becomes visible.
  paint(270);
  expect(measure).toHaveBeenCalledTimes(3);

  beginWorkspaceNavigation("/teacher/textbooks/private-book", "push");
  history.pushState(null, "", "/teacher/textbooks/private-book");
  history.replaceState(null, "", "/teacher/textbooks/private-book?view=read&section=all");
  scheduleWorkspaceVisibility("teacher.textbook", "content", true);
  paint(300);
  expect(measure).toHaveBeenLastCalledWith(PAGE_TIMING_MEASURE, expect.objectContaining({ detail: {
    page: "teacher.textbook", navigation: "client", outcome: "content", source: "server", requestStartMs: null, visibleMs: 30,
  } }));
  window.dispatchEvent(new Event("pagehide"));
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  paint(325);
  expect(measure).toHaveBeenLastCalledWith(PAGE_TIMING_MEASURE, expect.objectContaining({ detail: {
    page: "teacher.textbook", navigation: "history", outcome: "content", source: "client-state", requestStartMs: null, visibleMs: 25,
  } }));
  window.dispatchEvent(new Event("pagehide"));
  for (const [path, page] of [
    ["new?chapterId=private-chapter", "teacher.assignmentNew"], ["private-id", "teacher.assignment"],
    ["private-id/grading", "teacher.assignmentGrading"], ["private-id/present", "teacher.assignmentPresent"],
    ["private-id/edit", "teacher.assignmentEdit"],
  ] as const) {
    const destination = "/teacher/assignments/" + path;
    beginWorkspaceNavigation(destination, "push");
    history.pushState(null, "", destination);
    const fromServer = page !== "teacher.assignment";
    now += 15;
    if (!fromServer) recordWorkspaceRequest(page);
    scheduleWorkspaceVisibility(page, "content", fromServer);
    paint(now + 10);
    expect(measure).toHaveBeenLastCalledWith(PAGE_TIMING_MEASURE, expect.objectContaining({ detail: {
      page, navigation: "client", outcome: "content", source: fromServer ? "server" : "api",
      requestStartMs: fromServer ? null : 15, visibleMs: 25,
    } }));
  }
  expect(sessionStorage.getItem("coteach.page-timings.v1")).not.toMatch(/private-id|scope=mine|private-book|section=all|private-chapter/);
});

it("uses nearest-rank P95 within each route, source, outcome and navigation group", () => {
  const samples = Array.from({ length: 20 }, (_, i) => ({
    page: "teacher.classes" as const, navigation: "reload" as const, source: "api" as const, outcome: "content" as const,
    visibleMs: (i + 1) * 10, requestStartMs: i + 1,
  }));
  expect(summarizePageTimings(samples)).toMatchObject([{ count: 20, visibleP95Ms: 190, requestStartP95Ms: 19 }]);
});
