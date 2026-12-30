import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Group, Mesh, MeshStandardMaterial } from "three";
import type { RuntimeTraversalSurface } from "../spec/types";
import { Batches, STREET_ATMOSPHERE } from "./buildStreetAtmosphere";
import { bakeBazaarLight } from "./bazaarLight";
import { buildCourtShade } from "./courtShade";
import { buildFountainCourt, dressCourt } from "./fountainCourt";

const surfaces = (JSON.parse(readFileSync(
  new URL("../../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8",
)) as { traversalSurfaces: RuntimeTraversalSurface[] }).traversalSurfaces;

test("court visibility admits light in the open and attenuates it under overhangs", () => {
  const group = new Group();
  const batches = new Batches();
  buildFountainCourt(batches);
  batches.build(group, { courtStone: new MeshStandardMaterial(), courtWood: new MeshStandardMaterial() },
    new Set(["courtWood", "courtStone"]));
  const sky = bakeBazaarLight(surfaces, group);
  const { width, height, depth, data } = sky.image;
  assert.ok(data instanceof Uint8Array);
  const sample = (x: number, y: number, z: number) => data[2 * (
    Math.floor(y * depth / 12) * width * height
    + Math.floor((z + 2) * height / 96) * width + Math.floor((x + 22) * width / 100)
  )]!;
  const open = sample(28, 1, 40);
  assert.ok(open > 240);
  assert.ok(sample(-9, 1, 63) > 225, "Palm Court receives sky west of the original map");
  assert.ok(sample(66, 1, 30) > 225, "Indigo Yard receives sky east of the original map");
  assert.ok(sample(22, 3, 47) < open * 0.5);
  assert.ok(sample(19.5, 3, 38) < open * 0.8);
  assert.equal(sample(17, 1, 44), 0);
  sky.dispose();
});

test("the sail clears overhead spans and court relief stays out of the playable lanes", () => {
  const root = new Group();
  const plain = () => new MeshStandardMaterial();
  const batches = new Batches();
  buildFountainCourt(batches);
  batches.build(root, {
    courtStone: plain(), courtWood: plain(), courtMetal: plain(), courtGlaze: plain(), courtLeaves: plain(),
  }, new Set());
  assert.equal(root.children.length, 5, "batch architecture by finish");
  for (const node of root.children) {
    assert.ok(node instanceof Mesh && node.userData.renderOnly);
    const positions = node.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
      assert.ok(Number.isFinite(x + y + z));
      if (y >= 2.45) continue;
      for (const { rect } of surfaces) {
        const depth = Math.min(x - rect.x, rect.x + rect.w - x, z - rect.y, rect.y + rect.h - z);
        assert.ok(depth <= 0.301, `${node.name} projects ${depth} m at ${x},${y},${z}`);
      }
    }
  }

  const shade = new Batches();
  buildCourtShade(shade);
  const canopy = new Group();
  shade.build(canopy, { cloth: plain(), iron: plain(), cable: plain() }, new Set(["cloth"]));
  assert.equal(canopy.children.length, 3);
  for (const mesh of canopy.children) {
    assert.ok(mesh instanceof Mesh);
    mesh.geometry.computeBoundingBox();
    assert.ok(mesh.geometry.boundingBox!.min.y >= 4.2);
  }
});

test("installed market still meets the wall, counter and awning limits after the court pass", () => {
  const district = dressCourt(STREET_ATMOSPHERE);
  for (const a of district.awnings) assert.ok(a.frontZ - a.valanceM >= 2.45 - 1e-6, a.id);
  for (const a of district.market!.wallArt) assert.ok(a.projectionM <= 0.3 || a.zTop - a.heightM >= 2.2, a.id);
  for (const a of district.market!.counterGoods) assert.ok(a.projectionM <= a.counterFrontM, a.id);
  for (const l of district.market!.lanterns) assert.ok(l.bottomAboveFloorM >= 2.2, l.id);
  assert.ok(STREET_ATMOSPHERE.rooftop.some(r => r.id.includes("F_W_HALL")));
  assert.ok(!district.rooftop.some(r => r.id.includes("F_W_HALL")));
});

test("reflected sunlight depends on the overhead cover, sun direction and receiver height", () => {
  const floor: RuntimeTraversalSurface = {
    id: "test-floor", zoneId: "TEST", kind: "flat", elevationM: 0, rect: { x: 20, y: 30, w: 20, h: 20 },
  };
  const noon = bakeBazaarLight([floor], undefined, { x: 0, y: 1, z: 0 });
  const late = bakeBazaarLight([floor], undefined, { x: 1, y: 1, z: 0 });
  const sample = (texture: typeof noon, x: number, y: number) => {
    const { data, height, width } = texture.image;
    assert.ok(data instanceof Uint8Array);
    return data[2 * (3 * y * width * height + 126 * width + 3 * (x + 22)) + 1]!;
  };
  assert.ok(sample(noon, 35, 1) > 220);
  assert.equal(sample(late, 35, 1), 0);
  assert.ok(sample(noon, 35, 8) < sample(noon, 35, 1) / 3);
  noon.dispose();
  late.dispose();
});

test("street wear follows wall edges and leaves an open junction clean", () => {
  const plan = bakeBazaarLight([20, 30].map(x => ({
    id: "bay-" + x, zoneId: "street", kind: "flat", elevationM: 0, rect: { x, y: 30, w: 10, h: 10 },
  })));
  const { data, width, height, depth } = plan.image;
  assert.ok(data instanceof Uint8Array);
  const distance = (x: number) => data[2 * ((depth - 1) * height * width + 111 * width + Math.round((x + 22) * 3))]!;
  assert.equal(distance(19), 0);
  assert.ok(distance(20) > 0 && distance(20) < distance(21));
  assert.ok(distance(21) < distance(24));
  assert.equal(distance(30), distance(24));
  plan.dispose();
});
