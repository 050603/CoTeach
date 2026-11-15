import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notifyProjectPracticeInvalidated, PROJECT_PRACTICE_SCOPE_STALE_EVENT } from "@/lib/browser/project-practice-invalidation";
import type { Course } from "@/lib/session/types";
import { useProjectPracticeStudentDetail, useProjectPracticeSummary } from "./use-project-practice-read";

const course = { id: "course", currentStageIndex: 2 } as Course;
const summary = (courseId = "course") => ({ courseId, stageIndex: 2, stageVersion: 1, generatedAt: "2026-10-29", rows: [] });
const detail = (studentId: string) => ({ ...summary(), row: { student: { id: studentId } } });
const tick = async (milliseconds = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); }); };
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(document, "hidden", "get").mockReturnValue(false); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("loads only the summary endpoint and merges ordinary hints into its five-second cadence", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(summary())); vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook(({ value }) => useProjectPracticeSummary(value, true), { initialProps: { value: course } });
  await tick(); expect(result.current.data?.rows).toEqual([]);
  expect(String(fetch.mock.calls[0][0])).toContain("/project-practice/summary?stageIndex=2");
  rerender({ value: { ...course, version: 10 } });
  for (let i = 0; i < 4; i++) {
    await tick(1_000);
    act(() => notifyProjectPracticeInvalidated({ courseId: course.id, immediate: false }));
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  await tick(1_000); expect(fetch).toHaveBeenCalledTimes(2);
});

it("reads only the selected student on opening and bypasses two-second spacing for that student's submission", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(detail("s1"))); vi.stubGlobal("fetch", fetch);
  renderHook(() => useProjectPracticeStudentDetail(course, "s1", true));
  await tick(); expect(String(fetch.mock.calls[0][0])).toContain("/students/s1?stageIndex=2");
  act(() => notifyProjectPracticeInvalidated({ courseId: course.id, studentId: "s2", immediate: true }));
  await tick(100); expect(fetch).toHaveBeenCalledTimes(1);
  act(() => {
    notifyProjectPracticeInvalidated({ courseId: course.id, studentId: "s1", immediate: true });
    notifyProjectPracticeInvalidated({ courseId: course.id, studentId: "s1", immediate: true });
  });
  await tick(); expect(fetch).toHaveBeenCalledTimes(2);
  await tick(1_999); expect(fetch).toHaveBeenCalledTimes(2);
  await tick(1); expect(fetch).toHaveBeenCalledTimes(3);
});

it("pauses hidden and inactive panels and checks immediately when the panel returns", async () => {
  const hidden = vi.spyOn(document, "hidden", "get");
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(summary())); vi.stubGlobal("fetch", fetch);
  const { rerender } = renderHook(({ active }) => useProjectPracticeSummary(course, active), { initialProps: { active: true } });
  await tick(); expect(fetch).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(true); act(() => document.dispatchEvent(new Event("visibilitychange")));
  await tick(30_000); expect(fetch).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false); act(() => document.dispatchEvent(new Event("visibilitychange")));
  await tick(); expect(fetch).toHaveBeenCalledTimes(2);
  rerender({ active: false }); await tick(30_000); expect(fetch).toHaveBeenCalledTimes(2);
  rerender({ active: true }); await tick(); expect(fetch).toHaveBeenCalledTimes(3);
});

it("drops a previous student's response and clears inaccessible data without retrying revoked access", async () => {
  let finishOld!: (response: Response) => void;
  const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finishOld = resolve; }))
    .mockResolvedValueOnce(Response.json(detail("s2")))
    .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook(({ student }) => useProjectPracticeStudentDetail(course, student, true), { initialProps: { student: "s1" } });
  await tick(); rerender({ student: "s2" });
  expect(result.current.data).toBeUndefined(); await tick();
  expect(result.current.data?.row.student.id).toBe("s2");
  finishOld(Response.json(detail("s1"))); await tick();
  expect(result.current.data?.row.student.id).toBe("s2");
  act(() => notifyProjectPracticeInvalidated({ courseId: course.id, studentId: "s2", immediate: true }));
  await tick(); expect(result.current.data).toBeUndefined(); expect(result.current.error).toContain("不可访问");
  await tick(20_000); expect(fetch).toHaveBeenCalledTimes(3);
});

it("drops an old classroom snapshot before another classroom finishes loading", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(summary())).mockResolvedValueOnce(Response.json(summary("other")));
  vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook(({ value }) => useProjectPracticeSummary(value, true), { initialProps: { value: course } });
  await tick(); expect(result.current.data?.courseId).toBe("course");
  rerender({ value: { ...course, id: "other" } }); expect(result.current.data).toBeUndefined();
  await tick(); expect(result.current.data?.courseId).toBe("other");
});

it.each([401, 403, 404])("rechecks the same authorized student scope only on explicit retry after HTTP %i", async status => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(detail("s1")))
    .mockResolvedValueOnce(new Response("Denied", { status }))
    .mockResolvedValueOnce(new Response("Still denied", { status }))
    .mockResolvedValueOnce(Response.json(detail("s1")));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useProjectPracticeStudentDetail(course, "s1", true));
  await tick();
  expect(result.current.data?.row.student.id).toBe("s1");
  act(() => notifyProjectPracticeInvalidated({ courseId: course.id, studentId: "s1", immediate: true }));
  await tick();
  expect(result.current.data).toBeUndefined();
  act(() => { window.dispatchEvent(new Event("focus")); });
  await tick(10_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  act(() => result.current.refresh());
  await tick();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(result.current.data).toBeUndefined();
  expect(result.current.error).toContain("不可访问");
  await tick(10_000);
  expect(fetch).toHaveBeenCalledTimes(3);
  act(() => result.current.refresh());
  await tick();
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(result.current.data?.row.student.id).toBe("s1");
  expect(result.current.error).toBe("");
  for (const [url, options] of fetch.mock.calls) {
    expect(url).toBe("/api/courses/course/project-practice/students/s1?stageIndex=2&stageVersion=1");
    expect(options.headers["X-OpenPBL-Role"]).toBe("teacher");
    expect(options.method ?? "GET").toBe("GET");
  }
});

it("reconciles a conflicting stage version once and resets the read scope even at the same stage index", async () => {
  const stale = vi.fn(); window.addEventListener(PROJECT_PRACTICE_SCOPE_STALE_EVENT, stale);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(summary()))
    .mockResolvedValueOnce(Response.json({ message: "Stage changed" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...summary(), stageVersion: 2 }));
  vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook(({ value }) => useProjectPracticeSummary(value, true), { initialProps: { value: course } });
  await tick(); expect(result.current.data).toBeDefined();
  act(() => notifyProjectPracticeInvalidated({ courseId: course.id, immediate: true }));
  await tick(); expect(result.current.data).toBeUndefined(); expect(stale).toHaveBeenCalledTimes(1);
  await tick(20_000); expect(fetch).toHaveBeenCalledTimes(2); expect(stale).toHaveBeenCalledTimes(1);
  rerender({ value: { ...course, stageVersion: 2 } });
  await tick(); expect(result.current.data?.stageVersion).toBe(2);
  window.removeEventListener(PROJECT_PRACTICE_SCOPE_STALE_EVENT, stale);
});
