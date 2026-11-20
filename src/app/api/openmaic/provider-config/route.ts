import { getOrganizationAi, organizationAiSettingsLocked, withOrganizationAiRequest } from "@/lib/organizations/ai-context";
import { after } from "next/server";
import { z } from "zod";
import { SectionSchema, ProviderIdSchema, SaveSchema } from "@/lib/teacher/ai-config-transfer";
import {
  deleteProviderEntry,
  getProviderEntry,
  type ProviderEntry,
  listProviders,
  saveProviderEntry,
} from "@/lib/openmaic-bridge/provider-config-editor";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { validateUrlForSSRF } from "@/lib/openmaic/server/ssrf-guard";
import { embeddingProfile, isLocalOllamaEmbeddingEndpoint } from "@/lib/textbook/embedding";
import { queueTextbookEmbeddingReindex } from "@/lib/textbook/service";
import { runTextbookIngestJob } from "@/lib/textbook/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DeleteSchema = z.object({
  section: SectionSchema,
  providerId: ProviderIdSchema,
}).strict();

async function handleGet(request: Request) {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const section = SectionSchema.safeParse(new URL(request.url).searchParams.get("section") ?? "providers");
  if (!section.success) return apiError(request, "INVALID_SECTION", "Provider section is invalid.", 400);
  if (getOrganizationAi()) return organizationAiSettingsLocked();
  const providers = await listProviders(section.data);
  return Response.json({
    section: section.data,
    providers: Object.fromEntries(
      Object.entries(providers).map(([id, entry]) => [
        id,
        publicEntry(entry),
      ]),
    ),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function handlePost(request: Request) {
  const csrfError = requireSameOrigin(request);
  if (csrfError) return csrfError;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  if (getOrganizationAi()) return organizationAiSettingsLocked();
  const parsed = SaveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(request, "INVALID_PROVIDER", "Provider configuration is invalid.", 400);
  const allowedLocalEmbedding = parsed.data.section === "embedding"
    && parsed.data.baseUrl
    && isLocalOllamaEmbeddingEndpoint(parsed.data.providerId, parsed.data.baseUrl);
  if (parsed.data.baseUrl && !allowedLocalEmbedding) {
    const ssrfError = await validateUrlForSSRF(parsed.data.baseUrl);
    if (ssrfError) return apiError(request, "INVALID_PROVIDER_URL", "Provider URL is not allowed.", 400);
  }
  const previousEmbeddingFingerprint = parsed.data.section === "embedding" ? embeddingProfile()?.fingerprint : undefined;
  await saveProviderEntry(parsed.data.section, parsed.data.providerId, {
    ...parsed.data,
    timingCalibrations: parsed.data.timingCalibrations as never,
    apiKey: parsed.data.apiKey ?? "",
  });
  const saved = await getProviderEntry(parsed.data.section, parsed.data.providerId);
  if (!saved) return apiError(request, "PROVIDER_SAVE_UNCONFIRMED", "配置保存后未能读取，请重试。", 503);
  const nextEmbeddingFingerprint = parsed.data.section === "embedding" ? embeddingProfile()?.fingerprint : undefined;
  if (nextEmbeddingFingerprint && nextEmbeddingFingerprint !== previousEmbeddingFingerprint) {
    after(async () => {
      const revisionIds = await queueTextbookEmbeddingReindex(auth.claims.sub!);
      for (const revisionId of revisionIds) await runTextbookIngestJob(revisionId);
    });
  }
  return Response.json({ ok: true, section: parsed.data.section, providerId: parsed.data.providerId, provider: publicEntry(saved) }, { headers: { "Cache-Control": "private, no-store" } });
}

function publicEntry(entry: ProviderEntry) {
  return { hasApiKey: Boolean(entry.apiKey), baseUrl: entry.baseUrl, models: entry.models,
    enabled: entry.enabled, defaultModel: entry.defaultModel, priority: entry.priority,
    dimensions: entry.dimensions,
    thinkingScenarioConfigs: entry.thinkingScenarioConfigs,
    defaultVoice: entry.defaultVoice, scenarioConfigs: entry.scenarioConfigs,
    timingCalibrations: entry.timingCalibrations };
}

async function handleDelete(request: Request) {
  const csrfError = requireSameOrigin(request);
  if (csrfError) return csrfError;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  if (getOrganizationAi()) return organizationAiSettingsLocked();
  const parsed = DeleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(request, "INVALID_PROVIDER", "Provider configuration is invalid.", 400);
  await deleteProviderEntry(parsed.data.section, parsed.data.providerId);
  return Response.json({ ok: true });
}

function apiError(request: Request, code: string, message: string, status: number): Response {
  return Response.json(
    { code, message, requestId: request.headers.get("x-request-id") ?? "unknown" },
    { status },
  );
}

export const GET = withOrganizationAiRequest(handleGet, "teacher");
export const POST = withOrganizationAiRequest(handlePost, "teacher");
export const DELETE = withOrganizationAiRequest(handleDelete, "teacher");
