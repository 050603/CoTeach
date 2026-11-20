import { after } from "next/server";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { importProviderEntries, listProviders } from "@/lib/openmaic-bridge/provider-config-editor";
import { AI_CONFIG_SECTIONS, AiConfigTransferSchema } from "@/lib/teacher/ai-config-transfer";
import {
  aiConfigTransferError as error, aiConfigTransferFile, aiConfigTransferHeaders as headers, readAiConfigTransferRequest,
} from "@/lib/teacher/ai-config-transfer-server";
import { validateUrlForSSRF } from "@/lib/openmaic/server/ssrf-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Both exporting shared secrets and replacing global connections require an administrator.
export async function POST(request: Request) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;

  const read = await readAiConfigTransferRequest(request);
  if ("response" in read) return read.response;
  const { body } = read;

  if (body.action === "export") {
    try {
      const sections = await Promise.all(AI_CONFIG_SECTIONS.map(async (section) => ({ section, entries: await listProviders(section) })));
      const providers = sections.flatMap(({ section, entries }) =>
        Object.entries(entries).map(([providerId, entry]) => ({ section, providerId, entry })));
      return aiConfigTransferFile(providers);
    } catch { return error("导出失败，未能完整读取已保存配置，请稍后重试。", 503); }
  }

  if (body.action !== "import") return error("不支持的配置迁移操作。", 400);
  const parsed = AiConfigTransferSchema.safeParse(body.configuration);
  if (!parsed.success) return error("配置文件格式、版本或字段无效，未修改任何设置。", 400);

  try {
    const embeddings = parsed.data.providers.some((item) => item.section === "embedding")
      ? await import("@/lib/textbook/embedding") : null;
    // Validate the entire bundle before the first write, using the same URL policy as manual saves.
    for (const { section, providerId, entry } of parsed.data.providers) {
      if (!entry.baseUrl) continue;
      const localEmbedding = section === "embedding" && embeddings?.isLocalOllamaEmbeddingEndpoint(providerId, entry.baseUrl);
      if (!localEmbedding && await validateUrlForSSRF(entry.baseUrl)) {
        return error("文件中包含不允许使用的服务地址，未修改任何设置。", 400);
      }
    }
    const previous = embeddings?.embeddingProfile()?.fingerprint;
    await importProviderEntries(parsed.data.providers);
    const next = embeddings?.embeddingProfile()?.fingerprint;
    if (next && next !== previous) {
      after(async () => {
        const [{ queueTextbookEmbeddingReindex }, { runTextbookIngestJob }] = await Promise.all([
          import("@/lib/textbook/service"), import("@/lib/textbook/worker"),
        ]);
        const revisions = await queueTextbookEmbeddingReindex(auth.claims.sub!);
        for (const revision of revisions) await runTextbookIngestJob(revision);
      });
    }
    return Response.json({ ok: true, imported: parsed.data.providers.length }, { headers });
  } catch { return error("导入未完成，请重新读取当前配置后重试。", 503); }
}
