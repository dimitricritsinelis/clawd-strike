import { expect, test, type Page } from "@playwright/test";
import { BUFF_DEFINITIONS, BUFF_TYPES } from "../src/runtime/buffs/BuffTypes";
import { DESKTOP_HUMAN_GAMEPLAY_TUNING } from "../src/runtime/tuning/gameplayTuning";
import { createBuffDisplayCopy } from "../src/runtime/ui/BuffDisplayCopy";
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
  await expect(dialog.getByText(/offensive orb/)).toBeVisible();
  await expect(dialog).toContainText("14 in waves 5 to 7 and 16 from wave 8");
  await expect(dialog).toContainText("at least 10 seconds");
  await expect(dialog).toContainText("Berserker drops more often from wave 5");
  await expect(dialog).toContainText("Each kill restores up to 8 HP and adds up to 6 reserve rounds (150 max).");
  await expect(dialog).toContainText("Vampire restores 30 HP per kill instead, up to 150 HP total.");
  await expect(dialog).toContainText("Each wave starts with at least 100 HP, 30 rounds loaded and 120 in reserve.");
  await page.keyboard.press("Escape");
  await expect(guide).toBeFocused();

  const buffs = page.getByRole("button", { name: "Buffs", exact: true });
  await buffs.click();
  const catalog = page.getByRole("dialog", { name: "Buffs", exact: true });
  const cards = catalog.getByRole("listitem");
  const copy = createBuffDisplayCopy(DESKTOP_HUMAN_GAMEPLAY_TUNING);
  await expect(catalog.getByRole("button")).toHaveText(["Back"]);
  await expect(catalog.getByRole("checkbox")).toHaveCount(0);
  await expect(cards).toHaveCount(BUFF_TYPES.length);
  await expect(cards.getByRole("heading")).toHaveText(BUFF_TYPES.map(type => BUFF_DEFINITIONS[type].name));
  await expect(cards.locator("small")).toHaveText(BUFF_TYPES.map(type => copy.compactEffects[type]));
  expect(await cards.evaluateAll(items => items.map(item => item.getAttribute("title")))).toEqual(
    BUFF_TYPES.map(type => copy.detailedEffects[type]),
  );
  await expect(cards.locator("span")).toHaveText(BUFF_TYPES.map(type => copy.durationLabels[type]));
  await expect(catalog.getByText(/Rallying Cry/i)).toHaveCount(0);
  await expect(catalog.locator("img")).toHaveCount(0);
  expect(icons.size).toBe(0);
  await cards.last().scrollIntoViewIfNeeded();
  await expect(cards.last()).toBeInViewport({ ratio: 1 });
  await advanceRuntime(page, 2000);
  expect(await readWaveClock(page)).toBe(pausedBefore);
  await page.keyboard.press("Escape");
  await expect(buffs).toBeFocused();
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
