import assert from "node:assert/strict";
import test from "node:test";
import { Mesh, Raycaster, Vector3 } from "three";
import {
  createFountainDetailGeometry,
  createFountainWaterGeometry,
  createModularFountainStoneGeometry,
  createModularFountainTileGeometry,
} from "./fountain";
import { FOUNTAIN_SURFACE_Y, createGlazedFountainTileTexture } from "./fountainMaterials";

test("water meets both basin walls and covers the submerged tile", () => {
  const water = new Mesh(createFountainWaterGeometry());
  const floor = new Mesh(createModularFountainTileGeometry());
  const walls = [new Mesh(createModularFountainStoneGeometry()), new Mesh(createFountainDetailGeometry())];
  const ray = new Raycaster();
  const down = new Vector3(0, -1, 0);
  // Check the facet centres as well as the corners. A gap here makes a pale
  // outline at the waterline and exposes a strip of unshaded ceramic.
  for (const [surface, start] of [[FOUNTAIN_SURFACE_Y, 0.51], [0.99, 0.22]] as const) {
    for (let i = 0; i < 16; ++i) {
      const angle = i * Math.PI / 8 + 0.04;
      const direction = new Vector3(Math.sin(angle), 0, Math.cos(angle));
      const origin = direction.clone().multiplyScalar(start);
      origin.y = surface;
      ray.set(origin, direction);
      const wall = ray.intersectObjects(walls)[0];
      assert.ok(wall, `open basin wall at ${surface} m`);
      for (const distance of [0, wall.distance - 0.001]) {
        ray.set(origin.clone().addScaledVector(direction, distance).setY(surface + 0.01), down);
        assert.ok(ray.intersectObject(water).length, `dry edge at ${surface} m`);
        assert.ok(ray.intersectObject(floor).length, `unlined basin at ${surface} m`);
      }
    }
  }
});

test("ceramic detail is mipmapped for the approach and filtered at grazing angles", () => {
  const tile = createGlazedFountainTileTexture();
  assert.ok(tile.generateMipmaps);
  assert.ok(tile.anisotropy > 1);
});

test("the actual rim stays over the ceramic and the turned dish has eight evenly cut flutes", () => {
  const stone = createModularFountainStoneGeometry().getAttribute("position");
  const tiles = createModularFountainTileGeometry();
  const facing = tiles.getAttribute("position");
  const rim = new Set<string>();
  let outside = 0;
  let repeats = 0;
  const flutes = new Set<string>();
  for (let i = 0; i < stone.count; i++) {
    const x = stone.getX(i), z = stone.getZ(i);
    const y = stone.getY(i);
    const r = Math.hypot(x, z);
    if (Math.abs(y - 0.38) < 0.0001) {
      rim.add([Math.round(10000 * x), Math.round(10000 * z)].join(","));
      assert.ok(Math.abs(r - 1.1) < 0.0001);
    }
    if (Math.abs(y - 0.93) < 0.0001 && r < 0.46) {
      const phase = Math.atan2(x, z) * 8 / Math.PI;
      assert.ok(Math.abs(phase - Math.round(phase)) < 0.0001);
      flutes.add(String(Math.round(phase)));
    }
  }
  for (let i = 0; i < facing.count; i++) {
    const r = Math.hypot(facing.getX(i), facing.getZ(i));
    if (r <= 0.9) continue;
    outside = Math.max(outside, r);
    repeats = Math.max(repeats, tiles.getAttribute("uv").getX(i));
  }
  assert.equal(rim.size, 64);
  assert.equal(flutes.size, 8);
  assert.ok(outside > 0.985 && outside < 1.019, "the frieze must clear the backing and sit behind the lip");
  assert.equal(repeats, 40, "fit whole star motifs around the closed seam");
});
