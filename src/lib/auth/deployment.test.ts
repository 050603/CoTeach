// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { studentCookieHeader } from "@/lib/platform/http";
import { authCookieName, authTokenAudience } from "./deployment";
import { passwordResetCookie, readPasswordResetCookie } from "./password-reset-cookie";
import { verifyProxyCookie } from "./proxy-claims";
import { withReadApiBoundary } from "./read-api-boundary";
import { clearAuthCookies, getAuthCookieOptions, readAuthFromRequest, signStudentToken, signTeacherToken, verifyToken } from "./session";

const secret = "deployment-test-secret-shared-by-two-otherwise-independent-sites";
const signStudent = () => signStudentToken({ userId: "student-1", studentName: "Student", sessionVersion: 1 });

describe("deployment authentication isolation", () => {
  beforeEach(() => {
    vi.stubEnv("JWT_SECRET", secret);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "https://campus.coteach.cn");
    vi.stubEnv("OPENPBL_DEPLOYMENT_ID", "campus");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("uses host-only, deployment-scoped cookies for issuing, reading and clearing both roles", async () => {
    const student = await signStudent();
    const teacher = await signTeacherToken({ teacherId: "teacher-1", username: "teacher", displayName: "Teacher", sessionVersion: 1 });
    expect(student.cookieName).toBe("__Host-openpbl_campus_student");
    expect(teacher.cookieName).toBe("__Host-openpbl_campus_teacher");
    expect(authCookieName("admin")).toBe(teacher.cookieName);
    expect(authTokenAudience()).toBe("openpbl-app:campus");
    const request = new Request("https://campus.coteach.cn/api/auth/me", { headers: {
      Cookie: `${teacher.cookieName}=${teacher.token}; ${student.cookieName}=${student.token}`,
    } });
    expect(await readAuthFromRequest(request, "student")).toMatchObject({ sub: "student-1" });
    expect(await readAuthFromRequest(request, "teacher")).toMatchObject({ sub: "teacher-1" });
    expect(getAuthCookieOptions(60)).toMatchObject({ path: "/", secure: true, httpOnly: true });
    expect(getAuthCookieOptions(60)).not.toHaveProperty("domain");
    expect(clearAuthCookies().map(cookie => cookie.name)).toEqual([teacher.cookieName, student.cookieName]);
    expect(clearAuthCookies("admin")[0]).toMatchObject({ name: teacher.cookieName, path: "/", secure: true, maxAge: 0 });
    const header = await studentCookieHeader({ userId: "student-1", studentName: "Student", sessionVersion: 1 });
    expect(header).toMatch(/^__Host-openpbl_campus_student=/);
    expect(header).toContain("; Path=/;");
    expect(header).toContain("; Secure");
    expect(header).not.toMatch(/Domain=/i);
  });

  it("keeps password-reset browser proofs in the same host-only deployment namespace", () => {
    const header = passwordResetCookie("browser-proof", 600);
    expect(header).toBe("__Host-openpbl_campus_password_reset=browser-proof; Path=/; Max-Age=600; HttpOnly; SameSite=Strict; Secure");
    const request = (cookie: string) => new Request("https://campus.coteach.cn", { headers: { Cookie: cookie } });
    expect(readPasswordResetCookie(request(header))).toBe("browser-proof");
    expect(readPasswordResetCookie(request("openpbl_password_reset=other-proof; __Host-openpbl_cloud_password_reset=cloud-proof"))).toBeUndefined();
  });

  it.each(["cloud", ""])("rejects tokens from deployment %j even when the JWT secret and cookie name are reused", async sourceId => {
    vi.stubEnv("OPENPBL_DEPLOYMENT_ID", sourceId);
    const foreign = await signStudent();
    vi.stubEnv("OPENPBL_DEPLOYMENT_ID", "campus");
    expect(await verifyToken(foreign.token)).toBeNull();
    expect(await verifyProxyCookie(foreign.token, new TextEncoder().encode(secret))).toBeNull();
    const incoming = new NextRequest("https://campus.coteach.cn/api/courses/course/state", { headers: {
      Cookie: `${authCookieName("student")}=${foreign.token}`,
    } });
    expect(await readAuthFromRequest(incoming, "student")).toBeNull();
    expect((await proxy(incoming)).status).toBe(401);
    const handler = vi.fn(async (request: Request) => Response.json({ method: request.method }));
    expect((await withReadApiBoundary(handler)(incoming)).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("admits the campus cookie through both Proxy and the direct read boundary without accepting a legacy cookie alias", async () => {
    const student = await signStudent();
    const handler = vi.fn(async (request: Request) => Response.json({ method: request.method }));
    for (const name of [student.cookieName, "openpbl_student"]) {
      const incoming = new NextRequest("https://campus.coteach.cn/api/courses/course/state", { headers: {
        Cookie: `${name}=${student.token}`,
      } });
      const expected = name === student.cookieName ? 200 : 401;
      expect((await proxy(incoming)).status).toBe(expected);
      expect((await withReadApiBoundary(handler)(incoming)).status).toBe(expected);
    }
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("preserves unnamed deployments and supports named HTTP development without a Secure-only cookie", async () => {
    vi.stubEnv("OPENPBL_DEPLOYMENT_ID", "");
    expect(authTokenAudience()).toBe("openpbl-app");
    expect((await signStudent()).cookieName).toBe("openpbl_student");
    expect(passwordResetCookie("proof", 60)).toContain("openpbl_password_reset=proof; Path=/api/platform/auth;");
    vi.stubEnv("OPENPBL_DEPLOYMENT_ID", "campus");
    vi.stubEnv("PUBLIC_BASE_URL", "http://127.0.0.1:3100");
    expect(authCookieName("student")).toBe("openpbl_campus_student");
    expect(getAuthCookieOptions(60).secure).toBe(false);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PUBLIC_BASE_URL", "https://campus.coteach.cn");
    expect(authCookieName("student")).toBe("openpbl_campus_student");
  });

  it.each(["campus;Domain=coteach.cn", "Campus", "a".repeat(65)])("rejects an invalid deployment ID %j instead of falling back to a shared identity", id => {
    vi.stubEnv("OPENPBL_DEPLOYMENT_ID", id);
    expect(() => authCookieName("student")).toThrow(/OPENPBL_DEPLOYMENT_ID/);
    expect(() => authTokenAudience()).toThrow(/OPENPBL_DEPLOYMENT_ID/);
  });
});
