import { expect, test, type Page } from "@playwright/test";
import { PUBLIC_AGENT_STABLE_SELECTORS } from "../../shared/publicAgentContract";

async function observe(page: Page) {
  return page.evaluate(() => {
    const state = JSON.parse(window.agent_observe!());
    return {
      time: performance.now(), remaining: state.assault.remainingS, alive: state.gameplay.alive,
      ready: state.runtimeReady, episode: state.feedback.episodeId, mag: state.ammo.mag,
      targets: state.perception.visibleTargets.length, rendered: window.__qa_heartbeat!().renderedFrameCounter,
    };
  });
}

async function minimize(page: Page, value: boolean) {
  await page.evaluate(minimized => {
    window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail: minimized }));
  }, value);
}

test("active buff captions stay current while Agent rendering is minimized", async ({ page }) => {
  await page.goto("/?autostart=agent&name=BuffTest&god=1&floors=blockout&walls=blockout&ao=0", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => JSON.parse(window.agent_observe?.() ?? "null")?.runtimeReady, undefined,
    { polling: 100, timeout: 90_000 });
  // Local QA arranges the pickups. Only the ordinary player captions expose their values.
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "health_boost" });
    window.__debug_set_buff_vignette!({ type: "berserker", exclusive: false });
  });
  const buffs = page.locator(PUBLIC_AGENT_STABLE_SELECTORS.activeBuff);
  const captions = () => page.evaluate(() => JSON.parse(window.agent_observe!()).activeBuffs);
  const iron = buffs.filter({ hasText: "Iron Skin" });
  const berserker = buffs.filter({ hasText: "Berserker" });
  await expect(iron).toBeVisible();
  await expect(iron).toHaveAttribute("data-buff-name", "Iron Skin");
  await expect(iron).toHaveAttribute("data-shield", "30");
  await expect(iron).toHaveAttribute("data-shield-capacity", "30");
  expect(await iron.getAttribute("data-seconds")).toBeNull();
  await expect(berserker).toHaveAttribute("data-orb-progress", "0");
  await expect(berserker).toHaveAttribute("data-orb-goal", "3");
  await expect(berserker).toHaveAttribute("data-orb-earned", "false");
  expect(await captions()).toEqual(expect.arrayContaining([
    { name: "Iron Skin", shield: 30, shieldCapacity: 30 },
    { name: "Berserker", seconds: expect.any(Number), orbProgress: 0, orbGoal: 3, orbEarned: false },
  ]));
  await minimize(page, true);
  const start = await observe(page);
  const seconds = Number(await berserker.getAttribute("data-seconds"));
  expect(seconds).toBeGreaterThan(0);
  await expect.poll(async () => {
    await observe(page);
    return Number(await berserker.getAttribute("data-seconds"));
  }).toBeLessThan(seconds);
  await page.evaluate(() => window.__debug_eliminate_all_bots!());
  await expect(berserker).toContainText("Orb earned");
  await expect(berserker).toHaveAttribute("data-orb-earned", "true");
  await expect(berserker).toHaveAttribute("data-orb-progress", "3");
  expect(await captions()).toContainEqual({
    name: "Berserker", seconds: expect.any(Number), orbProgress: 3, orbGoal: 3, orbEarned: true,
  });
  expect((await observe(page)).rendered).toBe(start.rendered);
  await minimize(page, false);
  await page.evaluate(() => window.__debug_set_buff_vignette!({ action: "clear" }));
  await expect(buffs).toHaveCount(0);
  expect(await captions()).toEqual([]);
});

// Chromium can leave a minimized page "visible". Exercise the two independent
// failure modes without faking visibility, focus, time or gameplay state.
async function suspendPaint(page: Page) {
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    let suspended = true;
    // Some browsers pause rAF as soon as the user minimizes during loading.
    window.requestAnimationFrame = callback => {
      if (!suspended) return request(callback);
      window.addEventListener("resume-paint", () => request(callback), { once: true });
      return 0;
    };
    window.addEventListener("resume-paint", () => { suspended = false; }, { once: true });
  });
}

test("live agent starts and fights with no animation frames, suppresses minimized draws and restores", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await suspendPaint(page);
  await page.goto("/?autostart=agent&name=HiddenBoot&god=1&floors=blockout&walls=blockout&ao=0&spawn=B", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => JSON.parse(window.agent_observe?.() ?? "null")?.runtimeReady, undefined,
    { polling: 100, timeout: 90_000 });

  const start = await observe(page);
  expect(start.ready && start.alive).toBe(true);
  const boot = await page.evaluate(() => JSON.parse(window.render_game_to_text!()).boot);
  expect(boot.hiddenWarmupRenderDone).toBe(true);
  await page.evaluate(() => window.agent_apply_action!({ fire: true }));
  // The timer alone should advance simulation between control requests.
  const steps = await page.evaluate(() => window.__qa_heartbeat!().frameCounter);
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => window.__qa_heartbeat!().frameCounter)).toBeGreaterThan(steps + 5);
  const fired = await observe(page);
  expect(fired.mag).toBeLessThan(start.mag);
  await page.evaluate(() => window.agent_apply_action!({ fire: false }));
  const samples = [fired];
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(110);
    samples.push(await observe(page));
  }
  expect(samples.some(sample => sample.targets > 0)).toBe(true);
  expect(samples.at(-1)!.mag).toBeLessThanOrEqual(fired.mag);
  expect(samples.at(-1)!.mag).toBeGreaterThanOrEqual(fired.mag - 2);
  expect(samples.every(sample => sample.rendered === start.rendered)).toBe(true);

  await minimize(page, true);
  await page.evaluate(() => window.dispatchEvent(new Event("resume-paint")));
  await page.waitForTimeout(350);
  const minimized = await observe(page);
  expect(minimized.rendered).toBe(start.rendered);
  expect(Math.abs(start.remaining - minimized.remaining - (minimized.time - start.time) / 1000)).toBeLessThan(.2);
  await minimize(page, false);
  await expect.poll(async () => (await observe(page)).rendered).toBeGreaterThan(start.rendered);
  const restored = await observe(page);
  expect(restored.alive).toBe(true);
  expect(restored.episode).toBe(start.episode);
  expect(Math.abs(start.remaining - restored.remaining - (restored.time - start.time) / 1000)).toBeLessThan(.3);
  expect(errors).toEqual([]);
});

test("SDK wakeups progress a full life and retry when rAF and recurring timers stall", async ({ page }) => {
  await suspendPaint(page);
  await page.addInitScript(() => {
    // Keep the browser's real monotonic clock. No artificial game time.
    const browser: Window = window;
    browser.setInterval = () => 0;
  });
  await page.goto("/?autostart=agent&name=AgentRetry&floors=blockout&walls=blockout&ao=0&spawn=B", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => JSON.parse(window.agent_observe?.() ?? "null")?.runtimeReady, undefined,
    { polling: 100, timeout: 90_000 });
  const start = await observe(page);

  // Holding fire for 350 ms and then releasing must consume ammunition
  // before the next observation even if neither browser callback has fired.
  await page.evaluate(() => window.agent_apply_action!({ fire: true }));
  await page.waitForTimeout(350);
  await page.evaluate(() => window.agent_apply_action!({ fire: false }));
  const released = await observe(page);
  expect(released.mag).toBeLessThan(start.mag);
  expect(Math.abs(start.remaining - released.remaining - (released.time - start.time) / 1000)).toBeLessThan(.15);

  // Advance into the fight and let enemies end the run naturally.
  await page.evaluate(() => window.agent_apply_action!({ moveZ: 1 }));
  await expect.poll(async () => (await observe(page)).alive, { intervals: [125], timeout: 90_000 }).toBe(false);
  const ended = await observe(page);
  expect(ended.episode).toBe(start.episode);
  expect(ended.rendered).toBe(start.rendered);
  expect(ended.remaining).toBeGreaterThan(0);
  await page.waitForTimeout(750);
  await observe(page);
  await page.evaluate(() => window.dispatchEvent(new Event("resume-paint")));
  await expect.poll(async () => (await observe(page)).rendered).toBeGreaterThan(start.rendered);
  const resting = await observe(page);
  await page.waitForTimeout(350);
  expect((await observe(page)).rendered).toBe(resting.rendered);
  await page.setViewportSize({ width: 800, height: 600 });
  await expect.poll(async () => (await observe(page)).rendered).toBeGreaterThan(resting.rendered);
  await minimize(page, true);
  const resized = await observe(page);
  await minimize(page, false);
  await expect.poll(async () => (await observe(page)).rendered).toBeGreaterThan(resized.rendered);
  await minimize(page, true);
  const beforeRetry = await observe(page);
  await page.getByTestId("play-again").evaluate(button => (button as HTMLButtonElement).click());
  await page.waitForTimeout(350);
  const restarted = await observe(page);
  expect(restarted.alive).toBe(true);
  expect(restarted.episode).not.toBe(start.episode);
  expect(restarted.rendered).toBe(beforeRetry.rendered);
  expect(restarted.remaining).toBeGreaterThan(119);
  expect(restarted.mag).toBe(30);
});
