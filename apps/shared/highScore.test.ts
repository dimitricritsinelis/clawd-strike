import assert from "node:assert/strict";
import test from "node:test";
import { GAMEPLAY_PROFILE_IDENTITIES, GAMEPLAY_BALANCE_SEASON } from "./gameplayProfile.js";
import {
  calculateSharedChampionScore,
  getWaveEnemyCount,
  getWavesCleared,
  LEGACY_FIXED_WAVE_RULESET,
  SHARED_CHAMPION_SCORE_RULESET,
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
    [7, 14, 86, 990],
    [8, 16, 102, 1294],
    [9, 16, 118, 1630],
  ] as const;
  for (const [wave, size, kills, score] of waves) {
    assert.equal(getWaveEnemyCount(wave), size);
    assert.equal(getWavesCleared(kills - 1), wave - 1);
    assert.equal(getWavesCleared(kills), wave);
    assert.equal(getWavesCleared(kills + 1), wave);
    assert.equal(calculateSharedChampionScore(kills, []), score);
  }
});

test("a 16-kill wave eight applies only to r19+ human runs", () => {
  const rules = SHARED_CHAMPION_SCORE_RULESET;
  const summary = {
    survivalTimeS: 60, kills: 102, shotsHit: 102, shotsFired: 102, accuracy: 100,
    headshots: 16, headshotsPerWave: [0, 0, 0, 0, 0, 0, 0, 16], finalScore: 1598,
  };
  const original = { ...summary, headshotsPerWave: [0, 0, 0, 0, 0, 0, 0, 14, 2], finalScore: 1606 };
  for (const profileId of ["desktop-human", "mobile-human"] as const) {
    const current = GAMEPLAY_PROFILE_IDENTITIES[profileId];
    assert.equal(getWavesCleared(101, rules, current), 7);
    assert.equal(validateSharedChampionRunSummary(summary, 60_000, rules, current).ok, true);
    assert.equal(validateSharedChampionRunSummary(original, 60_000, rules, current).ok, false);
    for (const tuningRevision of [profileId + "-baseline-20b39e4fb1b7-r18", "previous-release", "old-r19"]) {
      const previous = { ...current, tuningRevision };
      assert.equal(getWavesCleared(101, rules, previous), 8);
      assert.equal(validateSharedChampionRunSummary(original, 60_000, rules, previous).ok, true);
      assert.equal(validateSharedChampionRunSummary(summary, 60_000, rules, previous).ok, false);
    }
    assert.equal(getWavesCleared(101, LEGACY_FIXED_WAVE_RULESET, current), 10);
  }
});

test("Agent scoring still advances every fourteen kills after the opening brackets", () => {
  const agent = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const rules = SHARED_CHAMPION_SCORE_RULESET;
  const summary = {
    survivalTimeS: 120, kills: 2004, shotsHit: 2004, shotsFired: 2004, accuracy: 100,
    headshots: 0, headshotsPerWave: Array<number>(144).fill(0), finalScore: 298280,
  };
  assert.equal(getWavesCleared(2003, rules, agent), 143);
  assert.equal(getWavesCleared(2004, rules, agent), 144);
  assert.equal(calculateSharedChampionScore(2004, [], rules, agent), summary.finalScore);
  assert.equal(validateSharedChampionRunSummary(summary, 120_000, rules, agent).ok, true);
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
    survivalTimeS: 8100, kills, shotsHit: kills, shotsFired: kills, accuracy: 100,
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

test("only continuous assault allows a bullet to span scoring brackets", () => {
  const agent = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const oldAgent = { ...agent, balanceSeason: GAMEPLAY_BALANCE_SEASON };
  // Headshot one Raider, then a second headshot plus nine secondary kills.
  // Kill 11 earns seven points without needing a third bullet after a break.
  const summary = {
    survivalTimeS: 30, kills: 11, extraKills: 9, shotsHit: 2, shotsFired: 2,
    headshots: 2, headshotsPerWave: [2, 0], accuracy: 100, finalScore: 67,
  };
  const validate = (input: typeof summary) => validateSharedChampionRunSummary(
    input, 30_000, SHARED_CHAMPION_SCORE_RULESET, agent,
  );
  assert.equal(validate(summary).ok, true);
  for (const identity of [oldAgent, GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]]) {
    const result = validateSharedChampionRunSummary(summary, 30_000, SHARED_CHAMPION_SCORE_RULESET, identity);
    assert.ok(!result.ok);
    assert.equal(result.reason, "extra-kills-out-of-range");
  }
  for (const invalid of [
    { ...summary, headshots: 3, headshotsPerWave: [3, 0], finalScore: 72 },
    { ...summary, extraKills: 10, headshots: 0, headshotsPerWave: [0, 0], finalScore: 57 },
  ]) {
    const result = validate(invalid);
    assert.ok(!result.ok);
    assert.equal(result.reason, "extra-kills-out-of-range");
  }
  assert.equal(validate({ ...summary, headshotsPerWave: [0, 2], finalScore: 71 }).ok, false);
  assert.equal(validate({ ...summary, finalScore: 100 }).ok, false);
});

test("the assault clock and token wall clock apply independently", () => {
  const agent = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const summary = {
    survivalTimeS: 120, kills: 2, shotsHit: 2, shotsFired: 2, accuracy: 100,
    headshots: 1, headshotsPerWave: [1], finalScore: 15, deathCause: "unknown" as const,
  };
  const validate = (seconds: number, wallMs: number) => validateSharedChampionRunSummary(
    { ...summary, survivalTimeS: seconds }, wallMs, SHARED_CHAMPION_SCORE_RULESET, agent,
  );
  assert.equal(validate(120, 120_000).ok, true);
  assert.equal(validate(119.7, 120_000).ok, true);
  assert.equal(validate(120, 114_000).ok, false);
  assert.equal(validate(120.1, 180_000).ok, false);
  assert.equal(validateSharedChampionRunSummary({ ...summary, survivalTimeS: 180 }, 180_000).ok, true);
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
