import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course, TeacherResourceProjection } from "@/lib/session/types";
import { useInteractionSyncStore } from "@openmaic/lib/store/interaction-sync";

const session = vi.hoisted(() => ({ setUiState: vi.fn(), addActivity: vi.fn(), owns: true }));
vi.mock("@/lib/session/store", () => ({ useSession: () => session }));
vi.mock("@/lib/realtime/projection-controller", () => ({ ownsProjection: () => session.owns, projectionClientId: () => "mine" }));

import { useKnowledgeReviewProjection } from "./use-knowledge-review-projection";

function fixture(): Course {
  return { id: "course", status: "teaching", aiLearningClassroomId: "classroom", uiState: {
    teacherResourceProjection: { classroomId: "classroom", sceneId: "interactive", sceneType: "interactive",
      stageKey: "ai-learning", title: "互动补讲", startedAt: "2026-11-09T00:00:00.000Z", mode: "forced", interactionState: null },
    projectionController: { clientId: "mine", teacherId: "teacher" },
  } } as unknown as Course;
}

beforeEach(() => {
  session.setUiState.mockReset(); session.owns = true;
  useInteractionSyncStore.setState({ states: {}, versions: {} });
});
afterEach(cleanup);

describe("knowledge review interactive projection", () => {
  it("forwards the controlling teacher's interactive changes to students", () => {
    const course = fixture();
    renderHook(() => useKnowledgeReviewProjection(course, true));
    const interactionState = { slider: { value: "73" } };
    act(() => useInteractionSyncStore.getState().broadcast("interactive", interactionState));
    expect(session.setUiState).toHaveBeenCalledWith("course", { teacherResourceProjection: expect.objectContaining({ interactionState, sceneId: "interactive", version: 1 }) });
  });

  it.each(["inactive", "other-controller", "other-scene", "slide", "other-classroom"] as const)("does not forward %s interaction", (reason) => {
    const course = fixture();
    const projection = course.uiState!.teacherResourceProjection as TeacherResourceProjection;
    if (reason === "other-controller") session.owns = false;
    if (reason === "slide") projection.sceneType = "slide";
    if (reason === "other-classroom") projection.classroomId = "elsewhere";
    renderHook(() => useKnowledgeReviewProjection(course, reason !== "inactive"));
    act(() => useInteractionSyncStore.getState().broadcast(reason === "other-scene" ? "elsewhere" : "interactive", { slider: { value: "73" } }));
    expect(session.setUiState).not.toHaveBeenCalled();
  });

  it("preserves saved interaction before a local broadcast and skips unchanged states", () => {
    const course = fixture();
    const interactionState = { slider: { value: "73" } };
    course.uiState!.teacherResourceProjection!.interactionState = interactionState;
    renderHook(() => useKnowledgeReviewProjection(course, true));
    expect(session.setUiState).not.toHaveBeenCalled();
    act(() => useInteractionSyncStore.getState().broadcast("interactive", structuredClone(interactionState)));
    expect(session.setUiState).not.toHaveBeenCalled();
  });
});
