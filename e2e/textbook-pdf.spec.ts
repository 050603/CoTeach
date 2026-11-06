import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { TextbookDetailPayload } from "../src/app/teacher/textbooks/textbook-view-types";

/** Run against the disposable PDF database seeded by the runtime acceptance setup. */
type PdfFixture = { token: string; books: Array<{ kind: string; textbookId: string; revisionId: string }>; databaseUrl: string };
const fixturePath = process.env.OPENPBL_TEXTBOOK_PDF_FIXTURE;
const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL;
const fixture = fixturePath && existsSync(fixturePath) ? JSON.parse(readFileSync(fixturePath, "utf8")) as PdfFixture : null;
const isolated = fixture && baseURL && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname) && new URL(fixture.databaseUrl).pathname === "/textbook_pdf_validation";
test.skip(!isolated, "Provide OPENPBL_TEXTBOOK_PDF_FIXTURE and an explicit loopback acceptance server using the disposable textbook_pdf_validation database.");
test.use({ baseURL });

async function authenticate(page: Page) {
  await page.context().addCookies([{ name: "openpbl_teacher", value: fixture!.token, url: baseURL!, httpOnly: true, sameSite: "Lax" }]);
}
async function details(page: Page, id: string) {
  const response = await page.request.get(`/api/textbooks/${id}`);
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<TextbookDetailPayload>;
}
async function noHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 576 }, { width: 390, height: 640 }]) {
  test(`real PDF source, region, protected Range and responsive reading at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await authenticate(page);
    const id = fixture!.books.find(book => book.kind === "text")!.textbookId;
    const data = await details(page, id);
    const block = data.sourceBlocks!.find(item => item.blockType === "PARAGRAPH" && typeof item.metadata?.pageNumber === "number" && item.metadata?.bbox && item.sectionId)!;
    expect(block).toBeTruthy();
    const errors: string[] = [];
    const sourceRequests: string[] = [];
    page.on("request", request => { if (request.url().endsWith("/source")) sourceRequests.push(request.url()); });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`/teacher/textbooks/${id}?view=read&section=${block.sectionId}`);
    await expect(page.getByRole("heading", { name: data.textbook.title, exact: true })).toBeVisible();
    await expect(page.getByLabel("PDF 原页与校对")).toHaveCount(0);
    expect(sourceRequests).toEqual([]);
    await page.locator(`#source-${block.id}`).getByRole("button", { name: `查看原页 · 第 ${block.metadata!.pageNumber} 页`, exact: true }).click();
    const preview = page.getByLabel("PDF 原页与校对");
    await expect(preview).toBeVisible();
    await expect(preview.locator("canvas")).toBeVisible({ timeout: 30_000 });
    await expect(preview.getByLabel("原文对应区域")).toBeVisible();
    const region = await preview.getByLabel("原文对应区域").boundingBox();
    expect(region!.width).toBeGreaterThan(0);
    const canvasWidth = await preview.locator("canvas").evaluate(element => (element as HTMLCanvasElement).width);
    await preview.getByRole("button", { name: "放大原页", exact: true }).click();
    await expect.poll(async () => preview.locator("canvas").evaluate(element => (element as HTMLCanvasElement).width)).toBeGreaterThan(canvasWidth);
    expect((await preview.getByLabel("原文对应区域").boundingBox())!.width).toBeGreaterThan(region!.width);
    await noHorizontalOverflow(page);
    await preview.getByRole("button", { name: "适合宽度", exact: true }).click();
    await expect.poll(async () => preview.locator("canvas").evaluate(element => (element as HTMLCanvasElement).width)).toBe(canvasWidth);
    const response = await page.request.get(data.source!.url, { headers: { Range: "bytes=0-15" } });
    expect(response.status()).toBe(206);
    expect(response.headers()["content-range"]).toMatch(/^bytes 0-15\//);
    expect((await response.body()).length).toBe(16);
    await noHorizontalOverflow(page);
    if (viewport.width < 901) {
      await expect(page.getByLabel("教材阅读区")).toBeHidden();
      await page.getByRole("button", { name: "阅读章节", exact: true }).click();
      await expect(page.getByLabel("教材阅读区")).toBeVisible();
      await expect(preview).toBeHidden();
      await page.getByRole("button", { name: "返回原页", exact: true }).click();
      await expect(preview).toBeVisible();
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({ path: info.outputPath(`pdf-reading-${viewport.width}x${viewport.height}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("real scanned PDF upload persists after navigation, accepts a correction and keeps its older version immutable", async ({ page }, info) => {
  test.setTimeout(120_000);
  await authenticate(page);
  const document = await PDFDocument.load(readFileSync(path.join(path.dirname(fixturePath!), "scan.pdf")));
  document.setTitle(`PDF browser regression ${Date.now()}`);
  const bytes = Buffer.from(await document.save());
  await page.goto("/teacher/textbooks");
  const upload = page.waitForResponse(response => response.url().endsWith("/api/textbooks") && response.request().method() === "POST");
  await page.getByLabel("上传 DOCX、PDF 或 Markdown 教材").setInputFiles({ name: "扫描教材浏览器验收.pdf", mimeType: "application/pdf", buffer: bytes });
  const uploadResponse = await upload;
  expect(uploadResponse.status()).toBe(201);
  const uploaded = await uploadResponse.json() as { textbook: { id: string }; revision: { id: string } };
  const id = uploaded.textbook.id;
  const originalRevisionId = uploaded.revision.id;
  // The worker belongs to the server, so navigation does not cancel parsing.
  await page.goto("/teacher/textbooks");
  await expect.poll(async () => (await details(page, id)).sourceBlocks?.length || 0, { timeout: 45_000 }).toBeGreaterThan(0);
  let data = await details(page, id);
  expect(data.revision?.status).toBe("WAITING_OCR");
  const originalBlock = data.sourceBlocks!.find(block => block.metadata?.reviewStatus === "needs_review")!;
  expect(originalBlock).toBeTruthy();
  const originalContent = originalBlock.content;
  await page.goto(`/teacher/textbooks/${id}?view=read&section=${originalBlock.sectionId || "unassigned"}`);
  await page.getByRole("button", { name: /待核对 \d+ 处/ }).click();
  await page.getByRole("button", { name: "校对此处内容", exact: true }).click();
  const form = page.getByRole("form", { name: "校对教材原文" });
  await form.getByLabel("内容类型").selectOption("PARAGRAPH");
  const corrected = "Teacher verified: the correct result is 25, not 15.";
  await form.getByLabel("原文内容").fill(corrected);
  const correction = page.waitForResponse(response => response.url().endsWith("/corrections") && response.request().method() === "POST");
  await form.getByRole("button", { name: "确认校对并保存新版本" }).click();
  expect((await correction).status()).toBe(202);
  await expect(page.getByText(/校对已保存，正在整理新版本/)).toBeVisible();
  await expect.poll(async () => (await details(page, id)).sourceBlocks?.some(block => block.content === corrected), { timeout: 45_000 }).toBeTruthy();
  data = await details(page, id);
  expect(data.revision!.id).not.toBe(originalRevisionId);
  const oldResponse = await page.request.get(`/api/textbooks/${id}?revisionId=${originalRevisionId}`);
  expect(oldResponse.ok()).toBeTruthy();
  const oldData = await oldResponse.json() as TextbookDetailPayload;
  expect(oldData.sourceBlocks!.find(block => block.id === originalBlock.id)!.content).toBe(originalContent);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "教材版本" })).toBeVisible();
  await page.getByRole("combobox", { name: "教材版本" }).selectOption(originalRevisionId);
  await expect.poll(async () => page.getByRole("combobox", { name: "教材版本" }).inputValue()).toBe(originalRevisionId);
  await noHorizontalOverflow(page);
  await page.screenshot({ path: info.outputPath("pdf-correction-old-version.png"), fullPage: true });
  const verifiedRevisionId = data.revision!.id;
  await page.getByRole("combobox", { name: "教材版本" }).selectOption(verifiedRevisionId);
  await expect(page.getByRole("combobox", { name: "教材版本" })).toHaveValue(verifiedRevisionId);
  await page.getByRole("button", { name: "查看原页", exact: true }).click();
  const recognition = page.waitForResponse(response => response.url().endsWith("/recognize") && response.request().method() === "POST");
  await page.getByRole("button", { name: "重新识别此页", exact: true }).click();
  expect((await recognition).status()).toBe(202);
  await expect.poll(async () => (await details(page, id)).revision!.id, { timeout: 45_000 }).not.toBe(verifiedRevisionId);
  const recognized = await details(page, id);
  expect(recognized.sourceBlocks!.some(block => block.content === corrected && block.metadata?.reviewStatus === "corrected")).toBeTruthy();
});

test("promoting a PDF paragraph to a heading adds a subsection without renaming its original chapter", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page);
  // Give this regression its own source identity so repeated runs preserve the shared text demo.
  const document = await PDFDocument.load(readFileSync(path.join(path.dirname(fixturePath!), "text.pdf")));
  document.setTitle(`PDF heading regression ${Date.now()}`);
  await page.goto("/teacher/textbooks");
  const upload = page.waitForResponse(response => response.url().endsWith("/api/textbooks") && response.request().method() === "POST");
  await page.getByLabel("上传 DOCX、PDF 或 Markdown 教材").setInputFiles({ name: "文字教材标题校对验收.pdf", mimeType: "application/pdf", buffer: Buffer.from(await document.save()) });
  const uploadedResponse = await upload;
  expect(uploadedResponse.status()).toBe(201);
  const uploaded = await uploadedResponse.json() as { textbook: { id: string } };
  const id = uploaded.textbook.id;
  await expect.poll(async () => (await details(page, id)).sourceBlocks?.filter(block => block.blockType === "PARAGRAPH").length || 0, { timeout: 45_000 }).toBeGreaterThanOrEqual(2);
  const original = await details(page, id);
  const block = original.sourceBlocks!.filter(item => item.blockType === "PARAGRAPH")[1];
  const chapter = original.sections!.find(section => section.id === block.sectionId)!;
  const originalTitle = chapter.title;
  const originalContent = block.content;
  const originalRevisionId = original.revision!.id;
  expect(originalTitle).not.toBe("1.1 Verified subsection");
  await page.goto(`/teacher/textbooks/${id}?view=read&section=${chapter.id}`);
  await page.locator(`#source-${block.id}`).getByRole("button", { name: `查看原页 · 第 ${block.metadata!.pageNumber} 页`, exact: true }).click();
  await page.getByRole("button", { name: "校对此处内容", exact: true }).click();
  const form = page.getByRole("form", { name: "校对教材原文" });
  await form.getByLabel("内容类型").selectOption("HEADING");
  await form.getByLabel("标题层级").selectOption("2");
  await form.getByLabel("所属章节").selectOption(chapter.id);
  await form.getByLabel("原文内容").fill("1.1 Verified subsection");
  const correction = page.waitForResponse(response => response.url().endsWith("/corrections") && response.request().method() === "POST");
  await form.getByRole("button", { name: "确认校对并保存新版本" }).click();
  const correctionResponse = await correction;
  expect(correctionResponse.status()).toBe(202);
  expect(correctionResponse.request().postDataJSON()).toMatchObject({ changes: [{ blockId: block.id, content: "1.1 Verified subsection", blockType: "HEADING", headingLevel: 2, sectionId: chapter.id }] });
  await expect.poll(async () => (await details(page, id)).revision!.id, { timeout: 45_000 }).not.toBe(originalRevisionId);
  const corrected = await details(page, id);
  const retainedChapter = corrected.sections!.find(section => section.title === originalTitle)!;
  const subsection = corrected.sections!.find(section => section.title === "1.1 Verified subsection")!;
  expect(retainedChapter).toBeTruthy();
  expect(subsection).toBeTruthy();
  expect(subsection.level).toBe(2);
  expect(subsection.parentId).toBe(retainedChapter.id);
  const correctedBlock = corrected.sourceBlocks!.find(item => item.blockKey === block.blockKey)!;
  expect(correctedBlock).toMatchObject({ content: "1.1 Verified subsection", blockType: "HEADING", sectionId: subsection.id });
  const oldResponse = await page.request.get(`/api/textbooks/${id}?revisionId=${originalRevisionId}`);
  expect(oldResponse.ok()).toBeTruthy();
  const old = await oldResponse.json() as TextbookDetailPayload;
  expect(old.sections!.find(section => section.id === chapter.id)!.title).toBe(originalTitle);
  expect(old.sourceBlocks!.find(item => item.id === block.id)!.content).toBe(originalContent);
  await page.goto(`/teacher/textbooks/${id}?view=read&section=${subsection.id}`);
  const navigation = page.getByRole("navigation", { name: "教材章节目录", exact: true });
  await expect(navigation.getByText(originalTitle, { exact: true })).toBeVisible();
  await expect(navigation.getByText("1.1 Verified subsection", { exact: true })).toBeVisible();
  await expect(page.getByLabel("教材阅读区").getByRole("heading", { name: "1.1 Verified subsection", exact: true }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await page.screenshot({ path: info.outputPath("pdf-paragraph-promoted-to-heading.png"), fullPage: true });
});
