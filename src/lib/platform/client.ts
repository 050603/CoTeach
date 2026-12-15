import { browserAppPathname, browserAppUrl } from "@/lib/browser/campus-path";
export async function teacherPlatformFetch(input: RequestInfo | URL, init?: RequestInit) {
  const response = await fetch(input, init);
  if (response.status === 401 && typeof window !== "undefined") {
    const redirect = `${browserAppPathname()}${location.search}`;
    location.replace(browserAppUrl(`/teacher/login?reason=session-expired&redirect=${encodeURIComponent(redirect)}`));
  }
  return response;
}
