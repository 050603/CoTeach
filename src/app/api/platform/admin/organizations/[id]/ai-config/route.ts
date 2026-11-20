import { z } from "zod";
import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { planOrganizationProviderImport } from "@/lib/organizations/provider-transfer";
import { exportOrganizationProviders, importOrganizationProviders, OrganizationError } from "@/lib/organizations/service";
import { AiConfigTransferSchema } from "@/lib/teacher/ai-config-transfer";
import {
  aiConfigTransferError, aiConfigTransferFile, aiConfigTransferHeaders, readAiConfigTransferRequest,
} from "@/lib/teacher/ai-config-transfer-server";

export const runtime = "nodejs";

const importSchema = z.object({
  version: z.number().int().positive(),
  configuration: AiConfigTransferSchema,
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "admin");
  if ("response" in auth) return auth.response;
  const read = await readAiConfigTransferRequest(request);
  if ("response" in read) return read.response;
  const { body } = read;
  const { id } = await params;

  try {
    if (body.action === "export") return aiConfigTransferFile(await exportOrganizationProviders(id));
    if (body.action !== "import") return aiConfigTransferError("不支持的配置迁移操作。", 400);
    const parsed = importSchema.safeParse(body);
    if (!parsed.success) return aiConfigTransferError("配置文件或组织版本无效，未修改任何设置。", 400);
    const entries = planOrganizationProviderImport(parsed.data.configuration);
    if (!entries.length) return aiConfigTransferError("文件中没有组织可用的 AI 服务配置。", 400);
    await importOrganizationProviders(id, parsed.data.version, entries);
    return Response.json({ ok: true, imported: entries.length }, { headers: aiConfigTransferHeaders });
  } catch (error) {
    if (error instanceof OrganizationError) return aiConfigTransferError(error.message, error.status);
    return aiConfigTransferError(body.action === "export" ? "导出失败，未能完整读取已保存配置。" : "导入未完成，请重新读取当前配置后重试。", 503);
  }
}
