import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { AGENT_TICKS, MAX_ACTIONS, SPRINT_ACTIONS, type Control, packControl, unpackControl } from "../../apps/shared/agentRanked.js";
import { Game } from "../../apps/client/src/runtime/game/Game.js";
import { createAgentReplay, replayAgentRun } from "./simulation.js";
import recorded from "./fixtures/seed-738.json" with { type: "json" };
import extended from "./fixtures/seed-738-overtime.json" with { type: "json" };

// Synthetic v5 regression tapes in the installed Bazaar FPS. Only 12 Hz public
// controls are stored. No level state, hit claims, account or ticket data.
function recordedResult(tape: number[][], expectedPaceHash: string) {
  const actions = (tape as Control[]).map(unpackControl);
  assert.deepEqual(actions.map(packControl), tape);
  const result = replayAgentRun(738, actions);
  assert.ok(result);
  const { pace, ...summary } = result;
  assert.equal(pace?.length, 121);
  assert.equal(createHash("sha256").update(JSON.stringify(pace)).digest("hex"), expectedPaceHash);
  assert.equal(pace.at(-1), result.sprintScore);
  return summary;
}

test("the complete two-minute input tape reproduces the expected FPS result and every pace split", () => {
  assert.equal(recorded.length, SPRINT_ACTIONS);
  assert.deepEqual(recordedResult(recorded, "023f929a993e375b821e4f1d6b4121e82268d83091c5641fa9c20a876fd54026"), {
    ticks: 7200, score: 2059, kills: 103, headshots: 88,
    headshotsPerWave: [10, 10, 9, 10, 14, 13, 6, 13, 3], shotsFired: 198, shotsHit: 105,
    sprintScore: 2059, qualified: false, hunts: 1, overtime: 0, endReason: "time-up",
  });
  const actions = (recorded as Control[]).map(unpackControl);
  assert.equal(replayAgentRun(738, actions.slice(0, -1)), null);
  assert.equal(replayAgentRun(738, [...actions, {}]), null);
});

test("a three-round overtime recording reproduces the original sprint, unchanged splits and exact final quota cutoff", () => {
  const pace = "1dfb217ba9948a4426ecaaab777fe10d11b6da4e98d49d85dbe99974dcea7f56";
  assert.deepEqual(recordedResult(extended.slice(0, SPRINT_ACTIONS), pace), {
    ticks: 7200, score: 5626, kills: 170, headshots: 164,
    headshotsPerWave: [10, 10, 12, 11, 14, 14, 14, 14, 14, 14, 14, 9, 14], shotsFired: 319, shotsHit: 184,
    sprintScore: 5626, qualified: true, hunts: 6, overtime: 0, endReason: "time-up",
  });
  assert.deepEqual(recordedResult(extended, pace), {
    ticks: 10800, score: 9924, kills: 253, headshots: 247,
    headshotsPerWave: [10, 10, 12, 11, 14, 14, 14, 14, 14, 14, 14, 9, 14, 14, 14, 14, 14, 14, 13], shotsFired: 463, shotsHit: 271,
    sprintScore: 5626, qualified: true, hunts: 9, overtime: 3, endReason: "time-up",
  });
  const actions = (extended as Control[]).map(unpackControl);
  assert.equal(replayAgentRun(738, actions.slice(0, -1)), null);
  assert.equal(replayAgentRun(738, [...actions, {}]), null);
});

test("a warm sprint continues exactly once and produces the full cold result without mutating its receipt", t => {
  const actions = (extended as Control[]).map(unpackControl);
  const expected = replayAgentRun(738, actions);
  assert.equal(expected?.score, 9924);
  const worlds = t.mock.method(Game.prototype, "installColliders");
  const run = createAgentReplay();
  const sprint = run(738, actions.slice(0, SPRINT_ACTIONS));
  assert.equal(sprint?.qualified, true);
  assert.equal(sprint.score, 5626);
  const saved = structuredClone(sprint);
  Object.freeze(sprint.headshotsPerWave);
  Object.freeze(sprint.pace);
  // Real requests unpack separate copies of the prefix.
  const result = run(738, structuredClone(actions));
  assert.deepEqual(result, expected);
  assert.deepEqual(sprint, saved);
  assert.notEqual(result?.pace, sprint.pace);
  assert.equal(worlds.mock.callCount(), 1);
  assert.deepEqual(run(738, actions), expected);
  assert.equal(worlds.mock.callCount(), 2);
});

test("changed controls or seed require a fresh simulation, even when caller-owned actions are reused", t => {
  const actions = (extended as Control[]).map(unpackControl);
  const worlds = t.mock.method(Game.prototype, "installColliders");
  const run = createAgentReplay();
  const sprint = actions.slice(0, SPRINT_ACTIONS);
  assert.equal(run(738, sprint)?.qualified, true);
  actions[0]!.fire = !actions[0]!.fire;
  const altered = run(738, actions);
  assert.equal(worlds.mock.callCount(), 2);
  assert.deepEqual(altered, replayAgentRun(738, actions));
  actions[0]!.fire = !actions[0]!.fire;
  worlds.mock.resetCalls();
  assert.equal(run(738, sprint)?.qualified, true);
  const reseeded = run(739, actions);
  assert.equal(worlds.mock.callCount(), 2);
  assert.deepEqual(reseeded, replayAgentRun(739, actions));
});

test("warm overtime checks the full turn budget and rejects incomplete recordings", () => {
  const actions = (extended as Control[]).map(unpackControl);
  const run = createAgentReplay();
  const sprint = actions.slice(0, SPRINT_ACTIONS);
  assert.equal(run(738, sprint)?.qualified, true);
  const impossible = structuredClone(actions);
  impossible[SPRINT_ACTIONS]!.lookYawDelta = 180;
  impossible[SPRINT_ACTIONS + 1]!.lookYawDelta = 180;
  assert.equal(run(738, impossible), null);
  assert.equal(run(738, sprint)?.qualified, true);
  assert.equal(run(738, actions.slice(0, -1)), null);
});

test("death can end a decision early, but the tape must end on exactly that decision", () => {
  const actions = Array.from({ length: 149 }, () => ({}));
  const expected = {
    ticks: 744, score: 0, kills: 0, headshots: 0, headshotsPerWave: [],
    shotsFired: 0, shotsHit: 0, endReason: "death", pace: Array(13).fill(0),
    sprintScore: 0, qualified: false, hunts: 0, overtime: 0,
  };
  assert.equal(Math.ceil(expected.ticks / AGENT_TICKS), actions.length);
  assert.deepEqual(replayAgentRun(4, actions), expected);
  assert.equal(replayAgentRun(4, actions.slice(1)), null);
  assert.equal(replayAgentRun(4, [...actions, {}]), null);
  assert.equal(replayAgentRun(733, actions), null);
  assert.deepEqual(replayAgentRun(4, actions), expected);
});

test("legal flicks replay, but one extra unit beyond the remaining turn allowance invalidates the run", () => {
  const actions = Array.from({ length: 149 }, () => ({ lookYawDelta: 0 }));
  actions[0]!.lookYawDelta = 180;
  actions[1]!.lookYawDelta = 65;
  assert.equal(replayAgentRun(4, actions)?.ticks, 744);
  actions[1]!.lookYawDelta += .0001;
  assert.equal(replayAgentRun(4, actions), null);
});

test("invalid seeds and empty or overlong tapes never start the simulation", () => {
  for (const seed of [0, -1, 2 ** 32, 1.5, Infinity, NaN]) assert.equal(replayAgentRun(seed, [{}]), null);
  assert.equal(replayAgentRun(738, []), null);
  assert.equal(replayAgentRun(738, Array.from({ length: MAX_ACTIONS + 1 }, () => ({}))), null);
});
