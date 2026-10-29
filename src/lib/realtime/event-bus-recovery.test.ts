import { afterEach, expect, it, vi } from "vitest";

function redisPair() {
  const subscriber = {
    isOpen: true,
    isReady: true,
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn().mockResolvedValue("OK"),
    destroy: vi.fn(),
    on: vi.fn(),
  };
  const publisher = {
    isOpen: true,
    isReady: true,
    connect: vi.fn().mockResolvedValue(undefined),
    duplicate: vi.fn(() => subscriber),
    publish: vi.fn().mockResolvedValue(1),
    quit: vi.fn().mockResolvedValue("OK"),
    destroy: vi.fn(),
    on: vi.fn(),
  };
  return { publisher, subscriber };
}

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("redis", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/project-practice/practice-summary-cache", () => ({ invalidateProjectPracticeSummary: mocks.invalidate }));

import {
  closeEventBus,
  initializeEventBus,
  publishCourseEvent,
} from "./event-bus";

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await closeEventBus();
});

it("repairs a dead Redis subscriber even while publishing still works", async () => {
  vi.stubEnv("REDIS_URL", "redis://test.invalid");
  const first = redisPair();
  const replacement = redisPair();
  mocks.createClient
    .mockReturnValueOnce(first.publisher)
    .mockReturnValueOnce(replacement.publisher);
  await initializeEventBus();
  first.subscriber.isReady = false;
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 6_000);

  await publishCourseEvent("course-1", {
    type: "projection-changed",
    courseId: "course-1",
    at: new Date().toISOString(),
  });
  await vi.waitFor(() => expect(mocks.createClient).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(replacement.subscriber.subscribe).toHaveBeenCalledOnce());

  expect(first.publisher.publish).toHaveBeenCalledOnce();
  expect(first.publisher.destroy).toHaveBeenCalledOnce();
  expect(first.subscriber.destroy).toHaveBeenCalledOnce();
});

it("invalidates practice summaries on local and remote final submissions without evicting every draft", async () => {
  mocks.invalidate.mockClear();
  vi.stubEnv("REDIS_URL", "redis://test.invalid");
  const pair = redisPair(); mocks.createClient.mockReturnValue(pair.publisher);
  await initializeEventBus();
  await publishCourseEvent("course", { type: "course-updated", courseId: "course", at: "now",
    payload: { source: "document-finalized", scope: "student", studentId: "student" } });
  expect(mocks.invalidate).toHaveBeenCalledWith("course"); mocks.invalidate.mockClear();
  await publishCourseEvent("course", { type: "course-updated", courseId: "course", at: "now",
    payload: { actionType: "UPSERT_SUBMISSION", stageKey: "make", submissionStatus: "draft" } });
  expect(mocks.invalidate).not.toHaveBeenCalled();
  const receive = pair.subscriber.subscribe.mock.calls[0][1] as (message: string) => void;
  receive(JSON.stringify({ origin: "peer-instance", event: { type: "course-updated", courseId: "other-course", at: "now",
    payload: { source: "code-finalized", scope: "student", studentId: "student" } } }));
  expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith("other-course");
});
