import { expect, test } from "@playwright/test";
import { advanceRuntime, readRuntimeState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";
import { BUFF_DEFINITIONS, BUFF_TYPES } from "../src/runtime/buffs/BuffTypes";

test("local buff testing starts paused, activates any single buff, stacks on request and clears", async ({ page }) => {
  // Also exercise the manual resume gesture when run with native pointer lock.
  const nativeLock = process.env.PW_POINTER_LOCK === "1";
  if (nativeLock) {
    await page.bringToFront();
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    await page.addInitScript(() => Object.defineProperty(navigator, "webdriver", { value: false }));
  }
  const submissions: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/api/run/")) submissions.push(request.url());
  });
  await page.goto("/?autostart=human&name=BuffTest&buffTest=1&audio=0", { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page);
  const picker = page.getByRole("dialog", { name: "Test buffs" });
  const captions = page.locator(".hud-buff-captions > div");
  const locked = () => page.evaluate(() => document.pointerLockElement instanceof HTMLCanvasElement);
  await expect(picker).toBeVisible();
  await advanceRuntime(page, 1000);
  if (nativeLock) await page.bringToFront();
  expect((await readRuntimeState(page)).bots.waveElapsedS).toBe(0);
  for (const type of BUFF_TYPES) {
    const { name } = BUFF_DEFINITIONS[type];
    await picker.getByRole("button", { name, exact: false }).click();
    await expect(picker).toBeHidden();
    if (nativeLock) await expect.poll(locked).toBe(true);
    await expect(page.locator(".hud-buff-notices")).toHaveText(name + " Activated");
    await expect(captions).toHaveCount(1);
    await expect(captions).toContainText(name);
    await expect(captions.locator("small")).not.toBeEmpty();
    if (type === "health_boost") {
      await expect(captions.locator("small")).toHaveText("30 / 30 shield");
      await expect(captions.locator("span")).toBeEmpty();
    } else {
      await expect(captions.locator("span")).toHaveText(/\d+s/);
    }
    // Wait for the normal pickup message to fade before asking Chrome to
    // release the pointer. Chrome rate-limits rapid consecutive captures.
    if (nativeLock) await expect(page.locator(".hud-buff-notices")).toBeEmpty();
    await page.keyboard.press("b");
    await expect(picker).toBeVisible();
    if (nativeLock) await expect.poll(locked).toBe(false);
  }
  await picker.getByRole("checkbox", { name: "Stack with active buffs" }).check();
  await picker.getByRole("button", { name: /Aimbot/ }).click();
  await expect(captions).toHaveCount(2);
  await expect(captions.filter({ hasText: "Auto headshots" })).toBeVisible();
  await expect(captions.filter({ hasText: "+2s to timers per kill" })).toBeVisible();
  if (nativeLock) await page.evaluate(() => document.exitPointerLock());
  else await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Test buffs" }).click();
  await picker.getByRole("button", { name: "Clear all" }).click();
  await expect(captions).toHaveCount(0);
  await expect(picker).toBeHidden();
  expect((await readRuntimeState(page)).bots.waveElapsedS).toBeGreaterThan(0);
  expect(await page.evaluate(() => JSON.parse(window.agent_observe!()).ammo.mag)).toBe(30);
  expect(submissions).toEqual([]);
});
