import { expect, test } from "@playwright/test";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`homepage film loads on demand and plays at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const mediaRequests: string[] = [];
    page.on("request", request => {
      if (request.url().endsWith("/media/coteach/overview-v7.2.mp4")) mediaRequests.push(request.url());
    });
    await page.goto("/");
    const section = page.getByRole("region", { name: "从一个想法，到一堂好课", exact: true });
    const video = section.locator("video");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
    expect(mediaRequests).toEqual([]);

    await expect(page.getByRole("link", { name: "观看短片", exact: true })).toHaveCount(0);
    expect(await page.locator("main:visible > section").evaluateAll(sections => sections[1]?.id)).toBe("product-film");
    await expect(section).not.toContainText("2 分 15 秒");
    const explore = page.getByRole("link", { name: "探索共同教学的可能", exact: true });
    await expect(explore).toHaveAttribute("href", "#product-film");
    const hero = await page.locator("main:visible > section").first().boundingBox();
    const cue = await explore.boundingBox();
    const learning = await page.locator("main:visible > section").first().getByRole("link", { name: "开始学习", exact: true }).boundingBox();
    expect(hero!.y + hero!.height - cue!.y - cue!.height).toBeGreaterThanOrEqual(8);
    expect(hero!.y + hero!.height - cue!.y - cue!.height).toBeLessThanOrEqual(32);
    expect(cue!.y - learning!.y - learning!.height).toBeGreaterThanOrEqual(20);
    expect(await explore.locator("svg").evaluate(element => element.getAnimations().length)).toBe(0);
    await explore.click();
    await expect(page).toHaveURL(/#product-film$/);
    await expect(page.getByRole("heading", { name: "从一个想法，到一堂好课", exact: true })).toBeInViewport();
    expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
    expect(mediaRequests).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const bounds = await video.boundingBox();
    expect(bounds!.width / bounds!.height).toBeCloseTo(16 / 9, 1);
    await section.screenshot({ path: test.info().outputPath("film-poster.png") });

    const play = page.getByRole("button", { name: "播放 CoTeach 介绍短片", exact: true });
    await play.focus();
    await play.press("Enter");
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 15000 }).toBeGreaterThan(.1);
    await expect(play).toHaveCount(0);
    await expect(video).toBeFocused();
    const media = await video.evaluate((element: HTMLVideoElement) => ({
      duration: element.duration, width: element.videoWidth, controls: element.controls, error: element.error?.code,
    }));
    expect(media.duration).toBeGreaterThanOrEqual(179);
    expect(media.duration).toBeLessThan(180);
    expect(media.width).toBe(1920);
    expect(media.controls).toBe(true);
    expect(media.error).toBeUndefined();
    expect(mediaRequests.length).toBeGreaterThan(0);

    await video.evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 25; });
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
    expect(await video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(25, 0);
  });
}

test("homepage film keeps a direct link available when media loading fails", async ({ page }) => {
  await page.route("**/media/coteach/overview-v7.2.mp4", route => route.abort());
  await page.goto("/#product-film");
  await page.getByRole("button", { name: "播放 CoTeach 介绍短片", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("视频暂时无法播放");
  await expect(page.getByRole("link", { name: "打开视频文件", exact: true })).toHaveAttribute("href", "/media/coteach/overview-v7.2.mp4");
});

for (const viewport of [{ width: 1920, height: 1080 }, { width: 390, height: 844 }]) {
  test(`homepage keeps the film below the first screen and reveals it on scroll at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    const section = page.getByRole("region", { name: "从一个想法，到一堂好课", exact: true });
    const reveal = section.locator("[data-reveal]");
    await expect(reveal).toHaveAttribute("data-reveal", "waiting");
    await expect(reveal).toHaveCSS("opacity", "0");
    expect((await section.boundingBox())!.y).toBeGreaterThanOrEqual(viewport.height - 1);
    const explore = page.getByRole("link", { name: "探索共同教学的可能", exact: true });
    await expect(explore).toBeInViewport();
    await expect.poll(() => explore.locator("svg").evaluate(element => element.getAnimations().some(animation =>
      animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity,
    ))).toBe(true);
    await page.screenshot({ path: test.info().outputPath("first-screen.png") });
    await page.mouse.wheel(0, Math.round(viewport.height * .85));
    await expect(reveal).toHaveAttribute("data-reveal", "visible");
    await expect(reveal).toHaveCSS("opacity", "1");
  });
}
