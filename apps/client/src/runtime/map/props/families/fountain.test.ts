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

test("desktop grout is matte and pigment stays glazed in the same opaque tile texture", () => {
  const mobile = createGlazedFountainTileTexture().image.data;
  const desktop = createGlazedFountainTileTexture(true).image.data;
  assert.ok(desktop && mobile);
  let grout = 0;
  for (let i = 0; i < desktop.length; i += 4) {
    for (let c = 0; c < 3; ++c) assert.equal(desktop[i + c], mobile[i + c]);
    assert.equal(mobile[i + 3], 255);
    const roughness = desktop[i + 3]! / 255;
    if (roughness > 0.85) grout++;
    else assert.ok(roughness > 0.12 && roughness < 0.32);
  }
  assert.ok(grout > 500 && grout < desktop.length / 40);
});

test("only the inside of the desktop limestone lip catches spray, with identical profiles", () => {
  const mobile = createModularFountainStoneGeometry();
  const desktop = createModularFountainStoneGeometry(true);
  assert.equal(mobile.getAttribute("color").itemSize, 3);
  assert.deepEqual(desktop.getAttribute("position").array, mobile.getAttribute("position").array);
  const p = desktop.getAttribute("position");
  const c = desktop.getAttribute("color");
  let wet = 0;
  for (let i = 0; i < p.count; ++i) {
    if (p.getY(i) > 1.05 || Math.hypot(p.getX(i), p.getZ(i)) > 1.08) assert.equal(c.getW(i), 1);
    if (Math.abs(p.getY(i) - 0.394) < 0.0001) {
      assert.ok(c.getW(i) < 0.7 && c.getX(i) < mobile.getAttribute("color").getX(i));
      wet++;
    }
  }
  assert.equal(wet, 65);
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
