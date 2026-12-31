import assert from "node:assert/strict";
import test from "node:test";
import { Scene } from "three";
import { getWaveEnemyCount } from "../../../../shared/highScore";
import { DESKTOP_AGENT_GAMEPLAY_TUNING } from "../tuning/gameplayTuning";
import { EnemyManager } from "./EnemyManager";
import { CALLSIGNS, RaiderCallsigns } from "./RaiderCallsigns";

test("a managed course reproduces all initial and reserve appearances across retries and fresh games", () => {
  const scene = new Scene();
  const manager = () => new EnemyManager(scene, DESKTOP_AGENT_GAMEPLAY_TUNING, true);
  const names = (game: EnemyManager, seed: number) => {
    game.setAgentSeed(seed);
    const roster = game["callsigns"];
    const result = [...roster.nextWave(10)];
    for (let i = 0; i < 240; i++) result.push(roster.nextReserve(result.slice(-10)));
    return result;
  };
  const pooled = manager();
  const baseline = names(pooled, 738);
  assert.deepEqual(names(pooled, 738), baseline);
  assert.deepEqual(names(manager(), 738), baseline);
  assert.notDeepEqual(names(pooled, 739), baseline);
  assert.deepEqual(names(pooled, 738), baseline);
});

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

test("variable waves can refill the callsign pool mid-wave without missing or repeating a name", () => {
  const known = new Set<string>(CALLSIGNS);
  for (let seed = 1; seed <= 12; seed++) {
    const rotation = new RaiderCallsigns(seed);
    let previous: readonly string[] = [];
    for (let wave = 1; wave <= 64; wave++) {
      const size = getWaveEnemyCount(wave);
      const names = rotation.nextWave(size);
      assert.equal(names.length, size);
      assert.equal(new Set(names).size, size);
      assert.ok(names.every(name => known.has(name) && !previous.includes(name)));
      previous = names;
    }
  }
});

test("the label seed controls the order independently of the map seed", () => {
  const a = new RaiderCallsigns(12).nextWave(10);
  assert.deepEqual(a, new RaiderCallsigns(12).nextWave(10));
  assert.notDeepEqual(a, new RaiderCallsigns(13).nextWave(10));
});
