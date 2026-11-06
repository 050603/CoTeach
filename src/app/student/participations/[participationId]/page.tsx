import { ClassroomWorkspace } from "@/components/platform/classroom-workspace";
export default async function Page({ params, searchParams }: { params: Promise<{ participationId: string }>; searchParams: Promise<{ returnTo?: string | string[] }> }) {
  const returnTo = (await searchParams).returnTo;
  let returnHref: string | undefined;
  if (typeof returnTo === "string" && !/[\\\u0000-\u0020]/.test(returnTo)) {
    try {
      const url = new URL(returnTo, "https://coteach.local");
      if (returnTo.startsWith("/") && url.origin === "https://coteach.local" && /^\/student\/courses\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) returnHref = `${url.pathname}${url.search}`;
    } catch { /* Historical links continue to return to their classroom activity. */ }
  }
  return <ClassroomWorkspace participationId={(await params).participationId} returnHref={returnHref} />;
}
