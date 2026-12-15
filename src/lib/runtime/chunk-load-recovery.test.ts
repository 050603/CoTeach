import { beforeEach, describe, expect, it, vi } from "vitest";
import { isChunkLoadError, recoverFromChunkLoadError } from "./chunk-load-recovery";
import { INITIAL_CHUNK_RECOVERY_SCRIPT } from "./initial-chunk-recovery";

const origin = "http://localhost";
const entry = origin + "/_next/static/chunks/app/layout-abc.js";

function boot(storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = sessionStorage) {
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
  const location = { origin, href: origin + "/student/classroom/example", pathname: "/student/classroom/example", search: "", reload };
  new Function("window", "document", "location", INITIAL_CHUNK_RECOVERY_SCRIPT)(win, doc, location);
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
