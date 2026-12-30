import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Matrix4 } from "three";
import { BUFF_TYPES } from "../buffs/BuffTypes";
import { closestPass, footingAt, makeWorldSound, PICKUP_ACCENT, WORLD_SOUND_RATE, type ImpactMaterial } from "./worldSounds";

test("footfall texture follows the installed paving and stair treads", () => {
  const map = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
  assert.equal(footingAt(map, { x: 28, z: 7 }), "limestone");
  assert.equal(footingAt(map, { x: 6, z: 35 }), "sandstone");
  assert.equal(footingAt(map, { x: 16, z: 70 }), "stairs");
});

test("a flyby needs to reach the listener and passes on the actual side of the ray", () => {
  const listener = { x: 0, y: .4, z: 0 };
  const pass = (x: number, rangeM: number, yaw = 0) => closestPass({
    origin: { x, y: 2, z: -10 }, direction: { x: 0, y: 0, z: 1 }, rangeM,
  }, listener, 1.6, new Matrix4().makeRotationY(yaw).elements);
  assert.equal(pass(.4, 9.95), undefined, "stopped by cover");
  assert.equal(pass(2, 15), undefined, "wide miss");
  assert.equal(pass(.4, 15)?.pan, 1);
  assert.equal(pass(.4, 15, Math.PI)?.pan, -1);
  assert.equal(pass(-.9, 15)?.distanceM, .9);
});

test("generated transients are distinct, bounded and decay to silence", () => {
  const energies = new Set<number>();
  const kinds = ["limestone", "sandstone", "stairs", "pass", "metal", "stone", "water", "wood",
    "brass", "plaster", "ceramic", "glass", "soft", "vest", "head"] as const;
  for (const kind of kinds) {
    const data = makeWorldSound(kind);
    assert.ok(data.length <= WORLD_SOUND_RATE * .28);
    assert.equal(Math.abs(data[data.length - 1]!), 0);
    const peak = data.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
    assert.ok(peak > .1 && peak <= 1);
    energies.add(data.reduce((sum, a) => sum + a * a, 0));
  }
  assert.equal(energies.size, kinds.length);
});

test("hard impacts share the stone mix level, with distinct tails and much quieter cloth", () => {
  const energy = (kind: ImpactMaterial, after = 0) =>
    makeWorldSound(kind).subarray(after * WORLD_SOUND_RATE).reduce((sum, v) => sum + v * v, 0);
  const stone = energy("stone");
  for (const kind of ["metal", "wood", "brass", "ceramic", "glass", "plaster"] as const) {
    const relative = energy(kind) / stone;
    assert.ok(relative > .6 && relative < 1.5, kind);
  }
  assert.ok(energy("soft") < stone / 3);
  assert.ok(energy("brass", .05) > 2 * energy("metal", .05), "hollow brass resonance");
  assert.ok(energy("plaster", .05) > 2 * energy("stone", .05), "loose plaster falling away");
  assert.ok(energy("glass", .1) > 5 * energy("ceramic", .1), "late glass fragments");
});

test("every pickup has one of four short family accents and keeps the shared electrical tail", () => {
  const families = new Set(BUFF_TYPES.map(type => PICKUP_ACCENT[type]));
  assert.equal(families.size, 4);
  assert.equal(PICKUP_ACCENT.health_boost, PICKUP_ACCENT.god_mode);
  assert.equal(PICKUP_ACCENT.vampire, PICKUP_ACCENT.berserker);
  for (const rate of [44100, 48000]) {
    for (const family of families) {
      const data = makeWorldSound(family, rate);
      assert.ok(data.length < rate);
      assert.ok(data.some(sample => Math.abs(sample) > .2));
      assert.equal(Math.abs(data.at(-1)!), 0);
    }
  }
});

test("the lightning return stroke and the heartbeat land on their visual beats", () => {
  const energy = (data: Float32Array, at: number) => {
    const start = Math.round(at * WORLD_SOUND_RATE);
    return data.subarray(start, start + .04 * WORLD_SOUND_RATE).reduce((sum, v) => sum + v * v, 0);
  };
  const shock = makeWorldSound("shock");
  assert.ok(energy(shock, .11) > energy(shock, .05) * 2);
  const siphon = makeWorldSound("siphon");
  assert.ok(energy(siphon, .33) > energy(siphon, .23) * 2);
  for (const kind of ["shock", "siphon", "shield", "break", "god", "oneTap", "extend", "blast"] as const) {
    const data = makeWorldSound(kind);
    assert.ok(data.length <= WORLD_SOUND_RATE * .6);
    assert.ok(data.every(sample => Math.abs(sample) < 1));
    assert.equal(Math.abs(data.at(-1)!), 0);
  }
});
