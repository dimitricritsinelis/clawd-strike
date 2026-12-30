import { expect, test } from "@playwright/test";
import { getGameplayProfileIdentity } from "../../shared/gameplayProfile";
import {
  advanceRuntime,
  attachConsoleRecorder,
  buildRuntimeUrl,
  readDocumentedAgentState,
  readRuntimeState,
  waitForRuntimeReady,
} from "../scripts/lib/runtimePlaywright.mjs";

const DESKTOP_HUMAN_IDENTITY = getGameplayProfileIdentity("desktop-human");

test("desktop-human profile freezes its three-second intermission and continues once after one second", { tag: "@smoke" }, async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const championReadUrls: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/high-score" && request.method() === "GET") {
      championReadUrls.push(url.toString());
    }
  });

  await page.goto(
    buildRuntimeUrl(testInfo.project.use.baseURL as string, {
      autostart: "human",
      agentName: "HumanProfile",
      extraSearchParams: {
        qa: 1,
        floors: "blockout",
        walls: "blockout",
        ao: 0,
      },
    }),
    { waitUntil: "domcontentloaded" },
  );
  await waitForRuntimeReady(page, { routeId: "desktop-human-profile" });

  const initialPublicState = await readDocumentedAgentState(page);
  const initialRuntimeState = await readRuntimeState(page);
  expect(initialPublicState.profile).toEqual(DESKTOP_HUMAN_IDENTITY);
  expect(initialRuntimeState.profile).toEqual(DESKTOP_HUMAN_IDENTITY);
  expect(initialPublicState.health).toBe(100);
  expect(initialPublicState.ammo).toMatchObject({ mag: 30, reserve: 120, reloading: false });
  expect(initialRuntimeState.bots).toMatchObject({ waveNumber: 1, tier: 0, aliveCount: 10 });
  expect(championReadUrls.some((rawUrl) => {
    const url = new URL(rawUrl);
    return url.searchParams.get("profileId") === DESKTOP_HUMAN_IDENTITY.profileId
      && url.searchParams.get("tuningRevision") === DESKTOP_HUMAN_IDENTITY.tuningRevision
      && url.searchParams.get("balanceSeason") === DESKTOP_HUMAN_IDENTITY.balanceSeason;
  })).toBe(true);

  await advanceRuntime(page, 6000);
  const eliminated = await page.evaluate(() => window.__debug_eliminate_all_bots?.() ?? 0);
  expect(eliminated).toBe(10);
  // One frame is enough to detect the all-dead boundary. Keep it short so the
  // same advance call does not also consume a meaningful part of intermission.
  await advanceRuntime(page, 17);

  const roundOverlay = page.getByRole("dialog", { name: "Wave summary" });
  const roundComplete = page.getByRole("heading", { name: "Wave 1 cleared" });
  const continueButton = page.getByTestId("continue-next-wave");
  const frozenAtStart = await readRuntimeState(page);
  await expect(page.locator(".hud-wave")).toHaveText(/Wave 1\s*0 left/i);
  await expect(roundComplete).toBeHidden();
  await advanceRuntime(page, 400);
  await expect(roundComplete).toBeHidden();
  await expect(page.getByTestId("score-hud")).toBeVisible();
  await advanceRuntime(page, 150);
  await expect(roundComplete).toBeVisible();
  await expect(roundOverlay.getByText("3s", { exact: true })).toBeVisible();
  await expect(roundOverlay.getByText(/^Time 00:/)).toBeVisible();
  await expect(roundOverlay.locator(".arena-results span")).toHaveText(["Wave score", "Run total", "Kills", "Headshots", "Shots fired", "Accuracy"]);
  await expect(roundOverlay.locator(".arena-results b")).toHaveText(["100", "100", "10 / 10", "10 · 100%", "0", "—"]);
  await expect(page.getByTestId("score-hud")).toBeHidden();
  await expect(continueButton).toBeHidden();

  await advanceRuntime(page, 350);
  const frozenBeforeContinue = await readRuntimeState(page);
  expect(frozenBeforeContinue.bots.waveNumber).toBe(1);
  expect(frozenBeforeContinue.bots.waveElapsedS).toBe(frozenAtStart.bots.waveElapsedS);
  expect(frozenBeforeContinue.gameplay.health).toBe(frozenAtStart.gameplay.health);
  await expect(continueButton).toBeHidden();

  await advanceRuntime(page, 250);
  await expect(continueButton).toBeVisible();

  await page.keyboard.press("Escape");
  await advanceRuntime(page, 50);
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await advanceRuntime(page, 50);
  const blockedByPause = await readRuntimeState(page);
  expect(blockedByPause.bots.waveNumber).toBe(1);
  await expect(roundComplete).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(roundComplete).toBeVisible();
  await expect(page.getByText("Paused", { exact: true })).toBeHidden();
  await page.keyboard.press("Enter");

  await expect(roundComplete).toBeHidden();
  const waveTwo = await readRuntimeState(page);
  expect(waveTwo.bots).toMatchObject({ waveNumber: 2, tier: 0, aliveCount: 10 });

  await page.keyboard.press("Enter");
  await advanceRuntime(page, 100);
  await expect(page.locator(".hud-wave")).toHaveText(/Wave 2\s*10 left/i);
  const afterDuplicateContinue = await readRuntimeState(page);
  expect(afterDuplicateContinue.bots.waveNumber).toBe(2);
  expect(
    recorder.snapshot().filter((event) => event.type === "error" || event.kind === "pageerror"),
  ).toEqual([]);
});

test("buffs carry at least ten seconds through breaks except for Berserker's fixed window", async ({ page }, testInfo) => {
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human", agentName: "BuffCarry",
    extraSearchParams: { qa: 1, floors: "blockout", walls: "blockout", ao: 0, god: 1, seed: 2 },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "buff-carry" });
  const timer = (name: string) => page.locator(".hud-buff-captions > div").filter({ hasText: name }).locator("span");
  const rounds = timer("Explosive Rounds");
  const bloodlust = timer("Bloodlust");
  const carry = page.locator(".arena-carry");
  const nextTimer = (name: string) => carry.locator("li").filter({ hasText: name }).locator("b");
  await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "explosive_rounds" }));
  await advanceRuntime(page, 100);
  await expect(rounds).toHaveText("15s");
  await advanceRuntime(page, 11300);
  await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "rapid_fire", exclusive: false }));
  await advanceRuntime(page, 3200);
  await page.evaluate(() => window.__debug_eliminate_all_bots!());
  await advanceRuntime(page, 1500);
  await expect(page.getByRole("heading", { name: "Wave 1 cleared" })).toBeVisible();
  await expect(rounds).toHaveText("1s");
  await expect(bloodlust).toHaveText("12s");
  await expect(carry.getByRole("heading")).toHaveText("Buffs for wave 2");
  await expect(nextTimer("Explosive Rounds")).toHaveText("10s");
  await expect(nextTimer("Bloodlust")).toHaveText("12s");
  await advanceRuntime(page, 1600);
  await expect(rounds).toBeVisible();
  await expect(rounds).toHaveText("10s");
  await expect(bloodlust).toHaveText("12s");

  await advanceRuntime(page, 4200);
  await page.evaluate(() => window.__debug_eliminate_all_bots!());
  await advanceRuntime(page, 1150);
  await page.keyboard.press("Enter");
  await advanceRuntime(page, 50);
  await expect(rounds).toBeVisible();
  await expect(rounds).toHaveText("10s");
  await expect(bloodlust).toHaveText("10s");
  await advanceRuntime(page, 10000);
  await expect(page.locator(".hud-buff-captions > div")).toHaveCount(0);

  // Wave 3 has ten simultaneous enemies plus two reserves. Neither a wipe,
  // a duplicate pickup nor the next wave can restart Berserker's clock.
  const berserker = timer("Berserker");
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "berserker" });
    window.__debug_set_buff_vignette!({ type: "rapid_fire", exclusive: false });
  });
  await advanceRuntime(page, 11300);
  await expect(berserker).toHaveText("4s");
  await page.evaluate(() => window.__debug_eliminate_all_bots!());
  await advanceRuntime(page, 100);
  await expect(bloodlust).toHaveText("15s");
  await expect(berserker).toHaveText("4s");
  await expect(page.locator(".hud-buff-notices")).toContainText("Bonus");
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "berserker", exclusive: false });
    window.__debug_eliminate_all_bots!();
  });
  await advanceRuntime(page, 1200);
  await expect(nextTimer("Berserker")).toHaveText("4s");
  await expect(carry).toContainText("Orb earned");
  await advanceRuntime(page, 2000);
  await expect(berserker).toHaveText("4s");
  await expect(bloodlust).toHaveText("15s");
  await advanceRuntime(page, 3700);
  await expect(berserker).toHaveCount(0);
  await expect(bloodlust).toHaveText("12s");
});

test("reinforcements count toward the HUD, wave clear and points even after simultaneous eliminations", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human", agentName: "WaveCheck",
    extraSearchParams: { qa: 1, floors: "blockout", walls: "blockout", ao: 0, god: 1, seed: 2 },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "arcade-waves" });
  const wipe = () => page.evaluate(() => window.__debug_eliminate_all_bots!());
  const summary = page.getByRole("dialog", { name: "Wave summary" });
  const count = page.locator(".hud-wave");
  let totalScore = 0;
  for (const [index, size] of [10, 10, 12, 12, 14, 14, 14, 16, 16].entries()) {
    const wave = index + 1;
    await advanceRuntime(page, 100);
    const initial = await readRuntimeState(page);
    expect(initial.bots).toMatchObject({ waveNumber: wave, aliveCount: 10, remainingCount: size });
    await expect(count).toHaveText(new RegExp("Wave " + wave + "\\s*" + size + " left", "i"));
    if (wave === 5) await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "bullet_time" }));
    expect(await wipe()).toBe(10);
    await advanceRuntime(page, 50);
    if (size > 10) {
      // The first shot crossed every reinforcement threshold. These new
      // arrivals must be alive and damageable without a premature recap.
      const reserve = await readRuntimeState(page);
      expect(reserve.bots).toMatchObject({ waveNumber: wave, aliveCount: size - 10, remainingCount: size - 10 });
      await expect(count).toHaveText(new RegExp((size - 10) + " left", "i"));
      await advanceRuntime(page, 600);
      await expect(summary).toBeHidden();
      expect(await wipe()).toBe(size - 10);
      await advanceRuntime(page, 50);
    }
    await advanceRuntime(page, 530);
    await expect(summary).toBeVisible();
    const waveScore = size * 2 * (5 + 2 * index);
    totalScore += waveScore;
    await expect(summary.locator(".arena-results b").nth(0)).toHaveText(String(waveScore));
    await expect(summary.locator(".arena-results b").nth(1)).toHaveText(totalScore.toLocaleString("en-US"));
    await expect(summary.locator(".arena-results b").nth(2)).toHaveText(size + " / " + size);
    const state = await readDocumentedAgentState(page);
    expect(state.score.current).toBe(totalScore);
    await advanceRuntime(page, 2_350);
    await expect(summary).toBeVisible();
    await advanceRuntime(page, 120);
    await expect(summary).toBeHidden();
    expect((await readRuntimeState(page)).bots.waveNumber).toBe(wave + 1);
  }
  expect(recorder.snapshot().filter(event => event.type === "error" || event.kind === "pageerror")).toEqual([]);
});
