import { browserAppPathname, browserAppUrl, campusGatewayPrefix } from "./campus-path";

export const GATEWAY_SESSION_ERROR = "WebVPN 未能确认登录状态。请在新标签页重新登录学校 WebVPN，再回到此页重试。";
export const GATEWAY_ORIGIN_ERROR = "WebVPN 未能验证请求来源。请使用学校 SSL VPN 客户端连接后，通过校园版原网址登录。";

export class GatewaySessionError extends Error {
  constructor() {
    super(GATEWAY_SESSION_ERROR);
    this.name = "GatewaySessionError";
  }
}

/** Keep the existing gateway's transport and pass the original body, credentials,
 * cancellation and streaming response through. Never replay a request. */
export function gatewayFetch(transport: typeof fetch): typeof fetch {
  return async (input, init) => {
    const original = typeof input === "string" ? input : "url" in input ? input.url : input.href;
    const mapped = browserAppUrl(original);
    let target: RequestInfo | URL = input;
    if (mapped !== original) {
      if (input instanceof Request) {
        // Request fields are prototype getters. Copy them explicitly for
        // browser and gateway fetch implementations that spread RequestInit.
        const options: RequestInit & { duplex?: "half" } = {
          method: input.method, headers: input.headers, credentials: input.credentials,
          cache: input.cache, redirect: input.redirect, signal: input.signal, mode: input.mode,
          referrer: input.referrer, referrerPolicy: input.referrerPolicy, integrity: input.integrity,
          keepalive: input.keepalive,
          ...(input.body ? { body: input.body, duplex: "half" as const } : {}),
        };
        target = new Request(mapped, options);
      } else target = mapped;
    }
    const response = await transport(target, init);
    // A WebVPN login document is sometimes returned with 200. It is never a
    // successful save receipt. HTML *downloads* remain valid attachments.
    if (response.ok && /^text\/html\b/i.test(response.headers.get("content-type") ?? "")
      && !response.headers.has("content-disposition")) {
      const url = new URL(mapped, window.location.href);
      if (url.origin === window.location.origin && browserAppPathname(url.pathname).startsWith("/api/")) {
        void response.body?.cancel().catch(() => {});
        throw new GatewaySessionError();
      }
    }
    return response;
  };
}

/** Installed before Next starts routing. Only the exact path-based gateway
 * needs this adapter. Direct visits retain the native browser functions. */
export function installCampusGateway() {
  if (!campusGatewayPrefix()) return;
  window.fetch = gatewayFetch(window.fetch.bind(window));
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method].bind(window.history);
    window.history[method] = (state, title, url) =>
      original(state, title, url == null ? url : browserAppUrl(String(url)));
  }

  // Native navigation (including opening a link in a new tab) doesn't go
  // through fetch. Never preventDefault or bypass an unsaved-work guard.
  const mapLink = (event: Event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href")!;
    const mapped = browserAppUrl(href);
    if (href !== mapped) anchor.setAttribute("href", mapped);
  };
  for (const event of ["pointerdown", "click", "contextmenu"]) document.addEventListener(event, mapLink, true);

  // Some gateways rewrite scripts but leave the server-rendered poster,
  // logo and <source> untouched. Keep preload="none" on the intro film.
  const mapPublicMedia = () => {
    for (const el of document.querySelectorAll('img[src^="/brand/"], img[src^="/_next/image?url=%2Fbrand%2F"], image[href^="/brand/"], video[poster^="/media/"], video > source[src^="/media/"]')) {
      const key = el instanceof HTMLVideoElement ? "poster" : el.localName === "image" ? "href" : "src";
      const value = el.getAttribute(key)!;
      const mapped = browserAppUrl(value);
      if (mapped === value) continue;
      el.setAttribute(key, mapped);
      if (el instanceof HTMLSourceElement && el.parentElement instanceof HTMLVideoElement && el.parentElement.paused) {
        el.parentElement.load();
      }
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mapPublicMedia, { once: true });
  else mapPublicMedia();
}
