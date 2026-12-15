import { afterEach, describe, expect, it, vi } from "vitest";
import { browserAppPathname, browserAppUrl, campusGatewayPrefix, BNU_GATEWAY } from "./campus-path";
import { gatewayFetch, GatewaySessionError, installCampusGateway } from "./campus-gateway";
import { createPdfRuntimeLoader, PDF_RUNTIME_MODULE_URL, PDF_RUNTIME_WORKER_URL } from "./pdf-runtime";

const prefix = "/https/77726476706e69737468656265737421e1a2b3c4";
function visit(path = prefix + "/student/classroom/demo", origin = BNU_GATEWAY) {
  vi.stubGlobal("location", new URL(path, origin));
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("campus access", () => {
  it.each(["https://campus.coteach.cn", "https://coteach.cn", "https://webvpn.bnu.edu.cn.invalid",
    "http://webvpn.bnu.edu.cn", "https://webvpn.bnu.edu.cn:8443"])("does not install browser hooks at %s", origin => {
    visit(prefix + "/student/login", origin);
    const { fetch, history: { replaceState, pushState } } = window;
    installCampusGateway();
    expect(window.fetch).toBe(fetch);
    expect(window.history.replaceState).toBe(replaceState);
    expect(window.history.pushState).toBe(pushState);
    expect(browserAppPathname()).toBe(prefix + "/student/login");
    expect(browserAppUrl("/api/auth/me")).toBe("/api/auth/me");
  });

  it.each(["/login", "/student/login", "/https/short", prefix + "%2fapi", "/https/" + "a".repeat(513)])(
    "ignores unrecognized gateway locations %s", path => {
      visit(path);
      expect(campusGatewayPrefix()).toBe("");
    });

  it("uses only this tab's path, retaining queries, fragments and existing mappings", () => {
    visit(prefix);
    expect(browserAppPathname()).toBe("/");
    expect(browserAppUrl("/")).toBe(prefix + "/");
    const other = prefix + "9/student/login";
    expect(browserAppPathname(other)).toBe(other);
    expect(browserAppPathname(prefix + "/teacher/teach/1")).toBe("/teacher/teach/1");
    for (const url of ["/api/auth/me", "/student?tab=2#notes", "/teacher/login?redirect=%2Fteacher", "/_next/static/css/a.css", "/ws"]) {
      expect(browserAppUrl(url)).toBe(prefix + url);
      expect(browserAppUrl(BNU_GATEWAY + url)).toBe(BNU_GATEWAY + prefix + url);
      expect(browserAppUrl(prefix + url)).toBe(prefix + url);
    }
    for (const url of [other, "/login", "/api-other", "/api/../student", "/api/%2e%2e/login", "/\\other.invalid/api",
      "data:text/plain,hi", "//other.invalid/api", "https://outside.example/api", "https://campus.coteach.cn/api",
      "blob:https://webvpn.bnu.edu.cn/id", "?tab=2", "../chapter"]) expect(browserAppUrl(url)).toBe(url);
  });

  it("does not replay or buffer streaming calls and preserves abort, headers and payload", async () => {
    visit();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); } });
    const response = new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response);
    const controller = new AbortController();
    const init = { method: "POST", body: "draft", headers: { "Idempotency-Key": "original" }, signal: controller.signal };
    expect(await gatewayFetch(transport)("/api/courses/abc/actions", init)).toBe(response);
    expect(transport).toHaveBeenCalledExactlyOnceWith(prefix + "/api/courses/abc/actions", init);
    expect(response.bodyUsed).toBe(false);
    await response.body?.cancel();
  });

  it("keeps Request bodies and passes through other mappings untouched", async () => {
    visit();
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
    const request = new Request(BNU_GATEWAY + "/api/learning-events", { method: "POST", body: "work", headers: { "X-OpenPBL-Role": "student" } });
    await gatewayFetch(transport)(request);
    const mapped = transport.mock.calls[0][0] as Request;
    expect(mapped.url).toBe(BNU_GATEWAY + prefix + "/api/learning-events");
    expect(mapped.headers.get("X-OpenPBL-Role")).toBe("student");
    expect(await mapped.text()).toBe("work");
    const external = new URL("https://example.org/api/other");
    await gatewayFetch(transport)(external);
    expect(transport.mock.calls[1][0]).toBe(external);
  });

  it("does not acknowledge a gateway login page as a successful API write or discard attachments", async () => {
    visit();
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("login", { headers: { "Content-Type": "text/html; charset=utf-8" } }));
    await expect(gatewayFetch(transport)(prefix + "/api/courses/a/actions")).rejects.toBeInstanceOf(GatewaySessionError);
    expect(transport).toHaveBeenCalledOnce();
    const attachment = new Response("<p>project</p>", { headers: { "Content-Type": "text/html", "Content-Disposition": "attachment" } });
    transport.mockResolvedValueOnce(attachment);
    expect(await gatewayFetch(transport)("/api/uploads/file")).toBe(attachment);
  });

  it("routes both the PDF module and its worker through the same mapping", async () => {
    visit();
    const pdf = { GlobalWorkerOptions: { workerSrc: "" } };
    const importer = vi.fn().mockResolvedValue(pdf);
    await createPdfRuntimeLoader(importer)();
    expect(importer).toHaveBeenCalledWith(prefix + PDF_RUNTIME_MODULE_URL);
    expect(pdf.GlobalWorkerOptions.workerSrc).toBe(prefix + PDF_RUNTIME_WORKER_URL);
  });
});
