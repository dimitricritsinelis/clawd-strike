import { expect, test, type Page } from "@playwright/test";
import { buildRuntimeUrl, readRuntimeState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

test.skip(process.env.PW_POINTER_LOCK !== "1", "Manual headed smoke only.");

async function useHumanInput(page: Page): Promise<void> {
  // Exercise real tab switches and native pointer lock. Playwright otherwise
  // keeps the document focused even when another tab is in front.
  await page.bringToFront();
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await page.addInitScript(() => Object.defineProperty(navigator, "webdriver", { value: false }));
}

test("locks pointer and moves in human mode when explicitly requested", async ({ page }, testInfo) => {
  await useHumanInput(page);
  const url = buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human",
    mapId: "bazaar-map",
  });

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page);

  const canvas = page.getByTestId("game-canvas");
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  await canvas.click();
  await expect.poll(() => page.evaluate(() => document.pointerLockElement !== null)).toBe(true);
  await expect(page.locator(".countdown-num")).toBeHidden();

  const initial = await readRuntimeState(page);
  expect(initial.gameplay?.pointerLocked).toBe(true);

  await page.keyboard.down("w");
  await page.waitForTimeout(500);
  await page.keyboard.up("w");

  const final = await readRuntimeState(page);
  expect(final.gameplay?.pointerLocked).toBe(true);
  expect(final.player?.pos?.z).not.toBe(initial.player?.pos?.z);
});

test("the prepared lobby hands off mouse and keys without a canvas click or a stray shot", async ({ page }) => {
  await useHumanInput(page);
  const prepared = page.waitForEvent("console", {
    predicate: line => line.text().includes("runtime marked ready"),
    timeout: 90_000,
  });
  await page.goto("/?audio=0", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Human", exact: true }).click();
  const name = page.locator("#player-name-input");
  await name.fill("DirectControl");
  await prepared;
  // Preparation can outlast a change of foreground window on the host.
  // Start the gesture in a genuinely focused tab, with no emulated focus.
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  expect(await page.evaluate(() => document.pointerLockElement === null)).toBe(true);
  await name.press("Enter");
  await waitForRuntimeReady(page);
  await expect.poll(() => page.evaluate(() => document.pointerLockElement instanceof HTMLCanvasElement)).toBe(true);
  await expect(page.locator(".countdown-num")).toBeHidden();
  const initial = await readRuntimeState(page);
  expect(initial.gameplay.pointerLocked).toBe(true);
  expect(initial.gameplay.speedMps).toBe(0);
  expect(await page.evaluate(() => JSON.parse(window.agent_observe!()).ammo.mag)).toBe(30);
  await page.keyboard.down("w");
  await expect.poll(async () => (await readRuntimeState(page)).gameplay.speedMps).toBeGreaterThan(0);
  await page.keyboard.up("w");
  await page.mouse.move(10, 10);
  await page.mouse.move(90, 40);
  await expect.poll(async () => (await readRuntimeState(page)).view.camera.yawDeg).not.toBe(initial.view.camera.yawDeg);

  await page.evaluate(() => document.exitPointerLock());
  await expect(page.getByRole("dialog", { name: "Paused" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => document.pointerLockElement instanceof HTMLCanvasElement)).toBe(true);
  await expect(page.getByRole("dialog", { name: "Paused" })).toBeHidden();
});

test("movement takes control on direct starts and denied capture can be retried", async ({ page }) => {
  await useHumanInput(page);
  await page.addInitScript(() => {
    const native = HTMLCanvasElement.prototype.requestPointerLock;
    HTMLCanvasElement.prototype.requestPointerLock = function () {
      HTMLCanvasElement.prototype.requestPointerLock = native;
      return Promise.reject(new DOMException("Denied", "NotAllowedError"));
    };
  });
  await page.goto("/?autostart=human&name=Keys&audio=0", { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page);
  await expect(page.locator(".countdown-num")).toBeHidden();
  await page.keyboard.press("Shift+w");
  expect((await readRuntimeState(page)).gameplay.pointerLocked).toBe(false);
  await page.keyboard.down("w");
  await expect.poll(async () => (await readRuntimeState(page)).gameplay.speedMps).toBeGreaterThan(0);
  await page.keyboard.up("w");
  expect(await page.evaluate(() => document.pointerLockElement === null)).toBe(true);
  await page.getByTestId("game-canvas").click({ delay: 120 });
  await expect.poll(() => page.evaluate(() => document.pointerLockElement instanceof HTMLCanvasElement)).toBe(true);
  await expect.poll(() => page.evaluate(() => JSON.parse(window.agent_observe!()).ammo.mag)).toBeLessThan(30);
});

test.describe("touch recovery", () => {
  test.use({ hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (iPhone) Mobile/15E148" });

  test("switching tabs pauses touch play during the countdown until the player resumes", async ({ page, context }) => {
    await useHumanInput(page);
    await page.goto("/?autostart=human&name=Touch&audio=0", { waitUntil: "domcontentloaded" });
    await waitForRuntimeReady(page);
    const countdown = page.locator(".countdown-num");
    await expect(countdown).toBeVisible();
    const other = await context.newPage();
    await other.bringToFront();
    await expect(page.getByRole("dialog", { name: "Paused" })).toBeVisible();
    await page.bringToFront();
    await other.close();
    const paused = (await countdown.textContent()) ?? "";
    expect(paused).toMatch(/^[1-5]$/);
    await page.evaluate(() => window.advanceTime!(6000));
    await expect(countdown).toHaveText(paused);
    await page.getByRole("button", { name: "Resume" }).tap();
    await expect(countdown).toBeHidden();
    await expect(page.getByText("FIRE", { exact: true })).toBeVisible();
  });
});
