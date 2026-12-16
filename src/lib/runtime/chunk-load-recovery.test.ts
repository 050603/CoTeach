import { beforeEach, describe, expect, it, vi } from "vitest";
import { isChunkLoadError, recoverFromChunkLoadError } from "./chunk-load-recovery";
import { INITIAL_CHUNK_RECOVERY_SCRIPT } from "./initial-chunk-recovery";

const origin = "http://localhost";
const entry = origin + "/_next/static/chunks/app/layout-abc.js";

function boot(storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = sessionStorage, gatewayPath = "") {
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperty(doc, "readyState", { value: "loading" });
  const reload = vi.fn();
  const caches = { keys: vi.fn(), delete: vi.fn() };
  const history = { state: null as Record<string, unknown> | null, replaceState(state: Record<string, unknown>) { this.state = state; } };
  const win = {
    sessionStorage: storage, caches, history, navigator: { onLine: true },
    addEventListener: doc.addEventListener.bind(doc), removeEventListener: doc.removeEventListener.bind(doc),
    __openPblInitialChunks: undefined as Window["__openPblInitialChunks"],
  };
  const site = gatewayPath ? "https://webvpn.bnu.edu.cn" : origin;
  const pathname = gatewayPath + "/student/classroom/example";
  const location = { origin: site, href: site + pathname, pathname, search: "", reload };
  // The gateway can also rewrite URL literals in inline scripts.
  const scriptText = gatewayPath
    ? INITIAL_CHUNK_RECOVERY_SCRIPT.replace(/(src|href)="\/(?!\/)/g, '$1="' + gatewayPath + '/')
    : INITIAL_CHUNK_RECOVERY_SCRIPT;
  new Function("window", "document", "location", scriptText)(win, doc, location);
  function script(src = entry) {
    const el = doc.createElement("script");
    el.src = src;
    doc.head.appendChild(el);
    return el;
  }
  return { doc, reload, caches, script, history, navigator: win.navigator, probe: win.__openPblInitialChunks! };
}

describe("initial chunk recovery", () => {
  beforeEach(() => sessionStorage.clear());

  it("recognises route errors for the existing manual error boundary", () => {
    expect(isChunkLoadError(new Error("ChunkLoadError: Failed to load chunk /_next/static/chunks/layout.js"))).toBe(true);
    expect(isChunkLoadError("TypeError: Failed to fetch dynamically imported module")).toBe(true);
    expect(isChunkLoadError(new Error("课堂数据尚未保存"))).toBe(false);
    expect(recoverFromChunkLoadError("ChunkLoadError")).toBe(false);
  });

  it("claims once across documents, keeps the guard until a healthy load, and preserves other storage", async () => {
    sessionStorage.setItem("student-draft", "保留我的作业");
    const first = boot();
    first.script().dispatchEvent(new Event("error"));
    first.script().dispatchEvent(new Event("error"));
    expect(first.reload).toHaveBeenCalledTimes(1);
    const second = boot();
    second.script().dispatchEvent(new Event("error"));
    expect(second.reload).not.toHaveBeenCalled();
    const button = second.doc.querySelector("a");
    expect(button?.textContent).toBe("重新加载页面");
    second.doc.body.replaceWith(second.doc.createElement("body"));
    await Promise.resolve();
    expect(second.doc.body.contains(button)).toBe(true);
    button?.click();
    expect(second.reload).toHaveBeenCalledTimes(1);
    const healthy = boot();
    healthy.probe.mounted();
    expect(sessionStorage.getItem("openpbl:initial-chunk-recovery-path")).not.toBeNull();
    healthy.doc.dispatchEvent(new Event("load"));
    expect(sessionStorage.getItem("openpbl:initial-chunk-recovery-path")).toBeNull();
    expect(sessionStorage.getItem("student-draft")).toBe("保留我的作业");
    expect(first.caches.keys).not.toHaveBeenCalled();
    expect(first.caches.delete).not.toHaveBeenCalled();
  });

  it.each(["blocked", "unconfirmed", "legacy"] as const)("offers manual reload for %s storage", mode => {
    if (mode === "legacy") sessionStorage.setItem("openpbl:chunk-recovery-at", "1000");
    const storage = mode === "legacy" ? sessionStorage : {
      getItem: () => null, removeItem: vi.fn(),
      setItem: () => { if (mode === "blocked") throw new Error("Storage unavailable"); },
    };
    const page = boot(storage);
    page.script().dispatchEvent(new Event("error"));
    expect(page.reload).not.toHaveBeenCalled();
    page.doc.querySelector("a")?.click();
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("ignores unrelated resources, late chunks and runtime errors without a known initial script", () => {
    const page = boot();
    page.script("https://example.invalid/_next/static/chunks/app.js").dispatchEvent(new Event("error"));
    page.script(origin + "/_next/static/openpbl-runtime/editor.js").dispatchEvent(new Event("error"));
    const image = page.doc.createElement("img");
    page.doc.body.append(image);
    image.dispatchEvent(new Event("error"));
    const dynamic = page.script();
    dynamic.dataset.webpack = "dynamic";
    dynamic.dispatchEvent(new Event("error"));
    page.doc.dispatchEvent(new Event("DOMContentLoaded"));
    page.script().dispatchEvent(new Event("error"));
    expect(page.probe.report("Failed to fetch dynamically imported module")).toBe(false);
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.doc.querySelector("a")).toBeNull();
  });

  it("protects an active editor while an initial script is still downloading", () => {
    const page = boot();
    const pending = page.script();
    page.doc.dispatchEvent(new Event("DOMContentLoaded"));
    page.probe.mounted();
    page.doc.dispatchEvent(new Event("input"));
    pending.dispatchEvent(new Event("error"));
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.doc.querySelector("a")).toBeNull();
  });

  it("lets a caught startup error recover only when it identifies an initial script", () => {
    const page = boot();
    page.script();
    expect(page.probe.report("Loading chunk failed: " + entry + ".map")).toBe(false);
    expect(page.probe.report("Loading chunk failed: " + entry)).toBe(true);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("keeps the current history entry bounded even if a different frame clears shared session storage", () => {
    const first = boot();
    first.history.state = { privateState: 7 };
    first.script().dispatchEvent(new Event("error"));
    expect(first.history.state.privateState).toBe(7);
    sessionStorage.clear();
    const second = boot();
    second.history.state = first.history.state;
    second.script().dispatchEvent(new Event("error"));
    expect(second.reload).not.toHaveBeenCalled();
    expect(second.doc.querySelector("a")).not.toBeNull();
  });

  it("keeps the document and offers manual reload while offline", () => {
    const page = boot();
    page.navigator.onLine = false;
    page.script().dispatchEvent(new Event("error"));
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.doc.querySelector("a")).not.toBeNull();
  });
});

describe("gateway stylesheet reuse", () => {
  const prefix = "/https/0123456789abcdef0123456789abcdef";
  const href = "/_next/static/css/12abcdef.css?dpl=build_1";
  const selector = `link[rel="stylesheet"][href="${href}"]`;
  it.each(["", "https://webvpn.bnu.edu.cn"])("finds the exact stylesheet already routed by the gateway (%s)", base => {
    const { doc } = boot(sessionStorage, prefix);
    doc.head.innerHTML = `<link rel="stylesheet" href="${base}${prefix}${href}">`;
    const mapped = doc.head.firstChild;
    expect(doc.querySelector(selector)).toBe(mapped);
    expect(doc.querySelector(selector.replace("build_1", "build_2"))).toBeNull();
    expect(doc.querySelector(selector + "[media]")).toBeNull();
    doc.head.insertAdjacentHTML("beforeend", `<link rel="stylesheet" href="${href}">`);
    expect(doc.querySelector(selector)).toBe(doc.head.lastChild);
  });
  it("routes the small header logo preload through the same gateway as the image", () => {
    const { doc } = boot(sessionStorage, prefix);
    const logo = "/_next/image?url=%2Fbrand%2Fcoteach%2Fhorizontal-solid.png&w=256&q=75";
    const link = doc.createElement("link");
    link.rel = "preload";
    link.href = logo;
    doc.head.appendChild(link);
    expect(link.getAttribute("href")).toBe(prefix + logo);
  });
  it("never matches a different mapping or changes direct visits", () => {
    const { doc } = boot(sessionStorage, prefix);
    doc.head.innerHTML = `<link rel="stylesheet" href="${prefix}other${href}">`;
    expect(doc.querySelector(selector)).toBeNull();
    expect(boot().doc.querySelector).toBe(Document.prototype.querySelector);
  });
});
