import assert from "node:assert/strict";
import test from "node:test";
import { calculateSharedChampionScore } from "../../../../shared/highScore";
import { LocalRunStats } from "./LocalRunStats";

test("local scoring matches leaderboard rules through full and partial waves", () => {
  const run = new LocalRunStats();
  const headshotsPerWave = [0, 0, 0];
  for (let kill = 1; kill <= 23; kill++) {
    if (kill === 11 || kill === 21) run.startWave();
    const headshot = kill === 10 || kill === 11 || kill === 22;
    if (headshot) headshotsPerWave[Math.floor((kill - 1) / 10)]!++;
    run.recordKill(headshot);
    assert.equal(run.score, calculateSharedChampionScore(kill, headshotsPerWave));
  }
  assert.equal(run.score, 168);
  assert.equal(run.kills, 23);
  assert.equal(run.headshots, 3);
  assert.deepEqual(run.wave, { score: 36, kills: 3, headshots: 1, shotsFired: 0, shotsHit: 0 });
});

test("wave changes retain local totals and accuracy, while a new run starts empty", () => {
  const run = new LocalRunStats();
  run.recordShotFired();
  run.recordShotHit();
  run.recordKill(true);
  run.recordShotFired();
  run.startWave();
  run.recordShotFired();
  assert.equal(run.score, 10);
  assert.equal(run.accuracy, 33.3);
  assert.deepEqual(run.wave, { score: 0, kills: 0, headshots: 0, shotsFired: 1, shotsHit: 0 });

  const restart = new LocalRunStats();
  assert.equal(restart.accuracy, 0);
  assert.equal(restart.score, 0);
  assert.deepEqual(restart.wave, { score: 0, kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0 });
});
