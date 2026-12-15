/** The opaque segment belongs to the current WebVPN tab. Never take it from
 * query parameters, API responses, another site's URL or persistent storage. */
export const BNU_GATEWAY = "https://webvpn.bnu.edu.cn";
export const BNU_MAPPING = /^\/https\/[A-Za-z0-9_-]{16,512}(?=\/|$)/;
const appRoot = /^\/(?:$|api|student|teacher|_next|internal|vendor|fonts|media|brand|openmaic|learning-introduction|ws|icon|manifest\.webmanifest)(?:\/|$)/;

export function campusGatewayPrefix(): string {
  if (typeof window === "undefined" || window.location?.origin !== BNU_GATEWAY) return "";
  return window.location.pathname?.match(BNU_MAPPING)?.[0] ?? "";
}

/** Router values can already be app-relative even when the address bar isn't. */
export function browserAppPathname(pathname = typeof window === "undefined" ? "" : window.location?.pathname ?? ""): string {
  const prefix = campusGatewayPrefix();
  if (!prefix) return pathname;
  if (pathname === prefix) return "/";
  return pathname.startsWith(prefix + "/") ? pathname.slice(prefix.length) : pathname;
}

/** Translate only this application's root paths, once. Keep relative links,
 * other gateway mappings, signed queries, fragments and external URLs intact. */
export function browserAppUrl(value: string): string {
  const prefix = campusGatewayPrefix();
  if (!prefix || !value || value.includes("\\")) return value;
  const absolute = value.startsWith(BNU_GATEWAY + "/");
  if (!absolute && (!value.startsWith("/") || value.startsWith("//"))) return value;
  const path = absolute ? value.slice(BNU_GATEWAY.length) : value;
  const pathname = path.split(/[?#]/, 1)[0];
  if (!appRoot.test(pathname) || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname)) return value;
  const parsed = new URL(path, BNU_GATEWAY);
  if (!appRoot.test(parsed.pathname) || parsed.origin !== BNU_GATEWAY) return value;
  return (absolute ? BNU_GATEWAY : "") + prefix + path;
}
