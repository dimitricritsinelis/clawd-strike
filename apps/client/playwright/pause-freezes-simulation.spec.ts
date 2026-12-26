import { expect, test, type Page } from "@playwright/test";
import {
  advanceRuntime,
  attachConsoleRecorder,
  buildRuntimeUrl,
  readRuntimeState,
  waitForRuntimeReady,
} from "../scripts/lib/runtimePlaywright.mjs";

async function readWaveClock(page: Page): Promise<number> {
  const state = await readRuntimeState(page);
  const elapsed = state.bots?.waveElapsedS;
  expect(typeof elapsed).toBe("number");
  return elapsed as number;
}

/**
 * Regression: the pause menu called game.setFreezeInput(true) and then ran
 * game.update(dt) unconditionally on the very next line. That froze the
 * player's own input but left enemies, weapon timers and buff durations running
 * on the simulation clock, so a player could be shot dead while staring at the
 * pause screen.
 *
 * The wave clock (EnemyManager.waveElapsedS) only advances from the simulation
 * delta, so it is a direct probe of whether the simulation is running. The only
 * thing that changes between the two measurements below is the Escape press.
 */
test("opening the pause menu freezes the simulation clock", async ({ page }, testInfo) => {
  attachConsoleRecorder(page);
  const icons = new Set<string>();
  page.on("request", request => {
    if (request.url().includes("/assets/ui/buffs/")) icons.add(request.url());
  });

  await page.goto(
    buildRuntimeUrl(testInfo.project.use.baseURL as string, {
      autostart: "human",
      agentName: "PauseProbe",
      extraSearchParams: { floors: "blockout", walls: "blockout", ao: 0 },
    }),
    { waitUntil: "domcontentloaded" },
  );
  await waitForRuntimeReady(page, { routeId: "PauseProbe" });
  expect(icons.size).toBe(0);

  // Human startup has a five-second countdown before its simulation clock runs.
  await advanceRuntime(page, 6000);
  await expect(page.locator(".countdown-num")).toBeHidden();

  // Baseline: with the game running, the wave clock tracks simulated time.
  const runningBefore = await readWaveClock(page);
  await advanceRuntime(page, 2000);
  const runningAdvance = (await readWaveClock(page)) - runningBefore;
  expect(runningAdvance).toBeGreaterThan(1.5);

  // Confirm Escape opened the overlay before measuring the paused clock.
  await page.keyboard.press("Escape");
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();

  // Paused: the simulation clock must not move at all.
  const pausedBefore = await readWaveClock(page);
  await advanceRuntime(page, 2000);
  const pausedAdvance = (await readWaveClock(page)) - pausedBefore;
  expect(pausedAdvance).toBe(0);

  // Resizing clears the canvas. Require a fresh paused frame, then keep
  // updating the menu for several turns without submitting the scene again.
  const heartbeat = () => page.evaluate(() => window.__qa_heartbeat!());
  const beforeResize = await heartbeat();
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: viewport.width - 8, height: viewport.height });
  await expect.poll(async () => (await heartbeat()).renderedFrameCounter)
    .toBeGreaterThan(beforeResize.renderedFrameCounter);
  const resized = await heartbeat();
  await expect.poll(async () => (await heartbeat()).frameCounter)
    .toBeGreaterThan(resized.frameCounter + 5);
  expect((await heartbeat()).renderedFrameCounter).toBe(resized.renderedFrameCounter);

  const guide = page.getByRole("button", { name: "How to play" });
  await guide.click();
  const dialog = page.getByRole("dialog", { name: "How to play" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("img")).toHaveCount(0);
  expect(icons.size).toBe(0);
  await expect(dialog.locator("tbody th")).toHaveText([
    "Adrenaline Rush", "Bloodlust", "Bottomless Mag", "Iron Skin", "Vampire", "One Tap", "God Mode",
    "Chain Lightning", "Explosive Rounds", "Bullet Time", "Aimbot", "Berserker",
  ]);
  await expect(dialog.locator("thead th")).toHaveText(["Buff", "Effect", "Duration"]);
  await expect(dialog.locator("tbody td:last-child")).toHaveText([
    "10s", "10s", "10s", "Until depleted", "10s", "10s", "10s", "10s", "10s", "10s", "10s", "10s",
  ]);
  const lastBuff = dialog.getByRole("rowheader", { name: "Berserker" });
  await lastBuff.scrollIntoViewIfNeeded();
  await expect(lastBuff).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByText(/Rallying Cry/i)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(guide).toBeFocused();
  await page.getByRole("button", { name: "Controls" }).click();
  await expect(page.getByText("Left click", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Records" }).click();
  await expect(page.getByText("Session best", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Records" })).toBeFocused();
  await page.getByRole("button", { name: "Return to lobby" }).click();
  await page.getByRole("button", { name: "Stay in game" }).click();
  expect(await readWaveClock(page)).toBe(pausedBefore);
  await page.keyboard.press("Escape");
  await expect(page.getByText("Paused", { exact: true })).toBeHidden();
  await expect.poll(async () => (await heartbeat()).renderedFrameCounter)
    .toBeGreaterThan(resized.renderedFrameCounter);
});
