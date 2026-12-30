import assert from "node:assert/strict";
import test from "node:test";
import { closingPlan, experiment, openingPlan, personalResult, signature } from "./training";

test("links allow only bounded starting preferences, ignoring arbitrary code, paths, identity or score fields", () => {
  assert.deepEqual(openingPlan(new URLSearchParams("evasion=.84&precision=0.2&loot=1&score=3&key=abc")), {
    tactic: "Hunt pickups", style: { loot: 1, evasion: .84, precision: .2 },
  });
  assert.equal(openingPlan(new URLSearchParams("evasion=2&precision=-1&loot=1e-10&policy=script&turnRate=NaN")), undefined);
});

test("a verified parent can anchor a full budget of distinct bounded interventions", () => {
  const best = { tactic: "first", score: 420, style: { loot: .8 } };
  const tried = new Set<string>();
  for (let attempt = 1; attempt <= 15; attempt++) {
    const test = experiment(best, "loot", tried);
    assert.equal(tried.has(signature(test.style)), false);
    assert.ok(Object.values(test.style).every(v => v >= 0 && v <= 1));
    tried.add(signature(test.style));
  }
});

test("the result distinguishes a new personal best, first score, tie and deficit", () => {
  assert.equal(personalResult(120, null), "First verified run");
  assert.equal(personalResult(120, 120), "Matched your personal best");
  assert.equal(personalResult(120, 115), "New personal best · +5");
  assert.equal(personalResult(120, 125), "5 below your best of 125");
});

test("losing trials narrow the search and the closing run restores the best verified settings", () => {
  const best = { score: 1857, style: { precision: .5 }, tactic: "Hold steady" };
  const tried = new Set(["", signature(best.style)]);
  assert.equal(experiment(best, "precision", tried, 0).style.precision, .8);
  assert.equal(experiment(best, "precision", tried, 2).style.precision, .6);
  assert.equal(closingPlan(best, 0), undefined);
  assert.equal(closingPlan(undefined, 2), undefined);
  assert.deepEqual(closingPlan(best, 3)?.style, best.style);
});
