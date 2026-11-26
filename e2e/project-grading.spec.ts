import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "../src/lib/auth/deployment";
import type { ProjectGrade, ProjectGradeArtifact, ProjectGradeParticipant } from "../src/lib/evaluation/project-grade-contract";
import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) throw new Error("Use a local grading acceptance service.");
const instanceId = "fixture-project-grading";
const endpoint = `/api/platform/classroom-instances/${instanceId}/project-grades`;
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });

async function sampleWord() {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word 原件中的实验结论</w:t></w:r></w:p></w:body></w:document>');
  return zip.generateAsync({ type: "nodebuffer" });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 640 }]) {
  test(`teacher previews submitted work and publishes an independent grade at ${viewport.width}x${viewport.height}`, async ({ page, context }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || "deploy/secrets/jwt_secret.txt", "utf8").trim();
    const token = await new SignJWT({ role: "teacher", sv: 1, username: "grading", displayName: "验收教师" })
      .setProtectedHeader({ alg: "HS256" }).setSubject("grading-teacher").setIssuer("openpbl").setAudience(authTokenAudience())
      .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
    await context.addCookies([{ name: authCookieName("teacher"), value: token, domain: new URL(baseURL).hostname, path: "/", secure: isSecureCookieDeployment(), httpOnly: true, sameSite: "Lax" }]);
    const pdf = await PDFDocument.create();
    pdf.addPage([240, 300]).drawText("Student project", { x: 20, y: 225, size: 20 });
    const pdfBytes = Buffer.from(await pdf.save());
    const docx = await sampleWord();
    const at = "2026-09-11T09:00:00.000Z";
    const teacher = { role: "teacher", id: "grading-teacher", username: "grading", displayName: "验收教师" };
    let grade: ProjectGrade = { status: "published", processScore: null, score: 65, comment: "", version: 1, artifactVersionId: "code", updatedAt: "2026-09-11T08:00:00.000Z" };
    const submitted: ProjectGradeParticipant = { participationId: "participant", studentId: "s", username: "202601", studentName: "李明", grade, artifactCount: 4, latestSubmittedAt: at };
    const absent: ProjectGradeParticipant = { ...submitted, participationId: "absent", studentId: "a", username: "202602", studentName: "王林", grade: null, artifactCount: 0, latestSubmittedAt: null };
    const report: ProjectGradeArtifact = { versionId: "report", sequence: 2, type: "DOCUMENT_ARCHIVE", stageKey: "make", title: "项目报告", submittedAt: at, fileName: null, mimeType: "text/html", fileUrl: null, uploadId: null, sourceHtml: "<p>报告中的真实测量数据</p>" };
    const artifacts: ProjectGradeArtifact[] = [report,
      { ...report, sequence: 1, versionId: "code", type: "CODE_ARCHIVE", title: "实验代码", sourceHtml: "<h2>main.py</h2><pre><code>print(42)</code></pre>" },
      { ...report, versionId: "pdf", type: "PDF_ARCHIVE", title: "附件 PDF", fileName: "report.pdf", fileUrl: "/api/uploads/pdf", mimeType: "application/pdf", uploadId: "pdf", sourceHtml: null },
      { ...report, versionId: "docx", type: "FILE_ARCHIVE", title: "Word 报告", fileName: "report.docx", fileUrl: "/api/uploads/docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", uploadId: "docx", sourceHtml: null },
    ];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    let requests = 0;
    await context.route("**/api/**", async route => {
      const request = route.request(), url = new URL(request.url());
      const json = (body: unknown) => route.fulfill({ json: body });
      if (request.method() === "GET") {
        if (url.pathname === "/api/auth/me") return json({ user: teacher });
        if (url.pathname === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
        if (url.pathname === "/api/uploads/pdf") return route.fulfill({ contentType: "application/pdf", body: pdfBytes });
        if (url.pathname === "/api/uploads/docx") return route.fulfill({ contentType: artifacts[3].mimeType!, body: docx });
        if (url.pathname === endpoint && !url.searchParams.has("participationId")) return json({ instance: { id: instanceId, offeringId: "offering", title: "探究课堂" }, participants: [{ ...submitted, grade }, absent] });
        if (url.pathname === endpoint && url.searchParams.get("participationId") === absent.participationId) return json({ participant: absent, artifacts: [], processSummary: [], processReport: null });
        if (url.pathname === endpoint && url.searchParams.get("participationId") === submitted.participationId) return json({ participant: { ...submitted, grade }, artifacts, processSummary: ["提交了观察报告和两次实验记录。"], processReport: null });
      }
      if (request.method() === "POST" && url.pathname === `${endpoint}/participant/suggestion`) {
        expect(request.postDataJSON()).toEqual({ artifactVersionId: "report" });
        requests++;
        return json({ artifactVersionId: "report", score: 86, coverage: "full", rationale: "引用了真实测量数据。", evidence: [{ location: "正文", quote: "真实测量数据" }] });
      }
      if (request.method() === "POST" && url.pathname === endpoint) {
        expect(request.postDataJSON()).toEqual({ participationId: "participant", artifactVersionId: "report", version: 1, score: 79, processScore: 0, comment: "" });
        grade = { ...grade, score: 79, processScore: 0, artifactVersionId: "report", version: 2, updatedAt: new Date().toISOString() };
        return json({ grade });
      }
      errors.push(`${request.method()} ${url.pathname}`);
      return route.fulfill({ status: 418, body: "Unconfigured fixture route" });
    });

    await page.goto(`/teacher/classrooms/${instanceId}/grading?participationId=participant`);
    await expect(page.getByText("报告中的真实测量数据", { exact: true })).toBeVisible();
    await expect(page.getByText(/当前为新提交/)).toBeVisible();
    await expect(page.getByText("提交了观察报告和两次实验记录。")).toBeVisible();
    const version = page.getByLabel("提交版本");
    await version.selectOption("code");
    await expect(page.getByText("print(42)", { exact: true })).toBeVisible();
    await version.selectOption("pdf");
    const canvas = page.locator('canvas[aria-label="PDF 第 1 页"]');
    await expect(canvas).toBeVisible({ timeout: 15000 });
    await expect.poll(() => canvas.evaluate((sheet: HTMLCanvasElement) => {
      const pixels = sheet.getContext("2d")?.getImageData(0, 0, sheet.width, sheet.height).data;
      if (!pixels) return false;
      for (let i = 0; i < pixels.length; i += 16) if (pixels[i + 3] > 0 && pixels[i] < 128) return true;
      return false;
    })).toBe(true);
    await version.selectOption("docx");
    await expect(page.getByText("Word 原件中的实验结论", { exact: true })).toBeVisible({ timeout: 15000 });
    await version.selectOption("report");
    await page.getByLabel("项目成果评分").fill("79");
    await page.getByLabel("过程性评分（选填）").fill("0");
    expect(requests).toBe(0);
    await page.getByRole("button", { name: "获取建议" }).click();
    await expect(page.getByText("建议 86 分")).toBeVisible();
    await expect(page.getByLabel("项目成果评分")).toHaveValue("79");
    await page.getByRole("button", { name: "更新并发布评分" }).click();
    await expect(page.getByRole("status").filter({ hasText: "评分已发布" })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("项目成果评分")).toHaveValue("79");
    await expect(page.getByLabel("过程性评分（选填）")).toHaveValue("0");
    await page.getByLabel("选择学生").selectOption("absent");
    await expect(page.getByText("该学生尚未正式提交作品。")).toBeVisible();
    await expect(page.getByRole("button", { name: /发布评分/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(requests).toBe(1);
    expect(errors).toEqual([]);
  });
}
