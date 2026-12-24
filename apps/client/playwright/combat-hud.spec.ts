import { expect, test } from "@playwright/test";
import { advanceRuntime, buildRuntimeUrl, gotoAgentRuntime, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

test("kill feed shows only names and distinct kill symbols while the total tracks wave scoring", async ({ page }, testInfo) => {
  const icons: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/assets/ui/buffs/")) icons.push(request.url());
  });
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human", agentName: "FeedTest", extraSearchParams: { debug: 1, god: 1 },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "combat-hud" });
  await advanceRuntime(page, 6000);
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "speed_boost" });
    for (let i = 1; i <= 11; i++) {
      window.__debug_emit_combat_feedback!({ enemyName: "Bot" + i, isHeadshot: i === 11, didKill: true });
    }
  });
  await advanceRuntime(page, 350);
  const feed = page.getByRole("log", { name: "Kill feed" });
  await expect(feed.locator(".hud-elimination")).toHaveText(["Bot11", "Bot10", "Bot9", "Bot8"]);
  await expect(feed.locator(".hud-elimination").first()).toHaveAttribute("aria-label", "Headshot, Bot11");
  await expect(page.getByTestId("score")).toHaveText("64");
  const masks = await feed.locator(".hud-elimination").evaluateAll(rows =>
    rows.map(row => getComputedStyle(row, "::before").maskImage));
  expect(masks).not.toContain("none");
  expect(masks[0]).not.toEqual(masks[1]);
  await expect(page.locator(".hud-buff-captions")).toHaveText(/Speed\s+\d+s/);
  expect(icons).toEqual([]);
  const banner = page.locator(".hud-headshot");
  await expect(banner).toHaveCSS("opacity", "1");
  const bounds = (await banner.boundingBox())!;
  const clock = (await page.locator(".hud-timer").boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(clock.y + clock.height);
  expect(bounds.y + bounds.height).toBeLessThan(page.viewportSize()!.height / 3);
  await advanceRuntime(page, 3200);
  await expect(feed.locator(".hud-elimination")).toHaveCount(0);
  await expect(banner).toHaveCSS("opacity", "0");
});

test("only reloading shows a progress bar and the ammo numbers stay in place", async ({ page }, testInfo) => {
  await gotoAgentRuntime(page, {
    baseUrl: testInfo.project.use.baseURL as string, agentName: "ReloadHud",
  });
  const track = page.locator(".hud-ammo .hud-track");
  const ammo = page.locator(".hud-ammo .hud-readout");
  await expect(page.locator(".hud-health .hud-track")).toHaveCount(0);
  await expect(track).toBeHidden();
  await page.evaluate(() => window.agent_apply_action!({ fire: true }));
  await advanceRuntime(page, 150);
  await expect(track).toBeHidden();
  const restingY = (await ammo.boundingBox())!.y;
  await page.evaluate(() => window.agent_apply_action!({ reload: true }));
  await advanceRuntime(page, 350);
  await expect(track).toBeVisible();
  expect((await ammo.boundingBox())!.y).toBeCloseTo(restingY);
  const fill = await track.locator("div").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  expect(fill).toBeGreaterThan(0);
  expect(fill).toBeLessThan(1);
  await advanceRuntime(page, 3500);
  await expect(track).toBeHidden();
  expect((await ammo.boundingBox())!.y).toBeCloseTo(restingY);
});
