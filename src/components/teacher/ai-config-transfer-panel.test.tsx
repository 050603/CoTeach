import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AiConfigTransferPanel } from "./ai-config-transfer-panel";
const config = { format: "coteach-ai-provider-config", version: 1, exportedAt: "2026-11-12T00:00:00.000Z", providers: [{ section: "providers", providerId: "openai", entry: { apiKey: "synthetic-hidden-key", models: ["custom"] } }] };
function upload(value: unknown = config) {
  const file = { size: 100, text: async () => JSON.stringify(value) };
  fireEvent.change(screen.getByLabelText("选择 AI 配置文件"), { target: { files: [file] } });
}
beforeEach(() => { vi.restoreAllMocks(); vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true, imported: 1 })); });
it("previews only counts and waits for apply before sending keys, then refreshes", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(<AiConfigTransferPanel onImported={refresh}/>);
  upload();
  expect(await screen.findByText("待导入 1 项配置")).toBeInTheDocument();
  expect(screen.getByText("AI 大模型 1 项")).toBeInTheDocument();
  expect(screen.queryByText("synthetic-hidden-key")).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "一键应用" }));
  expect(await screen.findByText("已导入 1 项 AI 服务配置。")).toBeInTheDocument();
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string)).toEqual({ action: "import", configuration: config });
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.queryByText("待导入 1 项配置")).not.toBeInTheDocument();
});
it("cancels a preview without changing the server", async () => {
  render(<AiConfigTransferPanel onImported={vi.fn()}/>); upload();
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  expect(screen.queryByText("待导入 1 项配置")).not.toBeInTheDocument(); expect(fetch).not.toHaveBeenCalled();
});
it("preserves provider-specific proxies and prompts checking the target proxy service", async () => {
  render(<AiConfigTransferPanel onImported={vi.fn().mockResolvedValue(undefined)}/>);
  const withProxy = { ...config, providers: [{ ...config.providers[0], entry: { ...config.providers[0].entry, proxy: "http://127.0.0.1:17890" } }] };
  upload(withProxy);
  expect(await screen.findByText("包含服务专属代理地址，请核对新系统的代理服务。")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "一键应用" }));
  await screen.findByText("已导入 1 项 AI 服务配置。");
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string).configuration).toEqual(withProxy);
});
it("rejects unsupported files locally", async () => {
  render(<AiConfigTransferPanel onImported={vi.fn()}/>); upload({ ...config, version: 2 });
  expect(await screen.findByRole("alert")).toHaveTextContent("格式、版本或字段无效");
  expect(fetch).not.toHaveBeenCalled();
});
it("retains the preview for retry if the import fails", async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ message: "保存失败" }, { status: 503 }));
  const refresh = vi.fn(); render(<AiConfigTransferPanel onImported={refresh}/>); upload();
  fireEvent.click(await screen.findByRole("button", { name: "一键应用" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
  expect(screen.getByText("待导入 1 项配置")).toBeInTheDocument(); expect(refresh).not.toHaveBeenCalled();
});
it("distinguishes successful import from a failed page refresh", async () => {
  render(<AiConfigTransferPanel onImported={vi.fn().mockRejectedValue(new Error("refresh"))}/>); upload();
  fireEvent.click(await screen.findByRole("button", { name: "一键应用" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("配置已导入，但页面刷新失败");
  expect(screen.queryByText("待导入 1 项配置")).not.toBeInTheDocument();
});
it("downloads configuration as a file and shows the plaintext-key notice", async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json(config));
  const create = vi.fn().mockReturnValue("blob:test");
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = vi.fn(); });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<AiConfigTransferPanel onImported={vi.fn()}/>);
  expect(screen.getByText(/含明文密钥/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "导出配置" }));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce(); expect(await screen.findByRole("status")).toHaveTextContent("配置已导出");
  vi.unstubAllGlobals();
});

it("previews the actual organization provider and sends the previewed organization version", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(<AiConfigTransferPanel organization={{ id: "north", version: 3 }} onImported={refresh}/>);
  const fromPlatform = { ...config, providers: [
    { ...config.providers[0], entry: { ...config.providers[0].entry, priority: 10 } },
    { section: "providers", providerId: "deepseek", entry: { apiKey: "alternate-secret", defaultModel: "priority-model", priority: 0 } },
    { section: "embedding", providerId: "openai-embedding", entry: { apiKey: "embedding-secret" } },
  ] };
  upload(fromPlatform);
  expect(await screen.findByText(/priority-model/)).toBeVisible();
  expect(screen.getByText(/另有 2 项/)).toBeVisible();
  expect(screen.queryByText("alternate-secret")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "一键应用" }));
  expect(await screen.findByText("已导入 1 项 AI 服务配置。")).toBeVisible();
  const [url, init] = vi.mocked(fetch).mock.calls[0];
  expect(url).toBe("/api/platform/admin/organizations/north/ai-config");
  expect(JSON.parse(init?.body as string)).toEqual({ action: "import", version: 3, configuration: fromPlatform });
  expect(refresh).toHaveBeenCalledOnce();
});
