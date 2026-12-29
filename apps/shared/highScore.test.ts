import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateSharedChampionScore,
  getWaveEnemyCount,
  getWavesCleared,
  LEGACY_FIXED_WAVE_RULESET,
  normalizeSharedChampionRunSummary,
  parseSharedChampionGetResponse,
  parseSharedChampionRunFinishResponse,
  validateSharedChampionRunSummary,
} from "./highScore.js";

test("wave progress and score advance only after the last reinforcement", () => {
  assert.equal(getWavesCleared(0), 0);
  assert.equal(calculateSharedChampionScore(0, []), 0);
  const waves = [
    [1, 10, 10, 50],
    [2, 10, 20, 120],
    [3, 12, 32, 228],
    [4, 12, 44, 360],
    [5, 14, 58, 542],
    [6, 14, 72, 752],
  ] as const;
  for (const [wave, size, kills, score] of waves) {
    assert.equal(getWaveEnemyCount(wave), size);
    assert.equal(getWavesCleared(kills - 1), wave - 1);
    assert.equal(getWavesCleared(kills), wave);
    assert.equal(getWavesCleared(kills + 1), wave);
    assert.equal(calculateSharedChampionScore(kills, []), score);
  }
});

test("validation checks each actual full and partial headshot bucket", () => {
  const summary = {
    survivalTimeS: 10, kills: 45, shotsHit: 45, shotsFired: 45, accuracy: 100,
    headshots: 25, headshotsPerWave: [0, 0, 12, 12, 1], finalScore: 626,
  };
  assert.equal(validateSharedChampionRunSummary(summary, 10_000).ok, true);
  for (const headshotsPerWave of [[0, 0, 12, 11, 2], [0, 0, 13, 11, 1], [0, 0, 12, 12, 1, 0]]) {
    const validation = validateSharedChampionRunSummary({ ...summary, headshotsPerWave }, 10_000);
    assert.ok(!validation.ok);
    assert.match(validation.reason, /^headshots-per-wave-/);
  }
  const huge = validateSharedChampionRunSummary({ ...summary, kills: Number.MAX_VALUE }, 10_000);
  assert.ok(!huge.ok);
  assert.equal(huge.reason, "kills-exceed-cap");
});

test("long runs reject a computed score beyond the database integer range", () => {
  const headshotsPerWave = Array.from({ length: 10_000 }, (_, i) => getWaveEnemyCount(i + 1));
  const kills = headshotsPerWave.reduce((sum, n) => sum + n, 0);
  const result = validateSharedChampionRunSummary({
    survivalTimeS: 7200, kills, shotsHit: kills, shotsFired: kills, accuracy: 100,
    headshots: kills, headshotsPerWave, finalScore: calculateSharedChampionScore(kills, headshotsPerWave),
  }, 21_000_000);
  assert.ok(!result.ok);
  assert.equal(result.reason, "score-out-of-range");
});

test("multi-kills cannot hit reinforcements that have yet to spawn", () => {
  // A single shot can clear each opening wave. Each larger wave requires at least two.
  const summary = {
    survivalTimeS: 10, kills: 58, shotsHit: 8, shotsFired: 8, accuracy: 100, extraKills: 50,
    headshots: 0, headshotsPerWave: [0, 0, 0, 0, 0], finalScore: 542,
  };
  assert.equal(validateSharedChampionRunSummary(summary, 10_000).ok, true);
  const impossible = validateSharedChampionRunSummary({ ...summary, extraKills: 51 }, 10_000);
  assert.ok(!impossible.ok);
  assert.equal(impossible.reason, "extra-kills-out-of-range");
});

test("stale reflected kills cannot substitute for player hits", () => {
  const summary = {
    survivalTimeS: 25, kills: 21, shotsHit: 2, shotsFired: 3, accuracy: 66.7, extraKills: 1,
    headshots: 1, headshotsPerWave: [1, 0, 0], finalScore: 134,
  };
  const stale = { ...summary, reflectedKillsPerWave: [8, 10, 0] };
  const parsed = normalizeSharedChampionRunSummary(stale);
  assert.ok(parsed);
  assert.deepEqual(parsed, summary);
  for (const candidate of [stale, parsed]) {
    const validation = validateSharedChampionRunSummary(candidate, 25_000);
    assert.ok(!validation.ok);
    assert.equal(validation.reason, "kills-exceed-shots-hit");
  }
});

test("claimed reflections cannot extend the active-time kill ceiling", () => {
  const forged = {
    survivalTimeS: 1, kills: 31, shotsHit: 30, shotsFired: 30, accuracy: 100,
    headshots: 0, headshotsPerWave: [0, 0, 0], finalScore: 219, reflectedKillsPerWave: [0, 0, 1],
  };
  const parsed = normalizeSharedChampionRunSummary(forged);
  assert.ok(parsed);
  const validation = validateSharedChampionRunSummary(parsed, 60_000);
  assert.ok(!validation.ok);
  assert.equal(validation.reason, "kills-exceed-cap");
  assert.equal(validation.maxKills, 30);
});

test("archived champion responses cannot replace or clear a current record", () => {
  const champion = {
    holderName: "Keeper", score: 1020, controlMode: "human", updatedAt: "2026-12-24T05:44:43.873Z",
    profileId: "desktop-human", tuningRevision: "desktop-human-baseline-dd4ba7cc7903-r11",
    balanceSeason: "preseason-2026-08", ruleset: LEGACY_FIXED_WAVE_RULESET,
    boardKey: "profile-v2:wave-score-v4-k5-wi2-hs2x-b10:preseason-2026-08:desktop-human",
  };
  assert.equal(parseSharedChampionGetResponse({ champion }), null);
  assert.equal(parseSharedChampionRunFinishResponse({ champion, accepted: true, updated: true, reason: null }), null);
  assert.deepEqual(parseSharedChampionGetResponse({ champion: null }), { champion: null });
  const invalidName = { holderName: "Bad<Name", controlMode: "agent", updatedAt: champion.updatedAt };
  assert.deepEqual(parseSharedChampionGetResponse({ champion: invalidName }), { champion: null });
  assert.equal(parseSharedChampionGetResponse({ champion: { ...invalidName, profileId: "desktop-agent" } }), null);
});
