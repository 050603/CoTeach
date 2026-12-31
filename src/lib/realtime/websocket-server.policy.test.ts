// @vitest-environment node

import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkDistributedRateLimit } from "@/lib/auth/distributed-rate-limit";
import { hasCurrentSessionVersion } from "@/lib/auth/session-version";
import { canAccessLegacyCourse } from "@/lib/platform/access";
import { subscribeCourseEvents, unsubscribeCourseEvents, type RealtimeEvent, type RealtimeEventHandler } from "./event-bus";
import { closeWebSocketServer, startWebSocketServer } from "./websocket-server";

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class MockServer extends EventEmitter {
    clients = new Set();
    constructor(readonly options: unknown) {
      super();
      void Promise.resolve().then(() => this.emit("listening"));
    }
    close(callback: () => void) { this.emit("close"); callback(); }
  }
  return { WebSocketServer: MockServer, WebSocket: { OPEN: 1 } };
});
vi.mock("@/lib/auth/session", () => ({
  verifyToken: vi.fn(async (token: string) => ({ sub: token, role: "student", sv: 1 })),
}));
vi.mock("@/lib/auth/deployment", () => ({ authCookieName: (role: string) => `${role}_session` }));
vi.mock("@/lib/auth/session-version", () => ({ hasCurrentSessionVersion: vi.fn(async () => true) }));
vi.mock("@/lib/platform/access", () => ({ canAccessLegacyCourse: vi.fn(async () => true) }));
vi.mock("@/lib/network/request-origin", () => ({ isAllowedBrowserOrigin: vi.fn(() => true) }));
vi.mock("@/lib/auth/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ allowed: true, remaining: 19, retryAfterMs: 0 })),
}));
vi.mock("./event-bus", () => ({ subscribeCourseEvents: vi.fn(), unsubscribeCourseEvents: vi.fn() }));
vi.mock("@/lib/observability/metrics", () => ({ websocketConnectionsActive: { inc: vi.fn(), dec: vi.fn() } }));

class MockSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  send = vi.fn();
  ping = vi.fn();
  close = vi.fn(() => { this.readyState = 2; });
  terminate = vi.fn(() => { this.readyState = 3; this.emit("close"); });
}

type MockServer = EventEmitter & {
  options: { verifyClient: (info: { req: IncomingMessage }, done: (allowed: boolean) => void) => void };
};

describe("WebSocket connection protection", () => {
  let server: MockServer;
  let sockets: MockSocket[];

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubEnv("OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP", "1000");
    sockets = [];
    server = await startWebSocketServer(0) as unknown as MockServer;
  });
  afterEach(async () => {
    for (const socket of sockets) {
      if (socket.readyState !== 3) socket.terminate();
    }
    await closeWebSocketServer();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  function request(identity: string, ip = "127.0.0.1"): IncomingMessage {
    return {
      url: "/ws?role=student",
      headers: { cookie: `student_session=${identity}` },
      socket: { remoteAddress: ip },
    } as IncomingMessage;
  }
  async function authorize(req: IncomingMessage): Promise<boolean> {
    return new Promise(resolve => server.options.verifyClient({ req }, resolve));
  }
  function attach(req: IncomingMessage): MockSocket {
    const socket = new MockSocket();
    sockets.push(socket);
    server.emit("connection", socket, req);
    return socket;
  }
  async function connect(identity: string, ip?: string): Promise<MockSocket> {
    const req = request(identity, ip);
    expect(await authorize(req)).toBe(true);
    return attach(req);
  }
  function requestSubscription(socket: MockSocket, courseId: string) {
    socket.emit("message", Buffer.from(JSON.stringify({ type: "subscribe", courseId })));
  }
  async function subscribe(socket: MockSocket, courseId = "classroom"): Promise<RealtimeEventHandler> {
    requestSubscription(socket, courseId);
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribeCourseEvents).toHaveBeenLastCalledWith(courseId, expect.any(Function));
    return vi.mocked(subscribeCourseEvents).mock.calls.at(-1)![1];
  }

  it.each(["allowed", "denied", "failed"])("ignores a superseded %s authorization even after switching back", async outcome => {
    const socket = await connect("student-1");
    const first = await subscribe(socket, "A");
    const old = Promise.withResolvers<boolean>();
    vi.mocked(canAccessLegacyCourse).mockReturnValueOnce(old.promise);
    requestSubscription(socket, "B");
    expect(unsubscribeCourseEvents).toHaveBeenCalledWith("A", first);
    socket.send.mockClear();
    const event: RealtimeEvent = { type: "projection-changed", courseId: "A", at: new Date().toISOString() };
    first(event);
    expect(socket.send).not.toHaveBeenCalled();
    const latest = await subscribe(socket, "A");
    if (outcome === "failed") old.reject(new Error("stale read"));
    else old.resolve(outcome === "allowed");
    await vi.advanceTimersByTimeAsync(0);
    first(event);
    latest({ ...event, courseId: "B" });
    latest({ ...event, payload: { scope: "student", studentId: "other-student" } });
    latest(event);
    expect(socket.close).not.toHaveBeenCalled();
    expect(subscribeCourseEvents).toHaveBeenCalledTimes(2);
    expect(socket.send.mock.calls.map(([value]) => JSON.parse(value))).toEqual([
      { type: "subscribed", courseId: "A" }, { type: "course-event", courseId: "A", event },
    ]);
  });

  it.each(["denied", "failed"])("ignores a %s check for a former course and enforces revocation in the current one", async outcome => {
    const socket = await connect("student-1");
    await subscribe(socket, "A");
    const old = Promise.withResolvers<boolean>();
    vi.mocked(canAccessLegacyCourse).mockReturnValueOnce(old.promise);
    await vi.advanceTimersByTimeAsync(30_000);
    await subscribe(socket, "B");
    if (outcome === "failed") old.reject(new Error("stale read"));
    else old.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.close).not.toHaveBeenCalled();
    vi.mocked(canAccessLegacyCourse).mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.close).toHaveBeenCalledWith(4003, "COURSE_FORBIDDEN");
  });

  it("applies pending session revocation to the entire socket after a switch", async () => {
    const socket = await connect("student-1");
    await subscribe(socket, "A");
    const session = Promise.withResolvers<boolean>();
    vi.mocked(hasCurrentSessionVersion).mockReturnValueOnce(session.promise);
    await vi.advanceTimersByTimeAsync(30_000);
    await subscribe(socket, "B");
    session.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.close).toHaveBeenCalledWith(4001, "SESSION_REVOKED");
  });

  it("keeps the session-revoked close reason when both checks deny access", async () => {
    const socket = await connect("student-1");
    await subscribe(socket);
    const session = Promise.withResolvers<boolean>();
    vi.mocked(hasCurrentSessionVersion).mockReturnValueOnce(session.promise);
    vi.mocked(canAccessLegacyCourse).mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(30_000);
    session.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.close).toHaveBeenCalledExactlyOnceWith(4001, "SESSION_REVOKED");
  });

  it("enforces the configured IP ceiling independently of identity and releases closed slots", async () => {
    vi.stubEnv("OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP", "2");
    const first = await connect("student-1");
    await connect("student-2");
    expect(await authorize(request("student-3"))).toBe(false);
    await connect("student-3", "127.0.0.2");
    first.terminate();
    await connect("student-4");
  });

  it("defaults to exactly 1000 connections using mocked sockets", async () => {
    vi.stubEnv("OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP", "");
    for (let index = 0; index < 1000; index += 1) await connect(`student-${index}`);
    expect(await authorize(request("student-over-limit"))).toBe(false);
  });

  it("retains three connections per identity and the 20 per minute connection rate limit", async () => {
    await connect("same-student");
    await connect("same-student");
    await connect("same-student");
    expect(await authorize(request("same-student"))).toBe(false);
    expect(checkDistributedRateLimit).toHaveBeenLastCalledWith({
      namespace: "websocket-connect", key: "127.0.0.1:same-student", limit: 20, windowSeconds: 60,
    });
    vi.mocked(checkDistributedRateLimit).mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterMs: 60_000 });
    expect(await authorize(request("another-student"))).toBe(false);
  });

  it("rechecks the ceiling after concurrent asynchronous upgrade authorization", async () => {
    vi.stubEnv("OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP", "1");
    const first = request("student-1");
    const second = request("student-2");
    expect(await Promise.all([authorize(first), authorize(second)])).toEqual([true, true]);
    expect(attach(first).close).not.toHaveBeenCalled();
    expect(attach(second).close).toHaveBeenCalledWith(1013, "CONNECTION_LIMIT");
  });

  it.each(["", "invalid", "0", "-1", "1.5"])("uses the campus default when configured with %j", async configured => {
    vi.stubEnv("OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP", configured);
    await connect("student-1");
    await connect("student-2");
    expect(await authorize(request("student-3"))).toBe(true);
  });

  it("allows the 1 MiB boundary and unsubscribes immediately above it without queuing another message", async () => {
    const socket = await connect("student-1");
    const handler = await subscribe(socket);
    socket.send.mockClear();
    socket.bufferedAmount = 1024 * 1024;
    const event: RealtimeEvent = { type: "course-updated", courseId: "classroom", at: "2026-10-29T00:00:00Z" };
    handler(event);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(socket.close).not.toHaveBeenCalled();
    socket.bufferedAmount += 1;
    handler(event);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(1013, "SLOW_CONSUMER");
    expect(unsubscribeCourseEvents).toHaveBeenCalledWith("classroom", handler);
    handler(event);
    expect(socket.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(socket.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.terminate).toHaveBeenCalledTimes(1);
  });

  it("closes when a send crosses the buffer limit and cancels the termination timer after closing", async () => {
    const socket = await connect("student-1");
    const handler = await subscribe(socket);
    socket.send.mockImplementationOnce(() => { socket.bufferedAmount = 1024 * 1024 + 1; });
    handler({ type: "course-updated", courseId: "classroom", at: "2026-10-29T00:00:00Z" });
    expect(socket.close).toHaveBeenCalledWith(1013, "SLOW_CONSUMER");
    socket.readyState = 3;
    socket.emit("close");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(socket.terminate).not.toHaveBeenCalled();
  });

  it("disconnects a stalled connection on heartbeat even without new events", async () => {
    const socket = await connect("student-1");
    socket.bufferedAmount = 1024 * 1024 + 1;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.close).toHaveBeenCalledWith(1013, "SLOW_CONSUMER");
    expect(socket.ping).not.toHaveBeenCalled();
  });
});
