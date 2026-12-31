import { isTeacherRole } from "@/lib/auth/roles";
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import {
  verifyToken,
  type AuthClaims,
  type AuthRole,
} from "@/lib/auth/session";
import { authCookieName } from "@/lib/auth/deployment";
import {
  subscribeCourseEvents,
  unsubscribeCourseEvents,
  type RealtimeEvent,
  type RealtimeEventHandler,
} from "./event-bus";
import { checkDistributedRateLimit } from "@/lib/auth/distributed-rate-limit";
import { hasCurrentSessionVersion } from "@/lib/auth/session-version";
import { websocketConnectionsActive } from "@/lib/observability/metrics";
import { shouldDeliverMutationToStudent } from "./event-visibility";
import { isAllowedBrowserOrigin } from "@/lib/network/request-origin";
import { canAccessLegacyCourse } from "@/lib/platform/access";

const PING_INTERVAL_MS = 30_000;
const CONNECTION_TIMEOUT_MS = 90_000;
const MAX_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 1_000;
const MAX_CONNECTIONS_PER_IDENTITY = 3;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const SLOW_CONNECTION_CLOSE_TIMEOUT_MS = 5_000;
import { webSocketLifecycle as lifecycle } from "./websocket-lifecycle";
const upgradeClaims = new WeakMap<IncomingMessage, AuthClaims>();
const connectionCounts = new Map<string, number>();
const identityConnectionCounts = new Map<string, number>();

interface ClientState {
  claims: AuthClaims;
  courseId?: string;
  handler?: RealtimeEventHandler;
  lastPongAt: number;
}

function maxConnectionsPerIp(): number {
  const configured = Number(process.env.OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_MAX_CONNECTIONS_PER_IP;
}

function hasConnectionCapacity(claims: AuthClaims, ip: string): boolean {
  return (connectionCounts.get(ip) ?? 0) < maxConnectionsPerIp()
    && (identityConnectionCounts.get(claims.sub!) ?? 0) < MAX_CONNECTIONS_PER_IDENTITY;
}

function readCookie(headerValue: string | undefined, name: string): string | null {
  for (const part of (headerValue ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}

function requestedRole(req: IncomingMessage): AuthRole | null {
  const url = new URL(req.url ?? "/", "http://websocket.internal");
  const role = url.searchParams.get("role");
  return isTeacherRole(role) || role === "student" ? role : null;
}

async function authenticate(req: IncomingMessage): Promise<AuthClaims | null> {
  const role = requestedRole(req);
  if (!role) return null;
  const cookieName = authCookieName(role);
  const token = readCookie(req.headers.cookie, cookieName);
  if (!token) return null;
  const claims = await verifyToken(token);
  return claims && (role === "teacher" ? isTeacherRole(claims.role) : claims.role === role) && (await hasCurrentSessionVersion(claims))
    ? claims
    : null;
}

async function authorizeUpgrade(req: IncomingMessage): Promise<AuthClaims | null> {
  if (!hasAllowedOrigin(req)) return null;
  const claims = await authenticate(req);
  if (!claims) return null;
  const ip = clientIp(req);
  if (!hasConnectionCapacity(claims, ip)) return null;
  const limit = await checkDistributedRateLimit({
    namespace: "websocket-connect",
    key: `${ip}:${claims.sub}`,
    limit: 20,
    windowSeconds: 60,
  });
  return limit.allowed ? claims : null;
}

function parseCourseId(raw: WebSocket.RawData): string | null {
  try {
    const message = JSON.parse(raw.toString("utf8")) as {
      type?: unknown;
      courseId?: unknown;
    };
    return message.type === "subscribe" &&
      typeof message.courseId === "string" &&
      message.courseId.length > 0
      ? message.courseId
      : null;
  } catch {
    return null;
  }
}

async function canSubscribe(claims: AuthClaims, courseId: string): Promise<boolean> {
  // Use the same offering, chapter and activity gate as HTTP/SSE. This also
  // lets the ping loop revoke an already subscribed socket when a teacher
  // locks an activity, removes an enrollment, or ends the teaching class.
  return canAccessLegacyCourse(claims, courseId, "read");
}

function unsubscribe(state: ClientState): void {
  if (state.courseId && state.handler) {
    unsubscribeCourseEvents(state.courseId, state.handler);
  }
  state.courseId = undefined;
  state.handler = undefined;
}

function attachClient(ws: WebSocket, claims: AuthClaims, ip: string): void {
  const state: ClientState = { claims, lastPongAt: Date.now() };
  let subscriptionRevision = 0;
  const isCurrentSubscription = (revision: number) =>
    revision === subscriptionRevision && ws.readyState === WebSocket.OPEN;
  let slowConnectionCloseTimer: ReturnType<typeof setTimeout> | undefined;
  const disconnectSlowClient = (): boolean => {
    if (ws.bufferedAmount <= MAX_BUFFERED_BYTES) return false;
    // Stop adding invalidations immediately, even if the close frame itself
    // cannot drain. The client reconnects and recovers with its event cursor.
    unsubscribe(state);
    slowConnectionCloseTimer ??= setTimeout(() => ws.terminate(), SLOW_CONNECTION_CLOSE_TIMEOUT_MS);
    slowConnectionCloseTimer.unref?.();
    ws.close(1013, "SLOW_CONSUMER");
    return true;
  };
  const sendJson = (message: unknown): void => {
    if (ws.readyState !== WebSocket.OPEN || disconnectSlowClient()) return;
    ws.send(JSON.stringify(message));
    disconnectSlowClient();
  };
  connectionCounts.set(ip, (connectionCounts.get(ip) ?? 0) + 1);
  websocketConnectionsActive.inc();
  identityConnectionCounts.set(
    claims.sub!,
    (identityConnectionCounts.get(claims.sub!) ?? 0) + 1,
  );

  ws.on("message", async (raw) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const courseId = parseCourseId(raw);
    if (!courseId) {
      sendJson({ type: "error", code: "INVALID_MESSAGE" });
      return;
    }
    // The next subscription supersedes the old one immediately. An older
    // authorization may finish after a switch, even after an A → B → A switch.
    const revision = ++subscriptionRevision;
    unsubscribe(state);
    let allowed: boolean;
    try { allowed = await canSubscribe(state.claims, courseId); }
    catch {
      if (!isCurrentSubscription(revision)) return;
      sendJson({ type: "error", code: "SERVICE_UNAVAILABLE" });
      ws.close(1011, "SERVICE_UNAVAILABLE");
      return;
    }
    if (!isCurrentSubscription(revision)) return;
    if (!allowed) {
      sendJson({ type: "error", code: "COURSE_FORBIDDEN" });
      ws.close(4003, "COURSE_FORBIDDEN");
      return;
    }

    state.courseId = courseId;
    state.handler = (event: RealtimeEvent) => {
      if (event.courseId !== courseId || !isCurrentSubscription(revision)) return;
      if (
        state.claims.role === "student"
        && !shouldDeliverMutationToStudent({
          actionType: event.payload?.actionType,
          scope: event.payload?.scope === "student" ? "student" : "course",
          targetStudentId: typeof event.payload?.studentId === "string"
            ? event.payload.studentId
            : undefined,
        }, state.claims.sub ?? "")
      ) {
        return;
      }
      sendJson({
        type: "course-event",
        courseId,
        event,
      });
    };
    subscribeCourseEvents(courseId, state.handler);
    sendJson({ type: "subscribed", courseId });
  });

  ws.on("pong", () => {
    state.lastPongAt = Date.now();
  });
  ws.on("close", () => {
    if (slowConnectionCloseTimer) clearTimeout(slowConnectionCloseTimer);
    websocketConnectionsActive.dec();
    unsubscribe(state);
    const remaining = Math.max(0, (connectionCounts.get(ip) ?? 1) - 1);
    if (remaining === 0) connectionCounts.delete(ip);
    else connectionCounts.set(ip, remaining);
    const identityRemaining = Math.max(
      0,
      (identityConnectionCounts.get(claims.sub!) ?? 1) - 1,
    );
    if (identityRemaining === 0) identityConnectionCounts.delete(claims.sub!);
    else identityConnectionCounts.set(claims.sub!, identityRemaining);
  });
  ws.on("error", (error) => console.error("[websocket-server] client error:", error));

  const pingTimer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (disconnectSlowClient()) return;
    // Session revocation applies to the socket even if it switched courses
    // while the check was in flight. Membership applies only to this revision.
    const sessionCheck = hasCurrentSessionVersion(state.claims).then(validSession => {
      if (!validSession && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, "SESSION_REVOKED");
      }
    }).catch(() => {
      if (ws.readyState === WebSocket.OPEN) ws.close(1011, "SERVICE_UNAVAILABLE");
    });
    if (state.courseId) {
      const revision = subscriptionRevision;
      // Preserve SESSION_REVOKED when both checks deny access.
      void Promise.all([sessionCheck, canSubscribe(state.claims, state.courseId)]).then(([, allowed]) => {
        if (!allowed && isCurrentSubscription(revision)) ws.close(4003, "COURSE_FORBIDDEN");
      }).catch(() => {
        if (isCurrentSubscription(revision)) ws.close(1011, "SERVICE_UNAVAILABLE");
      });
    }
    if (Date.now() - state.lastPongAt > CONNECTION_TIMEOUT_MS) {
      ws.terminate();
      return;
    }
    ws.ping();
  }, PING_INTERVAL_MS);
  pingTimer.unref?.();
  ws.once("close", () => clearInterval(pingTimer));
}

export function startWebSocketServer(
  port = 3001,
  host = "127.0.0.1",
): Promise<WebSocketServer> {
  if (lifecycle.closing) return lifecycle.closing.then(() => startWebSocketServer(port, host));
  if (lifecycle.starting) return lifecycle.starting;
  if (lifecycle.server) return lifecycle.listening
    ? Promise.resolve(lifecycle.server)
    : Promise.reject(new Error("WebSocket server is not listening"));
  const server = new WebSocketServer({
    port,
    host,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
    verifyClient: (info, done) => {
      void authorizeUpgrade(info.req)
        .then((claims) => {
          if (!claims) {
            done(false, 401, "Unauthorized");
            return;
          }
          upgradeClaims.set(info.req, claims);
          done(true);
        })
        .catch(() => done(false, 503, "Service unavailable"));
    },
  });
  server.on("connection", (ws, req) => {
    const claims = upgradeClaims.get(req);
    upgradeClaims.delete(req);
    if (!claims) {
      ws.close(4001, "UNAUTHORIZED");
      return;
    }
    const ip = clientIp(req);
    // Upgrades await a shared rate limiter. Recheck synchronously before
    // counting a connection so simultaneous upgrades cannot exceed the cap.
    if (!hasConnectionCapacity(claims, ip)) {
      ws.close(1013, "CONNECTION_LIMIT");
      return;
    }
    attachClient(ws, claims, ip);
  });
  lifecycle.server = server;
  lifecycle.listening = false;
  server.on("error", (error) => {
    if (lifecycle.server === server) lifecycle.listening = false;
    console.error("[websocket-server] server error:", error);
  });
  server.on("close", () => {
    if (lifecycle.server === server) {
      lifecycle.server = null;
      lifecycle.listening = false;
    }
  });
  lifecycle.starting = new Promise<WebSocketServer>((resolve, reject) => {
    const cleanup = () => {
      server.off("listening", onListening);
      server.off("error", onError);
      server.off("close", onClose);
      lifecycle.starting = null;
    };
    const onListening = () => {
      cleanup();
      if (lifecycle.closing || lifecycle.server !== server) {
        reject(new Error("WebSocket server closed during startup"));
        return;
      }
      lifecycle.listening = true;
      console.info(`[websocket-server] listening on ${host}:${port}`);
      resolve(server);
    };
    const onError = (error: Error) => {
      cleanup();
      if (lifecycle.server === server) lifecycle.server = null;
      server.close(() => undefined);
      reject(error);
    };
    const onClose = () => { cleanup(); reject(new Error("WebSocket server closed before listening")); };
    server.once("listening", onListening);
    server.once("error", onError);
    server.once("close", onClose);
  });
  return lifecycle.starting;
}

function hasAllowedOrigin(req: IncomingMessage): boolean {
  return isAllowedBrowserOrigin({
    origin: req.headers.origin,
    host: req.headers.host,
    forwardedHost: typeof req.headers["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"]
      : undefined,
    forwardedProto: typeof req.headers["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"]
      : undefined,
  });
}

function clientIp(req: IncomingMessage): string {
  if (process.env.TRUST_PROXY_HEADERS === "true") {
    const forwarded = typeof req.headers["x-real-ip"] === "string"
      ? req.headers["x-real-ip"].trim()
      : "";
    if (isIP(forwarded)) return forwarded;
  }
  return req.socket.remoteAddress ?? "unknown";
}

export function getWebSocketServer(): WebSocketServer | null {
  return lifecycle.server;
}

export function closeWebSocketServer(): Promise<void> {
  if (lifecycle.closing) return lifecycle.closing;
  const server = lifecycle.server;
  lifecycle.listening = false;
  if (!server) return Promise.resolve();
  const starting = lifecycle.starting;
  const closing = (async () => {
    // Let a pending bind finish before close: closing an internal HTTP server
    // before its asynchronous listen can otherwise leave a later listener alive.
    await starting?.catch(() => undefined);
    for (const client of server.clients) client.close(1001, "SERVER_SHUTDOWN");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  })();
  lifecycle.closing = closing;
  void closing.then(() => {
    if (lifecycle.server === server) lifecycle.server = null;
    if (lifecycle.closing === closing) lifecycle.closing = null;
  });
  return closing;
}
