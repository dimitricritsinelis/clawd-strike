import assert from "node:assert/strict";
import test from "node:test";
import { CALLSIGNS, RaiderCallsigns } from "./RaiderCallsigns";

test("each 12-wave cycle uses all 120 callsigns once, including across reshuffles", () => {
  assert.equal(CALLSIGNS.length, 120);
  assert.equal(new Set(CALLSIGNS).size, 120);
  for (let seed = 1; seed <= 100; seed++) {
    const rotation = new RaiderCallsigns(seed);
    let last: readonly string[] = [];
    for (let cycle = 0; cycle < 4; cycle++) {
      const used = new Set<string>();
      for (let wave = 0; wave < 12; wave++) {
        const names = rotation.nextWave(10);
        assert.equal(names.length, 10);
        for (const name of names) {
          assert.ok(!last.includes(name));
          assert.ok(!used.has(name));
          used.add(name);
        }
        last = names;
      }
      assert.deepEqual(used, new Set(CALLSIGNS));
    }
  }
});

test("the label seed controls the order independently of the map seed", () => {
  const a = new RaiderCallsigns(12).nextWave(10);
  assert.deepEqual(a, new RaiderCallsigns(12).nextWave(10));
  assert.notDeepEqual(a, new RaiderCallsigns(13).nextWave(10));
});
