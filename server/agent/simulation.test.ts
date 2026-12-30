import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_TICKS, MAX_ACTIONS, type Control, packControl, unpackControl } from "../../apps/shared/agentRanked.js";
import { replayAgentRun } from "./simulation.js";
import recorded from "./fixtures/seed-738.json" with { type: "json" };

// Recorded in local Chromium in the installed Bazaar FPS. Only 12 Hz public
// controls are stored. No level state, hit claims, account or ticket data.
test("the complete two-minute browser input tape reproduces its actual FPS result", () => {
  const actions = (recorded as Control[]).map(unpackControl);
  assert.equal(actions.length, MAX_ACTIONS);
  assert.deepEqual(actions.map(packControl), recorded);
  const result = replayAgentRun(738, actions);
  assert.deepEqual(result, {
    ticks: 7200,
    score: 1642,
    kills: 78,
    headshots: 72,
    headshotsPerWave: [10, 10, 12, 6, 14, 14, 6],
    shotsFired: 122,
    shotsHit: 78,
    endReason: "time-up",
  });
  assert.equal(replayAgentRun(738, actions.slice(0, -1)), null);
});

test("death can end a decision early, but the tape must end on exactly that decision", () => {
  const actions = Array.from({ length: 244 }, () => ({}));
  const expected = {
    ticks: 1219, score: 0, kills: 0, headshots: 0, headshotsPerWave: [],
    shotsFired: 0, shotsHit: 0, endReason: "death",
  };
  assert.equal(Math.ceil(expected.ticks / AGENT_TICKS), actions.length);
  assert.deepEqual(replayAgentRun(4, actions), expected);
  assert.equal(replayAgentRun(4, actions.slice(1)), null);
  assert.equal(replayAgentRun(4, [...actions, {}]), null);
  assert.equal(replayAgentRun(733, actions), null);
  assert.deepEqual(replayAgentRun(4, actions), expected);
});

test("legal flicks replay, but one extra unit beyond the remaining turn allowance invalidates the run", () => {
  const actions = Array.from({ length: 244 }, () => ({ lookYawDelta: 0 }));
  actions[0]!.lookYawDelta = 180;
  actions[1]!.lookYawDelta = 65;
  assert.equal(replayAgentRun(4, actions)?.ticks, 1219);
  actions[1]!.lookYawDelta += .0001;
  assert.equal(replayAgentRun(4, actions), null);
});

test("invalid seeds and empty or overlong tapes never start the simulation", () => {
  for (const seed of [0, -1, 2 ** 32, 1.5, Infinity, NaN]) assert.equal(replayAgentRun(seed, [{}]), null);
  assert.equal(replayAgentRun(738, []), null);
  assert.equal(replayAgentRun(738, Array.from({ length: MAX_ACTIONS + 1 }, () => ({}))), null);
});
