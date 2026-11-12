import { getAuthCookieOptions } from "./session";
import { passwordResetCookieName } from "./deployment";

export function readPasswordResetCookie(request: Request): string | undefined {
  const name = passwordResetCookieName();
  return request.headers.get("cookie")?.split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function passwordResetCookie(token: string, maxAge: number): string {
  const options = getAuthCookieOptions(maxAge);
  const name = passwordResetCookieName();
  const path = name.startsWith("__Host-") ? "/" : "/api/platform/auth";
  return `${name}=${token}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${options.secure ? "; Secure" : ""}`;
}
