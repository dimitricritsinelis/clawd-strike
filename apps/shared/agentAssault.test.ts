import assert from "node:assert/strict";
import test from "node:test";
import { ASSAULT_DURATION_S, getAssaultStage, getHitDirection } from "./agentAssault.js";

test("assault escalates at the first of elapsed time and kills, never twice", () => {
  assert.equal(ASSAULT_DURATION_S, 120);
  for (const [kills, time, tier] of [[10,30,2], [20,60,3], [32,85,4], [44,105,5]] as const) {
    assert.equal(getAssaultStage(kills - 1, time - 0.01), tier - 1);
    assert.equal(getAssaultStage(kills, 0), tier);
    assert.equal(getAssaultStage(0, time), tier);
    assert.equal(getAssaultStage(kills, time), tier);
  }
  assert.equal(getAssaultStage(100, 120), 5);
});

test("hit sectors follow the on-screen arc across rotation and the rear seam", () => {
  const directions = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"];
  for (let i = -16; i < 16; i++) {
    assert.equal(getHitDirection(i * Math.PI / 4 + .05), directions[(i + 16) % 8]);
  }
});
