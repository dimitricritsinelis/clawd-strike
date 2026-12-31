import test from "node:test";
import assert from "node:assert/strict";
import { AgentMoments, nearMiss } from "./moments";
import { describeKit, ORIGINAL_KIT } from "../runtime/combat/CombatKit";

test("diagnostics track actual dry spells, blocked movement, streak breaks and single-shot kills", () => {
  const m = new AgentMoments();
  for (let i = 0; i < 24; i++) m.observe(false, i < 6);
  m.observe(true, false);
  for (let i = 0; i < 20; i++) m.observe(false, false);
  for (let i = 0; i < 3; i++) m.shot(i, false, 0, []);
  m.shot(5, true, 0, []); // Pickup
  m.shot(10, false, 0, []);
  for (const tick of [12, 92, 182, 182, 273]) m.kill(tick, 90);
  assert.match(m.caption(182), /4 kills/);
  m.shot(290, true, 3, ["Bloodlust", "One Tap"]);
  assert.match(m.caption(290), /3 kills · One shot/);
  assert.deepEqual(m.stats, { longestQuietS: 2, longestBlockedS: .5, longestMissStreak: 3, maxCombo: 4, bestBurst: 3 });
  assert.equal(m.caption(410), "");
});

test("the viewer gets one timed, factual cue and crossings only fire when the score moves past a tie", () => {
  const m = new AgentMoments();
  m.shot(1, true, 1, ["Bloodlust", "One Tap"]);
  assert.match(m.caption(1), /Bloodlust \+ One Tap/);
  m.kill(9, 19);
  assert.match(m.caption(9), /19 HP/);
  m.pickup(11, "walk", 6);
  assert.match(m.caption(11), /Cache reached · 6s/);
  m.update(300, 2750, 1, 2750, 2750, true);
  assert.match(m.caption(300), /Overtime 1/);
  m.update(301, 2752, 1, 2750, 2750, true);
  m.pursuit(301, true);
  assert.equal(m.caption(302), "World score passed · +2");
  m.update(423, 2810, 1, 2750, 2750, true);
  assert.equal(m.caption(423), "");
});

test("the recap separates exact quota, points, death and tie shortfalls", () => {
  const summary = { kit: describeKit(ORIGINAL_KIT), survivalTimeS: 120, finalScore: 2499, bestScore: 2499, kills: 100,
    headshots: 3, accuracy: 60, shotsFired: 250, shotsHit: 150, endReason: "time-up" as const };
  assert.equal(nearMiss(summary, null, null), "1 short of overtime");
  assert.equal(nearMiss({ ...summary, overtime: 2, overtimeKills: 13, overtimeGoal: 14 }, null, null), "1 kill short of overtime 3");
  assert.equal(nearMiss(summary, null, 2499), "1 to beat the world score");
  assert.equal(nearMiss({ ...summary, endReason: "death" }, 2500, null), "2 to beat your best");
  assert.equal(nearMiss({ ...summary, endReason: "death" }, null, null), "");
});
