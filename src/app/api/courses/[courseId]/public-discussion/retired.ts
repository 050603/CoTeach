/** Keep legacy clients from restarting retired discussions or invoking providers. */
export function publicDiscussionRetired(): Response {
  return Response.json({
    code: "PUBLIC_DISCUSSION_RETIRED",
    message: "公开讨论功能已下线。",
  }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
