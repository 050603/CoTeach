// Shared by Proxy, HTTP handlers and WebSocket authorization. Resolve settings
// at runtime so an immutable build can serve an explicitly named deployment.
function deploymentId(): string | undefined {
  const value = process.env.OPENPBL_DEPLOYMENT_ID?.trim();
  if (!value) return undefined;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
    throw new Error("OPENPBL_DEPLOYMENT_ID must contain 1-64 lowercase letters, digits, underscores or hyphens.");
  }
  return value;
}

export function authTokenAudience(): string {
  const id = deploymentId();
  return id ? `openpbl-app:${id}` : "openpbl-app";
}

// Keep HTTP development and existing unnamed deployments compatible. Named
// HTTPS production deployments use browser-enforced host-only cookies.
export function isSecureCookieDeployment(): boolean {
  if (process.env.NODE_ENV !== "production") return false;
  const base = process.env.PUBLIC_BASE_URL?.trim();
  return !base || base.startsWith("https://");
}

function deploymentCookieName(kind: string): string {
  const id = deploymentId();
  if (!id) return `openpbl_${kind}`;
  const prefix = isSecureCookieDeployment() ? "__Host-" : "";
  return `${prefix}openpbl_${id}_${kind}`;
}

export function authCookieName(role: "teacher" | "student" | "admin"): string {
  return deploymentCookieName(role === "student" ? "student" : "teacher");
}

export function passwordResetCookieName(): string {
  return deploymentCookieName("password_reset");
}
