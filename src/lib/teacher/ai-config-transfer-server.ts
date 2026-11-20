import { AI_CONFIG_MAX_BYTES, AiConfigTransferSchema, type AiConfigTransfer } from "./ai-config-transfer";

export const aiConfigTransferHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export function aiConfigTransferError(message: string, status: number) {
  return Response.json({ message }, { status, headers: aiConfigTransferHeaders });
}

export async function readAiConfigTransferRequest(request: Request): Promise<
  { body: { action?: unknown; configuration?: unknown; version?: unknown } } | { response: Response }
> {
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
          return { response: aiConfigTransferError("配置文件不能超过 5 MB。", 413) };
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid");
    return { body };
  } catch {
    return { response: aiConfigTransferError("无法读取配置文件，请选择有效的 JSON 文件。", 400) };
  }
}

export function aiConfigTransferFile(providers: ReadonlyArray<{
  section: AiConfigTransfer["providers"][number]["section"]; providerId: string; entry: unknown;
}>) {
  if (!providers.length) return aiConfigTransferError("尚无已保存的 AI 服务配置。", 400);
  const exportedAt = new Date().toISOString();
  const file = JSON.stringify(AiConfigTransferSchema.parse({
    format: "coteach-ai-provider-config", version: 1, exportedAt, providers,
  }), null, 2);
  if (Buffer.byteLength(file) + 256 > AI_CONFIG_MAX_BYTES) {
    return aiConfigTransferError("配置超过迁移文件大小限制，请联系管理员。", 413);
  }
  return new Response(file, { headers: {
    ...aiConfigTransferHeaders, "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="coteach-ai-config-${exportedAt.slice(0, 10)}.json"`,
  } });
}
