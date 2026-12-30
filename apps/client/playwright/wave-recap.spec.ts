import { expect, test } from "@playwright/test";
import { BUFF_DEFINITIONS, BUFF_TYPES } from "../src/runtime/buffs/BuffTypes";
import { GAMEPLAY_TUNINGS } from "../src/runtime/tuning/gameplayTuning";
import { HUD_FONT } from "../src/shared/uiFonts";

test("wave recap fits a full stack and clears stale timers, shield and orb progress", async ({ page }) => {
  await page.route("**/wave-recap", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/wave-recap");
  for (const [width, height] of [[1440, 900], [390, 844], [844, 390], [320, 568], [568, 320]] as const) {
    await page.setViewportSize({ width, height });
    const mobile = width < 1000;
    const tuning = GAMEPLAY_TUNINGS[mobile ? "mobile-human" : "desktop-human"].buffs;
    const recap = await page.evaluateHandle(async ({ types, font, mobile, tuning }) => {
      const url = "/src/runtime/ui/RoundEndScreen.ts";
      const { RoundEndScreen }: typeof import("../src/runtime/ui/RoundEndScreen") = await import(url);
      document.body.style.setProperty("--hud-font", font);
      const screen = new RoundEndScreen(document.body, mobile, tuning);
      const stats = { kills: 16, totalEnemies: 16, score: 525, runTotal: 2560, headshots: 9, shotsFired: 81, shotsHit: 58 };
      const buffs = types.map(type => ({
        type, remainingS: type === "berserker" ? 1.35 : type === "health_boost" ? 0 : 10,
        persistent: type === "health_boost", durationS: type === "health_boost" ? 0 : 15,
      }));
      screen.show(26, 9, stats, buffs, 17, 2);
      screen.update(2, true);
      return { screen, stats, buffs };
    }, { types: BUFF_TYPES, font: HUD_FONT, mobile, tuning });
    const carry = page.locator(".arena-carry");
    await expect(carry.locator("h3")).toHaveText("Buffs for wave 10");
    await expect(carry.locator("span")).toHaveText(BUFF_TYPES.map(type => BUFF_DEFINITIONS[type].name));
    await expect(carry.locator("b")).toHaveText(BUFF_TYPES.map(type =>
      type === "berserker" ? "2s" : type === "health_boost" ? "17 / 30 shield" : "10s"));
    await expect(carry.locator("small")).toHaveText("Orb 2/3");
    await expect(page.getByTestId("continue-next-wave")).toBeInViewport({ ratio: 1 });
    const clipped = await page.locator(".arena-wave, .arena-carry li").evaluateAll(nodes =>
      nodes.filter(node => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight)
        .map(node => node.textContent));
    expect(clipped, `${width}x${height}`).toEqual([]);
    await recap.evaluate(({ screen, stats, buffs }) => screen.show(28, 10, stats, buffs, 7, 4));
    await expect(carry.locator("small")).toHaveText("Orb earned");
    await recap.evaluate(({ screen, stats }) => screen.show(24, 11, stats, [], 0, 0));
    await expect(carry).toBeHidden();
    await expect(carry.locator("li")).toHaveCount(0);
    await recap.evaluate(({ screen }) => screen.dispose());
    await recap.dispose();
  }
});
