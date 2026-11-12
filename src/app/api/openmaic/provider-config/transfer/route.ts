import { after } from "next/server";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { importProviderEntries, listProviders } from "@/lib/openmaic-bridge/provider-config-editor";
import {
  AI_CONFIG_MAX_BYTES, AI_CONFIG_SECTIONS, AiConfigTransferSchema,
} from "@/lib/teacher/ai-config-transfer";
import { validateUrlForSSRF } from "@/lib/openmaic/server/ssrf-guard";
import { embeddingProfile, isLocalOllamaEmbeddingEndpoint } from "@/lib/textbook/embedding";
import { queueTextbookEmbeddingReindex } from "@/lib/textbook/service";
import { runTextbookIngestJob } from "@/lib/textbook/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

// Both exporting shared secrets and replacing global connections require an administrator.
export async function POST(request: Request) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;

  let body: { action?: unknown; configuration?: unknown };
  try {
    const reader = request.body?.getReader();
    if (!reader) throw new Error("empty");
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > AI_CONFIG_MAX_BYTES) {
          await reader.cancel();
          return error("配置文件不能超过 5 MB。", 413);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object") throw new Error("invalid");
  } catch { return error("无法读取配置文件，请选择有效的 JSON 文件。", 400); }

  if (body.action === "export") {
    try {
      const sections = await Promise.all(AI_CONFIG_SECTIONS.map(async (section) => ({ section, entries: await listProviders(section) })));
      const providers = sections.flatMap(({ section, entries }) =>
        Object.entries(entries).map(([providerId, entry]) => ({ section, providerId, entry })));
      if (!providers.length) return error("尚无已保存的 AI 服务配置。", 400);
      const configuration = AiConfigTransferSchema.parse({
        format: "coteach-ai-provider-config", version: 1, exportedAt: new Date().toISOString(), providers,
      });
      const file = JSON.stringify(configuration, null, 2);
      if (Buffer.byteLength(file) + 256 > AI_CONFIG_MAX_BYTES) return error("配置超过迁移文件大小限制，请联系管理员。", 413);
      return new Response(file, { headers: {
        ...headers, "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="coteach-ai-config-${new Date().toISOString().slice(0, 10)}.json"`,
      } });
    } catch { return error("导出失败，未能完整读取已保存配置，请稍后重试。", 503); }
  }

  if (body.action !== "import") return error("不支持的配置迁移操作。", 400);
  const parsed = AiConfigTransferSchema.safeParse(body.configuration);
  if (!parsed.success) return error("配置文件格式、版本或字段无效，未修改任何设置。", 400);

  try {
    // Validate the entire bundle before the first write, using the same URL policy as manual saves.
    for (const { section, providerId, entry } of parsed.data.providers) {
      if (!entry.baseUrl) continue;
      const localEmbedding = section === "embedding" && isLocalOllamaEmbeddingEndpoint(providerId, entry.baseUrl);
      if (!localEmbedding && await validateUrlForSSRF(entry.baseUrl)) {
        return error("文件中包含不允许使用的服务地址，未修改任何设置。", 400);
      }
    }
    const hasEmbedding = parsed.data.providers.some((item) => item.section === "embedding");
    const previous = hasEmbedding ? embeddingProfile()?.fingerprint : undefined;
    await importProviderEntries(parsed.data.providers);
    const next = hasEmbedding ? embeddingProfile()?.fingerprint : undefined;
    if (next && next !== previous) {
      after(async () => {
        const revisions = await queueTextbookEmbeddingReindex(auth.claims.sub!);
        for (const revision of revisions) await runTextbookIngestJob(revision);
      });
    }
    return Response.json({ ok: true, imported: parsed.data.providers.length }, { headers });
  } catch { return error("导入未完成，请重新读取当前配置后重试。", 503); }
}

function error(message: string, status: number) {
  return Response.json({ message }, { status, headers });
}
