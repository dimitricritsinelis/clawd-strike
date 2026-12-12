import { expect, test } from "@playwright/test";

test("wide touch name entry dismisses the keyboard and can retry a failed launch", async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    viewport: { width: 932, height: 430 },
    screen: { width: 932, height: 430 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // Fail once before mounting and once after the renderer and HUD exist.
  const map = "**/maps/bazaar-map/map_spec.json";
  const props = "**/bazaar/props/models.json";
  await page.route(map, route => route.fulfill({ status: 503 }), { times: 1 });
  await page.route(props, route => route.fulfill({ status: 503 }), { times: 1 });

  try {
    await page.goto(new URL("/?qa=1&qaAssetTimeoutMs=60000", testInfo.project.use.baseURL).href, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('#start[data-assets-ready="true"]');
    await expect(page.locator(".orientation-overlay")).toHaveCount(0);
    await page.locator("#single-player-btn").tap();
    const input = page.locator("#player-name-input");
    await input.fill("iPhonePilot");
    await input.focus();
    const enter = page.locator("#enter-game-btn");
    await expect(enter).toBeVisible();
    for (const failingRequest of [map, props]) {
      const response = page.waitForResponse(failingRequest);
      await enter.tap();
      await expect(input).not.toBeFocused();
      expect((await response).status()).toBe(503);
      await expect(page.locator("#start")).toHaveAttribute("data-transitioning", "false");
      await expect(page.getByText("Could not start game. Submit your name to retry.")).toBeVisible();
      await expect(page.locator("#runtime-root")).toHaveCount(0);
      expect(await page.evaluate(() => JSON.parse(window.agent_observe!()).mode)).toBe("loading-screen");
    }

    await enter.tap();
    await expect(page.locator("#overlay")).toBeHidden({ timeout: 90_000 });
    await expect(page.locator("#runtime-root")).toHaveCount(1);
    await expect(page.getByTestId("game-canvas")).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(window.agent_observe!()).runtimeReady)).toBe(true);
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
