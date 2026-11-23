import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { textbookApiError } from "@/lib/textbook/http";
import { listTextbookRecommendations } from "@/lib/textbook/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TopicSchema = z.object({ query: z.string().trim().max(240) }).strict();

async function recommendations(request: Request) {
  if (request.method === "POST") {
    const csrf = requireSameOrigin(request);
    if (csrf) return csrf;
  }
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const topic = TopicSchema.safeParse(request.method === "POST" ? await request.json().catch(() => null) : { query: "" });
  if (!topic.success) return Response.json({ code: "INVALID_TEXTBOOK_TOPIC", message: "教材推荐主题无效。" }, { status: 400 });
  try {
    return Response.json(await listTextbookRecommendations(topic.data.query, request.signal), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return textbookApiError(request, error, "TEXTBOOK_RECOMMENDATIONS_FAILED", "暂时无法读取推荐教材。 ");
  }
}

export { recommendations as GET, recommendations as POST };
