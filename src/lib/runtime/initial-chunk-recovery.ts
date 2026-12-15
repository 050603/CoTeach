// This native inline script must run even when the Next.js bootstrap itself is missing.
// Keep its source static so server bundling cannot introduce runtime dependencies.
export const INITIAL_CHUNK_RECOVERY_SCRIPT = String.raw`
(() => {
  if (window.__openPblInitialChunks) return;
  const doc = document;
  const path = location.pathname;
  const page = path + location.search;
  const attemptKey = "openpbl:chunk-recovery-at";
  const pathKey = "openpbl:initial-chunk-recovery-path";
  const historyKey = "__openPblInitialChunkAttempt";
  let mounted = false;
  let loaded = doc.readyState === "complete";
  let interacted = false;
  let state = "starting";
  let parsedScripts;

  function isEntry(script) {
    if (!(script instanceof HTMLScriptElement) || !script.hasAttribute("src") || script.noModule ||
        script.hasAttribute("data-webpack") || script.hasAttribute("data-nscript")) return false;
    if (script.parentElement !== doc.head && script.parentElement !== doc.body) return false;
    const url = new URL(script.src, doc.baseURI);
    return url.origin === location.origin && url.pathname.startsWith("/_next/static/chunks/") &&
      /\.m?js$/i.test(url.pathname);
  }
  function rememberScripts() {
    parsedScripts = new Set(Array.from(doc.scripts).filter(isEntry));
  }
  function claim() {
    try {
      const storage = window.sessionStorage;
      const history = window.history;
      const entry = history.state;
      if ((entry !== null && typeof entry !== "object") || entry?.[historyKey]) return false;
      const previousPath = storage.getItem(pathKey);
      if (previousPath === path || (previousPath === null && storage.getItem(attemptKey) !== null)) return false;
      const time = String(Date.now());
      storage.setItem(attemptKey, time);
      storage.setItem(pathKey, path);
      history.replaceState({ ...entry, [historyKey]: time }, "");
      return history.state?.[historyKey] === time && storage.getItem(pathKey) === path && storage.getItem(attemptKey) === time;
    } catch { return false; }
  }
  function manual() {
    const panel = doc.createElement("section");
    panel.id = "openpbl-entry-recovery";
    panel.setAttribute("role", "alert");
    panel.setAttribute("aria-label", "页面加载恢复");
    panel.style.cssText = "position:fixed;inset:auto 12px 16px;z-index:2147483647;box-sizing:border-box;width:max-content;max-width:calc(100% - 24px);margin:auto;padding:12px 16px;border:1px solid #d7dce3;border-radius:8px;background:#fff;color:#172437;box-shadow:0 3px 16px #0002;font:16px/1.5 system-ui,sans-serif;";
    const text = doc.createElement("p");
    text.style.margin = "0 0 8px";
    text.textContent = "页面资源未加载完成。网络恢复后，请重新加载。";
    const link = doc.createElement("a");
    link.href = location.href;
    link.style.cssText = "display:inline-flex;align-items:center;box-sizing:border-box;min-height:44px;padding:6px 16px;border-radius:6px;background:#164a98;color:#fff;font:inherit;text-decoration:none;";
    link.textContent = "重新加载页面";
    // React can stop a click at the document while a root is stuck hydrating.
    // The native link supports Enter; capture before React and cancel its default
    // only when explicitly reloading so URLs with a fragment also reload once.
    window.addEventListener("click", event => {
      if (!event.composedPath().includes(link) || event.button !== 0 ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      location.reload();
    }, true);
    panel.append(text, link);
    // A failed root can replace the whole body with Next's error document.
    const attach = () => { if (doc.body && panel.parentNode !== doc.body) doc.body.appendChild(panel); };
    const observer = new MutationObserver(attach);
    observer.observe(doc, { childList: true, subtree: true });
    attach();
  }
  function failed(script) {
    if (state !== "starting" || location.pathname + location.search !== page ||
        !isEntry(script) || (parsedScripts && !parsedScripts.has(script))) return false;
    if (interacted && mounted) return false;
    const reload = !interacted && window.navigator.onLine !== false && claim();
    state = reload ? "reloading" : "manual";
    stop();
    if (reload) location.reload(); else manual();
    return reload;
  }
  function report(reason) {
    const message = typeof reason === "string" ? reason : reason && reason.message;
    if (state !== "starting" || typeof message !== "string" ||
        !/ChunkLoadError|load(ing)? chunk|fetch dynamically imported module|importing a module script/i.test(message)) return false;
    const urls = message.match(/https?:\/\/[^\s"'<>),]+/g) || [];
    for (const script of parsedScripts || Array.from(doc.scripts)) {
      if (isEntry(script) && urls.includes(script.src)) return failed(script);
    }
    return false;
  }
  function resourceError(event) { failed(event.target); }
  function rejection(event) { report(event.reason); }
  function interaction() { interacted = true; }
  function onLoad() { loaded = true; finish(); }
  function stop() {
    window.removeEventListener("error", resourceError, true);
    window.removeEventListener("unhandledrejection", rejection);
    window.removeEventListener("load", onLoad);
    doc.removeEventListener("DOMContentLoaded", rememberScripts);
    for (const name of ["beforeinput", "input", "change", "submit", "pointerdown", "keydown"])
      doc.removeEventListener(name, interaction, true);
  }
  function finish() {
    if (!mounted || !loaded || state !== "starting") return;
    state = "ready";
    stop();
    try {
      const entry = window.history.state;
      if (entry?.[historyKey]) {
        const next = { ...entry };
        delete next[historyKey];
        window.history.replaceState(next, "");
      }
      const owner = window.sessionStorage.getItem(pathKey);
      if (owner === path || owner === null) {
        window.sessionStorage.removeItem(attemptKey);
        window.sessionStorage.removeItem(pathKey);
      }
    } catch {}
  }
  window.__openPblInitialChunks = { mounted() { mounted = true; finish(); }, report };
  window.addEventListener("error", resourceError, true);
  window.addEventListener("unhandledrejection", rejection);
  window.addEventListener("load", onLoad, { once: true });
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", rememberScripts, { once: true });
  else rememberScripts();
  for (const name of ["beforeinput", "input", "change", "submit", "pointerdown", "keydown"])
    doc.addEventListener(name, interaction, true);
})();
`;
