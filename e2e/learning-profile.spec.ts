import { expect, test } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";
import { learningProfileFixture, learningTimelineFixture } from "./fixtures/learning-profile";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://localhost:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) throw new Error("Learning profile fixtures require a local service");
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 560 }, { width: 820, height: 1180 }, { width: 390, height: 844 }, { width: 360, height: 800 }]) {
  test(`student learning evidence and frozen feedback ${viewport.width}x${viewport.height}`, async ({ context, page }, info) => {
    test.setTimeout(60_000);
    info.annotations.push({ type: "data-source", description: "Explicit browser fixtures; no real classroom records or business writes" });
    const unexpected: string[] = [], errors: string[] = [];
    const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim() : process.env.JWT_SECRET || readFileSync("deploy/secrets/jwt_secret.txt", "utf8").trim();
    const token = await new SignJWT({ role: "student", sv: 1, userId: "profile-student", studentName: "模拟学生", username: "profile-student", displayName: "模拟学生" }).setProtectedHeader({ alg: "HS256" }).setSubject("profile-student").setIssuer("openpbl").setAudience("openpbl-app").setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
    await context.addCookies([{ name: "openpbl_student", value: token, url: baseURL }]);
    page.on("pageerror", error => errors.push(error.message));
    await context.route("**/api/**", async route => {
      const request = route.request(), url = new URL(request.url());
      const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (request.method() === "GET") {
        if (url.pathname === "/api/platform/auth/student-profile") return json({ user: { id: "profile-student", role: "student", displayName: "模拟学生", username: "profile-student" } });
        if (url.pathname === "/api/platform/courses" && url.searchParams.get("view") === "cards") return json({ courses: [{
          id: "profile-offering", name: "模拟探究教学班", description: "仅供浏览器回归", term: "2026 秋季", status: "open", teacher: { displayName: "模拟教师" }, startsAt: null,
          chapterCount: 1, activityCount: 1, completedCount: 1, classroomStatus: "待安排课堂",
        }] });
        if (url.pathname === "/api/platform/courses" && url.searchParams.get("offeringId") === "profile-offering") return json({ viewer: { id: "profile-student", displayName: "模拟学生" }, courses: [{ id: "profile-offering", name: "模拟探究教学班", description: "仅供浏览器回归", term: "2026 秋季", status: "open", teacher: { displayName: "模拟教师" }, startsAt: null, endsAt: null, chapters: [{ id: "chapter", title: "观察与探究", description: null, isOpen: true, opensAt: null, activities: [{ id: "classroom-activity", title: "模拟探究课堂", description: null, type: "Classroom", isOpen: true, progress: { status: "completed" } }] }] }] });
        if (url.pathname === "/api/platform/offerings/profile-offering/me/learning-profile") return json(url.searchParams.get("view") === "timeline" ? learningTimelineFixture(url.searchParams.get("cursor")) : learningProfileFixture("student"));
      }
      unexpected.push(`${request.method()} ${url.pathname}`);
      return route.fulfill({ status: 503, body: "Unexpected request in isolated learning profile fixture" });
    });
    await page.setViewportSize(viewport);
    await page.goto("/student?all=1");
    const search = page.getByRole("textbox", { name: "搜索课程" });
    await search.fill("探究");
    await expect(search.locator("..")).not.toHaveCSS("box-shadow", "none");
    await expect(search).toHaveCSS("box-shadow", "none");
    await page.goto("/student/courses/profile-offering");
    for (const entry of [page.getByRole("button", { name: "课程学习", exact: true }), page.locator(".pbl-student-chapter-heading")]) {
      await entry.hover();
      await expect(entry).toHaveCSS("box-shadow", "none");
      await entry.focus();
      await expect(entry).toHaveCSS("box-shadow", "none");
    }
    await page.getByRole("button", { name: "学习档案", exact: true }).click();
    await expect(page.getByRole("region", { name: "课堂阶段矩阵" })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".recharts-surface")).toHaveCount(1);
    await expect(page.getByRole("list", { name: "知识点已核验得分率", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (viewport.width < 768) {
      await expect(page.locator(".pbl-student-course-cover")).toBeHidden();
      const metrics = await page.getByRole("definition").first().boundingBox();
      expect(metrics).not.toBeNull();
      expect(metrics!.y + metrics!.height).toBeLessThan(viewport.height);
    }
    const processPanel = page.getByRole("region", { name: "四维过程评价" });
    await expect(processPanel.getByRole("button", { name: /问题分析与求证.*无法判断/ })).toBeVisible();
    await expect(processPanel.getByRole("button", { name: /迭代与改进.*0 分/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "同场匿名班级分布" })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("student-growth.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("region", { name: "知识点表现", exact: true }).getByRole("button", { name: /控制变量与证据求证/ }).click();
    await page.getByText("第 1 题 · 实验方法", { exact: false }).click();
    await expect(page.getByText("保存的模拟答案", { exact: true })).toBeVisible();
    const answers = page.getByRole("link", { name: "打开完整课堂作答" });
    await expect(answers).toHaveAttribute("href", /tab=answers.*returnTo=/);
    await processPanel.getByRole("button", { name: /知识理解与应用/ }).click();
    await expect(page.getByText("依据已保存的学生表现。", { exact: true })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "学习档案导航" });
    await nav.getByRole("button", { name: "评价反馈", exact: true }).click();
    await expect(page.getByText("模拟已发布的个人反馈", { exact: true })).toBeVisible();
    await expect(page.getByText("模拟教师当前参考判断", { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("模拟已发布的个人反馈", { exact: true })).toBeVisible();
    await nav.getByRole("button", { name: "学习历程", exact: true }).click();
    const timeline = page.getByRole("region", { name: "学习历程记录" });
    await expect(timeline.getByRole("heading", { name: /^模拟作品版本 / })).toHaveCount(50);
    await timeline.getByRole("button", { name: "加载更多记录" }).click();
    await expect(timeline.getByRole("heading", { name: /^模拟作品版本 / })).toHaveCount(51);
    await expect(page.getByText("已显示当前范围的全部记录", { exact: true })).toBeVisible();
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
}
