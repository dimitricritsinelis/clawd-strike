import assert from "node:assert/strict";
import test from "node:test";
import { WorldColliders, type RuntimeColliderAabb, type WorldColliderEntry } from "./WorldColliders";

const boundary = { x: -20, y: 0, w: 96, h: 92 };

function box(id: string, x: number, z: number, w = .5, h = .5): RuntimeColliderAabb {
  return { id, kind: "wall", min: { x, y: 0, z }, max: { x: x + w, y: 4, z: z + h } };
}

function bounds(minX: number, minZ: number, maxX = minX, maxZ = minZ) {
  return { minX, minY: 0, minZ, maxX, maxY: 2, maxZ };
}

test("candidate order follows first occupied row, cell, then insertion, even across zero and long rays", () => {
  const source = [
    box("right", 6, 2), box("early", -6, -5), box("bridge", -4, -4, 8, 8),
    box("z-edge", -1, -5, 2, 1), box("left", -8, 2), box("nested", -3, -3),
    ...Array.from({ length: 12 }, (_, i) => box("far" + i, 50 + i, 10)),
  ];
  const world = new WorldColliders(source, boundary);
  const out: WorldColliderEntry[] = [];
  const check = (query: ReturnType<typeof bounds>, ids: string[]) => {
    assert.equal(world.queryCandidates(query, out), ids.length);
    assert.deepEqual(out.map(c => c.id), ids);
  };
  check(bounds(-100, -100, 10, 6), ["early", "z-edge", "bridge", "nested", "left", "right"]);
  check(bounds(-4, -4), ["bridge", "z-edge", "nested"]);
  check(bounds(4, 4), ["bridge"]);
  check(bounds(9, 0), []);
  check(bounds(-100, -100, -80, -80), []);
  check(bounds(-4, 0, 4, 0), ["bridge", "right"]);
  check(bounds(100, 0, 200, 1), []);
  check(bounds(-4, -4, 6, 6), ["bridge", "z-edge", "nested", "right"]);
});

test("tiny and empty worlds still return the entire source in order and truncate the reused buffer", () => {
  const source = Array.from({ length: 16 }, (_, i) => box(String(i), i, i));
  const out: WorldColliderEntry[] = [];
  assert.equal(new WorldColliders(source, boundary).queryCandidates(bounds(100, 500), out), 16);
  assert.deepEqual(out.map(c => c.id), source.map(c => c.id));
  assert.equal(new WorldColliders([], boundary).queryCandidates(bounds(0, 0), out), 0);
  assert.equal(out.length, 0);
});
