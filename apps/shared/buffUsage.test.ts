import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSharedChampionRunSummary } from "./highScore.js";
import { BUFF_TYPES, parseBuffUsage } from "./buffUsage.js";

const totals = { activations: 1, refreshes: 0, activeMs: 1000, longestMs: 1000, kills: 1 };
const usage = {
  maxStack: 1, fivePlusMs: 0, longestFivePlusMs: 0, fivePlusKills: 0, fivePlusBerserkerMs: 0, bonusOrbs: 0,
  byType: { berserker: totals },
};

test("private usage is optional, bounded and independent of score validation", () => {
  const base = { survivalTimeS: 1, kills: 1 };
  const clean = normalizeSharedChampionRunSummary(base);
  assert.ok(clean && !("buffUsage" in clean));
  for (const buffUsage of [
    null, [], { ...usage, maxStack: 13 }, { ...usage, maxStack: 2 },
    { ...usage, fivePlusKills: 1 }, { ...usage, fivePlusMs: 1 },
    { ...usage, fivePlusBerserkerMs: 1 }, { ...usage, bonusOrbs: 2 }, { ...usage, byType: { unknown: totals } },
    ...[{ activeMs: 1051 }, { longestMs: 1001 }, { activations: -1 }, { kills: 2 },
      { refreshes: 2.5 }, { activeMs: Infinity }].map(overrides => ({
      ...usage, byType: { berserker: { ...totals, ...overrides } },
    })),
  ]) assert.deepEqual(normalizeSharedChampionRunSummary({ ...base, buffUsage }), clean);
  assert.deepEqual(normalizeSharedChampionRunSummary({
    ...base, buffUsage: { ...usage, raw: "discard", byType: { berserker: { ...totals, events: ["discard"] } } },
  })?.buffUsage, usage);
});

test("the largest stack fits in a small bounded payload without event history", () => {
  const full = { ...usage, maxStack: BUFF_TYPES.length, fivePlusMs: 1000, longestFivePlusMs: 1000,
    byType: Object.fromEntries(BUFF_TYPES.map(type => [type, totals])),
  };
  assert.deepEqual(parseBuffUsage(full), full);
  assert.ok(JSON.stringify(full).length < 1600);
});
