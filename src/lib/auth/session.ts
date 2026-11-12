// JWT-based session management (httpOnly cookie).
// Uses `jose` library for Edge-compatible JWT sign/verify.
// Teacher JWT: 7-day expiry, payload { sub, role: "teacher", username, displayName }
// Student JWT: 1-day expiry, payload { sub, role: "student", userId, studentName }

import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { getHs256VerificationKey } from "./hmac-verification-key";
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "./deployment";
const TEACHER_TTL_SECONDS = 7 * 24 * 60 * 60;
const STUDENT_TTL_SECONDS = 24 * 60 * 60;
const ISSUER = "openpbl";
const ALGORITHM = "HS256";
const SESSION_VERSION_CLAIM = "sv";

export type AuthRole = "teacher" | "student" | "admin";

export interface TeacherClaims extends JWTPayload {
  role: "teacher" | "admin";
  username: string;
  displayName: string;
  sv: number;
}

export interface StudentClaims extends JWTPayload {
  role: "student";
  /** Unified V2 user id. The subject is the canonical identity. */
  userId?: string;
  studentName: string;
  /** @deprecated Retained only so retired modules can be type-checked; V2 tokens never emit it. */
  studentId?: string;
  /** @deprecated Retained only so retired modules can be type-checked; V2 tokens never emit it. */
  courseId?: string;
  sv: number;
}

export type AuthClaims = TeacherClaims | StudentClaims;

function getSecret(): Uint8Array {
  const raw = process.env.JWT_SECRET;
  if (!raw || raw.length < 32) {
    throw new Error(
      "JWT_SECRET is not configured or too short (need >= 32 chars). Set JWT_SECRET env variable.",
    );
  }
  return new TextEncoder().encode(raw);
}

export function isAuthConfigured(): boolean {
  const raw = process.env.JWT_SECRET;
  return !!raw && raw.length >= 32;
}

export async function signTeacherToken(payload: {
  role?: "teacher" | "admin";
  teacherId: string;
  username: string;
  displayName: string;
  sessionVersion: number;
}): Promise<{ token: string; cookieName: string; maxAge: number }> {
  const token = await new SignJWT({
    role: payload.role ?? "teacher",
    username: payload.username,
    displayName: payload.displayName,
    [SESSION_VERSION_CLAIM]: payload.sessionVersion,
  })
    .setProtectedHeader({ alg: ALGORITHM, typ: "JWT" })
    .setSubject(payload.teacherId)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(authTokenAudience())
    .setExpirationTime(`${TEACHER_TTL_SECONDS}s`)
    .sign(getSecret());
  return { token, cookieName: authCookieName("teacher"), maxAge: TEACHER_TTL_SECONDS };
}

export async function signStudentToken(payload: {
  userId?: string;
  /** @deprecated input-only compatibility for tests; never persisted in the token. */
  studentId?: string;
  /** @deprecated input-only compatibility for old callers; never persisted in the token. */
  courseId?: string;
  studentName: string;
  sessionVersion: number;
}): Promise<{ token: string; cookieName: string; maxAge: number }> {
  const userId = payload.userId ?? payload.studentId;
  if (!userId) throw new Error("Student token requires userId");
  const token = await new SignJWT({
    role: "student",
    userId,
    studentName: payload.studentName,
    [SESSION_VERSION_CLAIM]: payload.sessionVersion,
  })
    .setProtectedHeader({ alg: ALGORITHM, typ: "JWT" })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(authTokenAudience())
    .setExpirationTime(`${STUDENT_TTL_SECONDS}s`)
    .sign(getSecret());
  return { token, cookieName: authCookieName("student"), maxAge: STUDENT_TTL_SECONDS };
}

export async function verifyToken(token: string): Promise<AuthClaims | null> {
  try {
    const { payload } = await jwtVerify(token, await getHs256VerificationKey(getSecret()), {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: authTokenAudience(),
      clockTolerance: 5,
    });
    if (payload.role !== "teacher" && payload.role !== "admin" && payload.role !== "student") return null;
    if (
      typeof payload.sub !== "string" ||
      !Number.isSafeInteger(payload[SESSION_VERSION_CLAIM]) ||
      Number(payload[SESSION_VERSION_CLAIM]) < 1
    ) {
      return null;
    }
    if (
      (payload.role === "teacher" || payload.role === "admin") &&
      (typeof payload.username !== "string" || typeof payload.displayName !== "string")
    ) {
      return null;
    }
    if (payload.role === "student" && (typeof payload.userId !== "string" || payload.userId !== payload.sub || typeof payload.studentName !== "string")) {
      return null;
    }
    return payload as AuthClaims;
  } catch {
    return null;
  }
}

export function clearAuthCookies(role?: AuthRole): Array<{ name: string; value: string; maxAge: number; path: string; httpOnly: boolean; sameSite: "lax" | "strict" | "none"; secure: boolean }> {
  const cookieNames = role
    ? [authCookieName(role)]
    : [authCookieName("teacher"), authCookieName("student")];
  return cookieNames.map((name) => ({
    name,
    value: "",
    maxAge: 0,
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureCookieDeployment(),
  }));
}

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "lax" | "strict" | "none";
  path: string;
  maxAge: number;
}

export function getAuthCookieOptions(maxAge: number): CookieOptions {
  return {
    httpOnly: true,
    secure: isSecureCookieDeployment(),
    sameSite: "lax",
    path: "/",
    maxAge,
  };
}

/**
 * Read auth claims from a Request's cookies. Returns null if not configured
 * (demo mode) or token missing/invalid.
 */
export async function readAuthFromRequest(
  req: Request,
  preferredRole?: AuthRole,
): Promise<AuthClaims | null> {
  if (!isAuthConfigured()) return null;
  const cookieHeader = req.headers.get("cookie") ?? "";
  // A role selected by the route is a security boundary, not a preference.
  // Teacher and student cookies may legitimately coexist in one browser.
  const roles: AuthRole[] = preferredRole
    ? [preferredRole]
    : ["teacher", "student"];

  for (const role of roles) {
    const cookieName = authCookieName(role);
    const token = readCookie(cookieHeader, cookieName);
    if (!token) continue;
    const claims = await verifyToken(token);
    if (claims && (claims.role === role || (role === "teacher" && claims.role === "admin"))) return claims;
  }
  return null;
}

export function getRequestedAuthRole(req: Request): AuthRole | undefined {
  const requested = req.headers.get("x-openpbl-role");
  return requested === "teacher" || requested === "student" || requested === "admin"
    ? requested
    : undefined;
}

function readCookie(cookieHeader: string, name: string): string | null {
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}
