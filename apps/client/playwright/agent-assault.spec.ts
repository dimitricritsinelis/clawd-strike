import { expect, test } from "@playwright/test";
import {
  advanceRuntime, attachConsoleRecorder, gotoAgentRuntime, readDocumentedAgentState,
} from "../scripts/lib/runtimePlaywright.mjs";

// Deterministic localhost QA only. No score submissions. The SDK uses real time.
test("Agent Assault counts two active minutes, banks a live finish and resets on retry", async ({ page }, info) => {
  const recorder = attachConsoleRecorder(page);
  await gotoAgentRuntime(page, {
    baseUrl: info.project.use.baseURL as string, agentName: "ClockTest",
    extraSearchParams: { qa: 1, god: 1, seed: 71, floors: "blockout", walls: "blockout", ao: 0 },
  });
  const observe = () => readDocumentedAgentState(page);
  const initial = await observe();
  expect(initial.assault).toEqual({ stage: 1, remainingS: 120, enemiesAlive: 10, callRemainingS: 0 });
  await expect(page.locator(".hud-timer")).toHaveText("02:00");
  await expect(page.getByRole("button", {name: "Agent sound"})).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => window.agent_apply_action!({ fire: true }));
  await advanceRuntime(page, 350);
  await page.evaluate(() => window.agent_apply_action!({ fire: false }));
  const ammo = (await observe()).ammo;
  expect(ammo.mag).toBeLessThan(30);
  // Force a wipe to prove the first score bracket ends without a wave transition.
  await page.evaluate(() => window.__debug_eliminate_all_bots!());
  await advanceRuntime(page, 3000);
  const next = await observe();
  expect(next.assault.stage).toBe(2);
  expect(next.assault.enemiesAlive).toBeGreaterThan(0);
  expect(next.score.current).toBeGreaterThanOrEqual(50);
  expect(next.ammo.mag).toBe(ammo.mag);
  expect(next.feedback.recentEvents.map((e: { type:string })=>e.type)).not.toContain("wave-complete");
  await expect(page.getByRole("dialog", {name: "Wave summary"})).toBeHidden();
  await expect(page.locator(".hud-wave strong")).toHaveText("Stage 2");
  for (const [ms, stage] of [[57000, 3], [25000, 4], [20000, 5], [14500, 5]] as const) {
    await advanceRuntime(page, ms);
    const state = await observe();
    expect(state.assault.stage).toBe(stage);
    expect(state.gameplay.alive).toBe(true);
  }
  await expect(page.locator(".hud-timer")).toHaveText("00:01");
  await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "one_tap" }));
  await advanceRuntime(page, 17);
  await expect(page.getByTestId("active-buff")).toContainText("One Tap");
  expect((await observe()).activeBuffs).toEqual([{ name: "One Tap", seconds: 12 }]);
  await advanceRuntime(page, 800);
  const ended = await observe();
  expect(ended.assault.remainingS).toBe(0);
  expect(ended.gameplay).toEqual({alive:false, gameOverVisible:true});
  expect(ended.activeBuffs).toEqual([]);
  await expect(page.getByTestId("active-buff")).toHaveCount(0);
  expect(ended.perception).toEqual({visibleTargets:[], movementBlocked:false});
  expect(ended.health).toBeGreaterThan(0);
  expect(ended.lastRunSummary).toMatchObject({ endReason:"time-up", survivalTimeS:120, finalScore:next.score.current });
  expect(ended.score.lastRun).toBe(ended.score.current);
  await expect(page.getByTestId("game-over")).toContainText("TIME'S UP");
  await expect(page.getByTestId("score-submission")).toHaveText("Practice run · Unranked");
  await expect(page.getByRole("button", { name: "Return to lobby" })).toHaveCount(0);
  await expect(page.locator(".hud-timer")).toHaveText("00:00");
  await page.evaluate(() => window.agent_apply_action!({ fire:true, moveZ:1 }));
  await advanceRuntime(page, 1000);
  expect(await observe()).toEqual(ended);
  await page.getByTestId("play-again").click();
  await advanceRuntime(page, 200);
  const reset = await observe();
  expect(reset.gameplay.alive).toBe(true);
  expect(reset.assault.stage).toBe(1);
  expect(reset.assault.remainingS).toBeGreaterThan(119.9);
  expect(reset.assault.callRemainingS).toBe(0);
  expect(reset.score).toMatchObject({ current:0, best:ended.score.current, lastRun:ended.score.current });
  expect(reset.ammo.mag).toBe(30);
  expect(reset.activeBuffs).toEqual([]);
  expect(reset.feedback.episodeId).not.toBe(initial.feedback.episodeId);
  expect(reset.lastRunSummary).toEqual(ended.lastRunSummary);
  expect(recorder.counts().errorCount).toBe(0);
});

test("the public controller sees a marked caller, a visible countdown and coordinated backup", async ({ page }, info) => {
  await gotoAgentRuntime(page, {
    baseUrl: info.project.use.baseURL as string, agentName: "RadioTest", spawn: "B",
    extraSearchParams: { qa: 1, god: 1, seed: 71, floors: "blockout", walls: "blockout", ao: 0 },
  });
  const snapshot = await page.evaluate(async () => {
    for (let tick = 0; tick < 120; tick++) {
      const state = JSON.parse(window.agent_observe!());
      const targets = state.perception.visibleTargets as {
        yawOffsetDeg: number; pitchOffsetDeg: number; callingBackup?: true;
      }[];
      if (targets.some(t => t.callingBackup)) {
        window.agent_apply_action!({ fire: false });
        return state;
      }
      const target = targets[0];
      window.agent_apply_action!({
        lookYawDelta: target ? target.yawOffsetDeg : 5,
        lookPitchDelta: target ? target.pitchOffsetDeg : 0,
        fire: !!target && Math.abs(target.yawOffsetDeg) < 3,
      });
      await window.advanceTime!(125);
    }
    throw new Error("No visible caller in the opening engagement");
  });
  expect(snapshot.assault.callRemainingS).toBeGreaterThan(0);
  expect(snapshot.assault.callRemainingS).toBeLessThanOrEqual(1.25);
  expect(snapshot.feedback.recentEvents).toContainEqual(expect.objectContaining({ type: "backup-started" }));
  const caller = snapshot.perception.visibleTargets.filter((t: {callingBackup?: true}) => t.callingBackup);
  expect(caller).toHaveLength(1);
  expect(Object.keys(caller[0]).sort()).toEqual(["callingBackup", "id", "pitchOffsetDeg", "yawOffsetDeg"]);
  await expect(page.getByTestId("assault-radio")).toHaveText("Calling backup");
  await advanceRuntime(page, 1350);
  const after = await readDocumentedAgentState(page);
  expect(after.assault.callRemainingS).toBe(0);
  expect(after.feedback.recentEvents).toContainEqual(expect.objectContaining({ type: "backup-completed" }));
  await expect(page.getByTestId("assault-radio")).toHaveText("Backup inbound");
  expect(after.assault.enemiesAlive).toBeGreaterThan(snapshot.assault.enemiesAlive);
});

test("radio squelch is short and obeys the game mute", async ({ page }) => {
  await page.route("**/__assault_audio", route => route.fulfill({contentType:"text/html", body:"<!doctype html>"}));
  await page.goto("/__assault_audio");
  const levels = await page.evaluate(async () => {
    const moduleUrl = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(moduleUrl);
    const original = window.AudioContext;
    const context = new OfflineAudioContext(1, 24000, 48000);
    let count = 0;
    window.AudioContext = function () {
      count++;
      return context;
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.setMuted(true);
      audio.playBackupRadio();
      const muted = count;
      audio.setMuted(false);
      // An offline graph doesn't enter "running" until it renders.
      Object.defineProperty(context, "state", {value:"running", configurable:true});
      audio.playBackupRadio();
      Reflect.deleteProperty(context, "state");
      const samples = (await context.startRendering()).getChannelData(0);
      const peak = (a:number, b:number) => samples.subarray(a,b).reduce((max,s) => Math.max(max,Math.abs(s)),0);
      return { muted, first: peak(0,4800), second: peak(4800,9600), tail: peak(15000,24000) };
    } finally {
      window.AudioContext = original;
    }
  });
  expect(levels.muted).toBe(0);
  expect(levels.first).toBeGreaterThan(.001);
  expect(levels.second).toBeGreaterThan(.001);
  expect(levels.tail).toBe(0);
});
