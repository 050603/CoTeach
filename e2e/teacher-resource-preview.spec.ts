import { expect, test } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "../src/lib/auth/deployment";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

test("teacher previews a local PDF, returns to the draft and reopens the saved resource without recording progress", async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  if (!baseURL || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
    throw new Error("Resource fixtures require a local server");
  }
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
    ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
    : process.env.JWT_SECRET || readFileSync("deploy/secrets/jwt_secret.txt", "utf8").trim();
  const user = { role: "teacher", sv: 1, id: "resource-preview-fixture", username: "fixture", displayName: "资料验收教师" };
  const token = await new SignJWT(user).setProtectedHeader({ alg: "HS256" }).setSubject(user.id)
    .setIssuer("openpbl").setAudience(authTokenAudience()).setExpirationTime("10m").sign(new TextEncoder().encode(secret));
  const secure = isSecureCookieDeployment();
  await page.context().addCookies([{ name: authCookieName("teacher"), value: token, httpOnly: true, secure,
    url: secure ? new URL(baseURL).origin.replace(/^http:/, "https:") : baseURL }]);

  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Observation guide");
  pdf.addPage().drawText("Record the time and location");
  const buffer = Buffer.from(await pdf.save());
  const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const url = "/api/uploads/" + id;
  const fileName = "野外观察手册.pdf";
  const chapter = { id: "fieldwork", title: "校园生态调查", isOpen: true, activities: [] as unknown[] };
  const offering = { id: "resource-preview", name: "科学探究", status: "open", chapters: [chapter] };
  const endpoint = "/api/platform/offerings/" + offering.id;
  const writes: string[] = [];
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET") {
      if (path === "/api/auth/me") return route.fulfill({ json: { user } });
      if (path === workspaceReminderFixture.path) return route.fulfill({ json: workspaceReminderFixture.empty });
      if (path === endpoint) return route.fulfill({ json: { offering } });
      if (path === url) return route.fulfill({ contentType: "application/pdf", body: buffer });
    } else {
      writes.push(path);
      if (path === "/api/uploads") return route.fulfill({ json: { id, url, fileName, size: "1 KB" } });
      if (path === endpoint + "/chapters/fieldwork/activities") {
        const activity = { ...request.postDataJSON(), id: "guide", isOpen: false };
        chapter.activities.push(activity);
        return route.fulfill({ json: { activity } });
      }
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/teacher/classes/" + offering.id);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("添加资料").click();
  await expect(button("添加到章节")).toBeInViewport({ ratio: 1 });
  await page.getByLabel("上传 PDF 文档").setInputFiles({ name: fileName, mimeType: "application/pdf", buffer });
  await page.getByLabel(/阅读说明/).fill("读第二页");
  await button("预览").click();
  const preview = page.getByRole("dialog", { name: "野外观察手册" });
  const canvas = preview.locator('canvas[aria-label="PDF 第 1 页"]');
  await expect(canvas).toBeVisible({ timeout: 15000 });
  await preview.getByRole("button", { name: "关闭" }).click();
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue("野外观察手册");
  await expect(page.getByLabel(/阅读说明/)).toHaveValue("读第二页");
  expect(writes).toEqual([]);
  await button("添加到章节").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("打开“野外观察手册”：预览资料").click();
  await expect(canvas).toBeVisible();
  await expect(preview.getByRole("link", { name: "下载文件" })).toHaveAttribute("href", url + "?download=1");
  await expect(preview.getByText("读第二页")).toHaveCount(1);
  await button("编辑资料").click();
  await expect(page.getByRole("dialog", { name: "编辑资料" })).toContainText(fileName);
  expect(writes).toEqual(["/api/uploads", endpoint + "/chapters/fieldwork/activities"]);
});
