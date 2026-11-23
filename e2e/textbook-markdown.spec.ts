import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import type { TextbookDetailPayload } from "../src/app/teacher/textbooks/textbook-view-types";

// A disposable PostgreSQL database and a matching isolated server are required.
const fixturePath = process.env.OPENPBL_TEXTBOOK_MARKDOWN_FIXTURE;
const fixture = fixturePath && existsSync(fixturePath) ? JSON.parse(readFileSync(fixturePath, "utf8")) as { token: string; databaseUrl: string } : null;
const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL;
const isolated = fixture && baseURL && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname) && new URL(fixture.databaseUrl).pathname === "/textbook_markdown_validation";
test.skip(!isolated, "Provide OPENPBL_TEXTBOOK_MARKDOWN_FIXTURE and a loopback server using the disposable textbook_markdown_validation database.");
test.use({ baseURL });

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 576 }, { width: 390, height: 640 }]) {
  test(`Markdown upload, persisted structure, source download and reading at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await page.context().addCookies([{ name: "openpbl_teacher", value: fixture!.token, url: baseURL!, httpOnly: true, sameSite: "Lax" }]);
    const title = `Markdown 教材 ${viewport.width} ${Date.now()}`;
    const code = 'if (ready) {\n  console.log("<script>原文</script>");\n}';
    const source = `# ${title}\n\n## 第一节 边界条件\n\n原文定义：结果为42，仅在条件成立时有效。\n\n3. 检查条件\n4. 计算结果\n\n| 条件 | 结果 |\n| --- | --- |\n| 成立 | 42 |\n\n\`\`\`js\n${code}\n\`\`\`\n\n$$\nx = 6 \\times 7\n$$\n\n![教材示意图](images/diagram.png)\n`;
    await page.goto("/teacher/textbooks");
    const uploadedResponse = page.waitForResponse(response => response.url().endsWith("/api/textbooks") && response.request().method() === "POST");
    await page.getByLabel("上传 DOCX、PDF 或 Markdown 教材").setInputFiles({ name: "资料.MD", mimeType: "text/plain", buffer: Buffer.from(source) });
    const response = await uploadedResponse;
    expect(response.status()).toBe(201);
    const uploaded = await response.json() as { textbook: { id: string }; revision: { id: string; format: string } };
    expect(uploaded.revision.format).toBe("MARKDOWN");
    const details = async () => {
      const result = await page.request.get(`/api/textbooks/${uploaded.textbook.id}`);
      expect(result.ok()).toBeTruthy();
      return result.json() as Promise<TextbookDetailPayload>;
    };
    await page.goto("/teacher/textbooks");
    await expect.poll(async () => (await details()).sourceBlocks?.length || 0, { timeout: 45_000 }).toBeGreaterThan(5);
    const data = await details();
    expect(["READY", "WAITING_EMBEDDING"]).toContain(data.revision?.status);
    expect(data.revision?.metadata?.usableBlockCount).toBeGreaterThan(0);
    expect(data.sections).toHaveLength(2);
    const section = data.sections!.find(item => item.title === "边界条件")!;
    expect(section).toBeTruthy();
    const preview = await page.request.get(`/api/textbooks/${uploaded.textbook.id}?view=section-preview&revisionId=${uploaded.revision.id}&sectionId=${section.id}`);
    expect(preview.ok()).toBeTruthy();
    const { excerpts } = await preview.json();
    expect(excerpts).toHaveLength(3);
    expect(excerpts[0]).toMatchObject({ sectionId: section.id, text: "原文定义：结果为42，仅在条件成立时有效。" });
    expect(excerpts.every((excerpt: { sectionId: string }) => excerpt.sectionId === section.id)).toBeTruthy();
    const recommendations = await page.request.post("/api/textbooks/recommendations", {
      headers: { Origin: new URL(baseURL!).origin }, data: { query: "我想讲边界条件，仅在条件成立时结果有效。" },
    });
    expect(recommendations.ok()).toBeTruthy();
    expect(await recommendations.json()).toMatchObject({ related: true, items: expect.arrayContaining([
      { book: expect.objectContaining({ id: uploaded.textbook.id }), section: { id: section.id, title: "边界条件" } },
    ]) });
    expect(data.sourceBlocks!.find(item => item.metadata?.markdownType === "code")?.content).toBe(code);
    expect(data.sourceBlocks!.find(item => item.blockType === "TABLE")?.content).toContain("42");
    expect(data.sourceBlocks!.every(item => item.metadata?.sourceType === "MARKDOWN" && typeof item.metadata.startLine === "number")).toBeTruthy();
    const original = await page.request.get(data.source!.url);
    expect(original.headers()["content-type"]).toContain("text/markdown");
    expect(await original.text()).toBe(source);
    const search = await page.request.get(`/api/textbooks/${uploaded.textbook.id}/search?q=${encodeURIComponent("边界条件")}`);
    expect(search.ok()).toBeTruthy();
    expect((await search.json()).hits.length).toBeGreaterThan(0);
    await page.goto(`/teacher/textbooks/${uploaded.textbook.id}?view=read&section=${section.id}`);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page.getByLabel("教材代码")).toBeVisible();
    expect(await page.getByLabel("教材代码").textContent()).toBe(code);
    await expect(page.getByText("3. 检查条件", { exact: true })).toBeVisible();
    await page.getByText(/解析提示（/).click();
    await expect(page.getByText(/images\/diagram.png/).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
    await page.screenshot({ path: info.outputPath(`markdown-${viewport.width}.png`), fullPage: true });
    const duplicate = await page.request.post("/api/textbooks", { headers: { Origin: new URL(baseURL!).origin }, multipart: { file: { name: "资料.markdown", mimeType: "text/markdown", buffer: Buffer.from(source) } } });
    expect(duplicate.status()).toBe(200);
    expect(await duplicate.json()).toMatchObject({ deduplicated: true, revision: { id: uploaded.revision.id } });
  });
}
