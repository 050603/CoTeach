import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Replay the production documents locally. No credential, API, document or
// resource request ever leaves the browser for the school or the live app.
const root = path.resolve(process.env.OPENPBL_WEBVPN_RELEASE_DIR || ".");
const build = path.join(root, ".next-build");
const gateway = "https://webvpn.bnu.edu.cn";
const direct = "https://campus.coteach.cn";
const prefix = "/https/77726476706e69737468656265737421a34c9cf8";
test.use({ serviceWorkers: "block" });
test.skip(!existsSync(path.join(build, "BUILD_ID")), "Requires a prepared production build");

type Role = "teacher" | "student";
type Mode = "direct" | "gateway" | "unmapped-assets";
async function openLogin(page: Page, role: Role, mode: Mode, mismatch = false) {
  const via = mode === "direct" ? "" : prefix;
  const origin = via ? gateway : direct;
  const entrance = "/" + role + "/login";
  const target = role === "teacher" ? "/teacher/classes" : "/student/courses/example";
  const login = "/api/platform/auth/" + (role === "teacher" ? "teacher-login" : "login");
  const calls: string[] = [];
  const errors: string[] = [];
  const recovered = new Set<string>();
  page.on("pageerror", error => errors.push(error.message.slice(0, 160)));
  await page.route("**/*", async route => {
    const request = route.request();
    const { origin: host, pathname } = new URL(request.url());
    if (host !== origin) return route.abort();
    const mapped = pathname.startsWith(via + "/");
    const app = mapped ? pathname.slice(via.length) : pathname;
    if (app.startsWith("/api/") || request.method() !== "GET") {
      calls.push(request.method() + " " + pathname);
      if (mapped && app === login && request.method() === "POST") {
        return route.fulfill({ json: { user: { id: "fixture", role }, enrollments: [{ offeringId: "example" }] } });
      }
      if (mapped && app === "/api/auth/me" && request.headers()["x-openpbl-role"] === role) {
        return route.fulfill({ json: { user: { sub: mismatch ? "old-session" : "fixture", role } } });
      }
      return route.fulfill({ status: 404, json: { error: "unexpected mock route" } });
    }
    if (request.isNavigationRequest() && mapped && app === entrance) {
      let body = readFileSync(path.join(build, "server/app", role, "login.html"), "utf8");
      if (mode === "gateway") body = body.replace(/(src|href)="\/(?!\/)/g, '$1="' + via + '/');
      return route.fulfill({ body, contentType: "text/html; charset=utf-8" });
    }
    if (request.isNavigationRequest() && mapped && app === target) {
      return route.fulfill({ body: "<main>fixture ready</main>", contentType: "text/html" });
    }
    if (mode === "unmapped-assets" && !mapped && /^\/_next\/static\/(chunks|css)\//.test(app)) {
      recovered.add(app);
      return route.fulfill({ status: 404, body: "" });
    }
    const local = decodeURIComponent(app);
    if (local.includes("..") || local.includes("\\")) return route.abort();
    const file = local.startsWith("/_next/static/") ? path.join(build, local.slice(7))
      : /^\/(brand|fonts)\//.test(local) ? path.join(root, "public", local) : undefined;
    if (file && existsSync(file)) return route.fulfill({ path: file });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + via + entrance + (role === "teacher" ? "?redirect=%2Fteacher%2Fclasses" : ""));
  const button = page.locator("form button[type=submit]");
  await expect(button).toBeEnabled({ timeout: 10_000 });
  // A working button can coexist with empty stylesheets after HTTP 404.
  await expect.poll(() => page.evaluate(expectedPrefix => {
    const styles = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
    return styles.length > 0 && new Set(styles.map(link => link.href)).size === styles.length && styles.every(link =>
      new URL(link.href).pathname.startsWith(expectedPrefix + "/_next/static/css/") && !!link.sheet?.cssRules.length);
  }, via)).toBe(true);
  await page.locator('input[autocomplete="username"]').fill("offline-fixture");
  await page.locator('input[type="password"]').fill("offline-fixture");
  await button.click();
  if (mismatch) {
    await expect(page.locator("form").getByRole("alert")).toContainText("WebVPN");
    expect(new URL(page.url()).pathname).toBe(via + entrance);
  } else {
    await expect(page.getByRole("main")).toHaveText("fixture ready");
    expect(page.url()).toBe(origin + via + target);
  }
  expect(calls).toEqual(["POST " + via + login, ...((via || role === "teacher") ? ["GET " + via + "/api/auth/me"] : [])]);
  if (mode === "unmapped-assets") expect(recovered.size).toBeGreaterThan(0);
  expect(errors).toEqual([]);
}

for (const role of ["student", "teacher"] as const) {
  for (const mode of ["direct", "gateway", "unmapped-assets"] as const) {
    test(role + " login via " + mode, async ({ page }) => {
      if (mode === "gateway") await page.setViewportSize({ width: 390, height: 844 });
      await openLogin(page, role, mode);
    });
  }
  test(role + " does not enter another gateway session", async ({ page }) => {
    await openLogin(page, role, "gateway", true);
  });
}
