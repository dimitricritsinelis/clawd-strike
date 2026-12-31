import assert from "node:assert/strict";
import test from "node:test";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../../../shared/gameplayProfile.js";

import {
  normalizeSharedChampionRunSummary, SHARED_CHAMPION_SCORE_RULESET, validateSharedChampionRunSummary,
} from "../../../shared/highScore.js";
import { LocalRunStats } from "../runtime/game/LocalRunStats.js";
import {
  SharedChampionRunLifecycle,
  createSharedChampionRunSummary,
} from "./sharedChampionRunLifecycle.js";

const emptyBuffUsage = {
  maxStack: 0, fivePlusMs: 0, longestFivePlusMs: 0, fivePlusKills: 0, fivePlusBerserkerMs: 0, bonusOrbs: 0, byType: {},
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

test("counts competitive active time only after the matching session is ready", async () => {
  const lifecycle = new SharedChampionRunLifecycle<{ token: string }>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  const start = deferred<{ token: string } | null>();
  lifecycle.begin(() => start.promise);

  lifecycle.beginActiveFrame(2);
  lifecycle.recordShotFired();
  lifecycle.recordKill(true);
  lifecycle.endActiveFrame();
  assert.equal(lifecycle.getIsCurrentSessionReady(), false);
  start.resolve({ token: "run-1" });
  await start.promise;
  await Promise.resolve();
  assert.equal(lifecycle.getIsCurrentSessionReady(), true);

  lifecycle.beginActiveFrame(1.25);
  for (let killIndex = 0; killIndex < 11; killIndex += 1) {
    lifecycle.recordShotFired();
    lifecycle.recordShotHit();
    lifecycle.recordKill(killIndex === 0 || killIndex === 10);
  }
  lifecycle.endActiveFrame();
  const completion = lifecycle.complete();
  assert.ok(completion);
  assert.equal(completion.activeTimeS, 1.25);
  assert.deepEqual(completion.telemetry, {
    kills: 11,
    extraKills: 0,
    headshots: 2,
    headshotsPerWave: [1, 1],
    shotsFired: 11,
    shotsHit: 11,
  });
  const summary = createSharedChampionRunSummary(completion, "enemy-fire");
  assert.deepEqual(summary, {
    survivalTimeS: 1.3,
    buffUsage: emptyBuffUsage,
    extraKills: 0,
    kills: 11,
    headshots: 2,
    headshotsPerWave: [1, 1],
    shotsFired: 11,
    shotsHit: 11,
    accuracy: 100,
    finalScore: 69,
    deathCause: "enemy-fire",
  });
  assert.equal(validateSharedChampionRunSummary(summary, 2_000).ok, true);
  assert.deepEqual(await completion.sessionPromise, { token: "run-1" });
  assert.equal(lifecycle.complete(), null, "one episode can only complete once");
});

test("a multi-kill bullet earns one hit and only the direct headshot bonus", async () => {
  const lifecycle = new SharedChampionRunLifecycle<string>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  const start = Promise.resolve("run");
  lifecycle.begin(() => start);
  await start;
  await Promise.resolve();
  lifecycle.beginActiveFrame(2);
  lifecycle.recordShotFired(); // miss
  lifecycle.recordShotFired();
  lifecycle.recordShotHit(1);
  lifecycle.recordKill(false);
  lifecycle.recordShotFired();
  lifecycle.recordShotHit(3);
  lifecycle.recordKill(true);
  lifecycle.recordKill(false);
  lifecycle.recordKill(false);
  lifecycle.endActiveFrame();

  const summary = createSharedChampionRunSummary(lifecycle.complete(), "enemy-fire");
  assert.deepEqual(summary, {
    survivalTimeS: 2,
    buffUsage: emptyBuffUsage,
    kills: 4,
    extraKills: 2,
    headshots: 1,
    headshotsPerWave: [1],
    shotsFired: 3,
    shotsHit: 2,
    accuracy: 66.7,
    finalScore: 25,
    deathCause: "enemy-fire",
  });
  const parsed = normalizeSharedChampionRunSummary(summary);
  assert.ok(parsed);
  assert.equal(validateSharedChampionRunSummary(parsed, 2_000).ok, true);
});

test("a completed episode keeps its own pending start promise across restart", async () => {
  const lifecycle = new SharedChampionRunLifecycle<{ token: string }>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  const firstStart = deferred<{ token: string } | null>();
  const secondStart = deferred<{ token: string } | null>();
  const firstGeneration = lifecycle.begin(() => firstStart.promise);
  const firstCompletion = lifecycle.complete();
  assert.ok(firstCompletion);
  assert.equal(firstCompletion.activeTimeS, 0, "pre-session play is never reported as competitive time");
  assert.equal(firstCompletion.telemetry.kills, 0, "pre-session events are excluded with their time");
  assert.equal(
    validateSharedChampionRunSummary(
      createSharedChampionRunSummary(firstCompletion, "enemy-fire"),
      0,
    ).ok,
    true,
    "the 0.1s protocol floor keeps a fast completed episode structurally valid",
  );

  const secondGeneration = lifecycle.begin(() => secondStart.promise);
  assert.notEqual(secondGeneration, firstGeneration);
  firstStart.resolve({ token: "old-run" });
  assert.deepEqual(await firstCompletion.sessionPromise, { token: "old-run" });
  assert.equal(lifecycle.getCurrentGeneration(), secondGeneration);
  assert.equal(lifecycle.getIsCurrentSessionReady(), false);

  secondStart.resolve({ token: "new-run" });
  await secondStart.promise;
  await Promise.resolve();
  assert.equal(lifecycle.getIsCurrentSessionReady(), true);
});

test("a superseded unfinished episode and a failed start both abandon cleanly", async () => {
  const lifecycle = new SharedChampionRunLifecycle<{ token: string }>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  const supersededStart = deferred<{ token: string } | null>();
  lifecycle.begin(() => supersededStart.promise);
  lifecycle.begin(async () => {
    throw new Error("session unavailable");
  });

  supersededStart.resolve({ token: "must-not-attach" });
  await supersededStart.promise;
  await Promise.resolve();
  assert.equal(lifecycle.getIsCurrentSessionReady(), false);

  const failedCompletion = lifecycle.complete();
  assert.ok(failedCompletion);
  assert.equal(await failedCompletion.sessionPromise, null);
});

test("a reinforced wave keeps its headshot bucket through the final kill", async () => {
  const lifecycle = new SharedChampionRunLifecycle<string>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  lifecycle.begin(async () => "run");
  await Promise.resolve();
  await Promise.resolve();
  lifecycle.beginActiveFrame(10);
  for (let kill = 1; kill <= 59; kill++) {
    lifecycle.recordShotFired();
    lifecycle.recordShotHit(1);
    lifecycle.recordKill([31, 32, 33, 44, 45, 57, 58, 59].includes(kill));
  }
  lifecycle.endActiveFrame();
  const summary = createSharedChampionRunSummary(lifecycle.complete(), "enemy-fire");
  assert.deepEqual(summary.headshotsPerWave, [0, 0, 2, 2, 3, 1]);
  assert.equal(summary.finalScore, 651);
  assert.equal(validateSharedChampionRunSummary(summary, 10_000).ok, true);
});

test("local and submitted points agree when human waves diverge from Agent brackets", async () => {
  for (const identity of Object.values(GAMEPLAY_PROFILE_IDENTITIES)) {
    const local = new LocalRunStats(identity);
    const lifecycle = new SharedChampionRunLifecycle<string>(identity);
    lifecycle.begin(async () => "run");
    await Promise.resolve();
    await Promise.resolve();
    lifecycle.beginActiveFrame(60);
    for (let kill = 1; kill <= 102; kill++) {
      lifecycle.recordShotFired();
      lifecycle.recordShotHit(1);
      lifecycle.recordKill(kill > 100);
      local.recordKill(kill > 100);
    }
    lifecycle.endActiveFrame();
    const summary = createSharedChampionRunSummary(lifecycle.complete(), "enemy-fire");
    const agent = identity.profileId === "desktop-agent";
    assert.deepEqual(summary.headshotsPerWave.slice(7), agent ? [0, 2] : [2]);
    assert.equal(summary.finalScore, agent ? 1340 : 1332);
    assert.equal(local.score, summary.finalScore);
    assert.ok(validateSharedChampionRunSummary(summary, 60_000, SHARED_CHAMPION_SCORE_RULESET, identity).ok);
  }
});

test("buff totals count refreshes and overlapping kills without splitting streaks at wave breaks", async () => {
  const run = new SharedChampionRunLifecycle<string>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  run.begin(async () => "run", () => [{ type: "health_boost" }]);
  run.recordBuffPickup("health_boost", false); // Before the session, only its carried uptime counts.
  await Promise.resolve();
  await Promise.resolve();
  run.beginActiveFrame(1);
  run.endActiveFrame();
  for (const type of ["berserker", "one_tap", "god_mode", "bullet_time"] as const) {
    run.recordBuffPickup(type, false);
  }
  run.beginActiveFrame(3);
  run.recordShotFired();
  run.recordShotHit(3);
  for (let i = 0; i < 3; i++) run.recordKill(false);
  run.endActiveFrame();
  run.recordBuffPickup("chain_lightning", true);
  run.recordBuffPickup("one_tap", false);
  run.beginActiveFrame(0);
  run.recordKill(true);
  run.recordBuffExpiry("health_boost");
  run.beginActiveFrame(1);
  run.recordBuffExpiry("one_tap");
  run.beginActiveFrame(2);
  run.recordBuffPickup("one_tap", false);
  run.beginActiveFrame(1.049);
  run.endActiveFrame();
  const summary = createSharedChampionRunSummary(run.complete(), "enemy-fire");
  const usage = summary.buffUsage!;
  assert.deepEqual(normalizeSharedChampionRunSummary(summary)?.buffUsage, usage);
  assert.equal(usage.maxStack, 6);
  assert.equal(usage.fivePlusMs, 5049);
  assert.equal(usage.fivePlusBerserkerMs, 5049);
  assert.equal(usage.longestFivePlusMs, 4000);
  assert.equal(usage.fivePlusKills, 3);
  assert.equal(usage.bonusOrbs, 1);
  assert.deepEqual(usage.byType.one_tap, {
    activations: 2, refreshes: 1, activeMs: 5049, longestMs: 4000, kills: 3,
  });
  assert.deepEqual(usage.byType.health_boost, {
    activations: 0, refreshes: 0, activeMs: 4000, longestMs: 4000, kills: 3,
  });
  assert.equal(usage.byType.chain_lightning?.kills, 0);
  assert.equal(usage.byType.berserker?.activeMs, 7049);
  run.begin(async () => "restart");
  assert.deepEqual(run.complete()?.buffUsage, emptyBuffUsage);
  assert.equal(usage.fivePlusKills, 3);
});

test("Berserker overlap ends even when five other buffs continue into the next activation", async () => {
  const run = new SharedChampionRunLifecycle<string>(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  run.begin(async () => "run");
  await Promise.resolve();
  await Promise.resolve();
  for (const type of ["vampire", "rapid_fire", "one_tap", "god_mode", "bullet_time"] as const) {
    run.recordBuffPickup(type, false);
  }
  run.beginActiveFrame(2);
  run.recordBuffPickup("berserker", false);
  run.beginActiveFrame(12);
  run.recordBuffExpiry("berserker");
  run.beginActiveFrame(1);
  run.recordBuffPickup("berserker", false);
  run.beginActiveFrame(4);
  const usage = run.complete()!.buffUsage;
  assert.equal(usage.fivePlusMs, 19000);
  assert.equal(usage.longestFivePlusMs, 19000);
  assert.equal(usage.fivePlusBerserkerMs, 16000);
  assert.equal(usage.byType.berserker?.longestMs, 12000);
});

test("Human evidence uses only competitive frames, signs one ten-kill split and bounds six-hour histories", async () => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const lifecycle = new SharedChampionRunLifecycle<string>(identity);
  const marks: { token: string; split: number[] }[] = [];
  const record = (token: string, split: number[]) => { marks.push({ token, split }); };
  lifecycle.begin(async () => "first", undefined, record);
  assert.equal(await lifecycle.whenCurrentSessionReady(), true);
  for (let second = 0; second < 21_599; second++) {
    lifecycle.beginActiveFrame(1);
    if (second < 20) {
      lifecycle.recordShotFired();
      lifecycle.recordShotHit(1);
      lifecycle.recordKill(second % 2 === 0);
    }
    lifecycle.endActiveFrame();
  }
  const summary = createSharedChampionRunSummary(lifecycle.complete(), "enemy-fire");
  await Promise.resolve();
  assert.deepEqual(marks, [{ token: "first", split: [10000, 10, 5, 10, 10, 0] }]);
  assert.ok(summary.splits && summary.splits.length <= 128);
  assert.deepEqual(summary.splits.at(-1), [21599000, 20, 10, 20, 20, 0]);
  assert.ok(JSON.stringify(summary).length < 8192);
  lifecycle.begin(async () => null, undefined, record);
  assert.equal(await lifecycle.whenCurrentSessionReady(), false);
  lifecycle.beginActiveFrame(20);
  for (let i = 0; i < 10; i++) lifecycle.recordKill(false);
  lifecycle.endActiveFrame();
  assert.equal(marks.length, 1);

  const legacy = new SharedChampionRunLifecycle<string>(GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"]);
  legacy.begin(async () => "unranked", undefined, record);
  assert.equal(await legacy.whenCurrentSessionReady(), true);
  legacy.beginActiveFrame(10);
  for (let i = 0; i < 10; i++) legacy.recordKill(false);
  legacy.endActiveFrame();
  assert.equal(legacy.complete()?.splits, undefined);
  await Promise.resolve();
  assert.equal(marks.length, 1);
});

test("readiness ignores a stale start even if a newer episode has already activated", async () => {
  const lifecycle = new SharedChampionRunLifecycle<string>(GAMEPLAY_PROFILE_IDENTITIES["mobile-human"]);
  const start = deferred<string | null>();
  lifecycle.begin(() => start.promise);
  const first = lifecycle.whenCurrentSessionReady();
  lifecycle.begin(async () => "current");
  assert.equal(await lifecycle.whenCurrentSessionReady(), true);
  start.resolve("late");
  assert.equal(await first, false);
  assert.equal(lifecycle.getIsCurrentSessionReady(), true);
});
