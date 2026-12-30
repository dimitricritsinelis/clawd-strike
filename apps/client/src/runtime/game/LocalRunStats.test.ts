import assert from "node:assert/strict";
import test from "node:test";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../../../../shared/gameplayProfile";
import { calculateSharedChampionScore } from "../../../../shared/highScore";
import { LocalRunStats } from "./LocalRunStats";

test("local scoring matches leaderboard rules through full and partial waves", () => {
  const run = new LocalRunStats(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  const headshotsPerWave = [0, 0, 0];
  for (let kill = 1; kill <= 23; kill++) {
    if (kill === 11 || kill === 21) run.startWave();
    const headshot = kill === 10 || kill === 11 || kill === 22;
    if (headshot) headshotsPerWave[kill <= 10 ? 0 : kill <= 20 ? 1 : 2]!++;
    run.recordKill(headshot);
    assert.equal(run.score, calculateSharedChampionScore(kill, headshotsPerWave));
  }
  assert.equal(run.score, 168);
  assert.equal(run.kills, 23);
  assert.equal(run.headshots, 3);
  assert.deepEqual(run.wave, { score: 36, kills: 3, headshots: 1, shotsFired: 0, shotsHit: 0 });
});

test("wave changes retain local totals and accuracy, while a new run starts empty", () => {
  const run = new LocalRunStats(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  run.recordShotFired();
  run.recordShotHit();
  run.recordKill(true);
  run.recordShotFired();
  run.startWave();
  run.recordShotFired();
  assert.equal(run.score, 10);
  assert.equal(run.accuracy, 33.3);
  assert.deepEqual(run.wave, { score: 0, kills: 0, headshots: 0, shotsFired: 1, shotsHit: 0 });

  const restart = new LocalRunStats(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  assert.equal(restart.accuracy, 0);
  assert.equal(restart.score, 0);
  assert.deepEqual(restart.wave, { score: 0, kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0 });
});

test("reinforcements earn their wave's points and do not reset local totals", () => {
  const run = new LocalRunStats(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]);
  for (const [size, value] of [[10, 5], [10, 7], [12, 9], [12, 11], [14, 13], [14, 15]] as const) {
    run.startWave();
    for (let i = 1; i <= size; i++) run.recordKill(i === size);
    assert.equal(run.wave.score, (size + 1) * value);
    assert.equal(run.wave.kills, size);
  }
  assert.equal(run.score, 812);
  assert.equal(run.kills, 72);
  assert.equal(run.headshots, 6);
});
