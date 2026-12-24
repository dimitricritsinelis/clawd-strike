import assert from "node:assert/strict";
import test from "node:test";
import { MeshStandardMaterial, Vector3 } from "three";
import type { FloorMaterialLibrary } from "../../render/materials/FloorMaterialLibrary";
import { buildArrivalPaving, buildCourtPaving, buildGardenPaving } from "./courtPaving";

test("court paving fits between the splash collar and contact shadow with no folded bevels", () => {
  const floors = {
    createStandardMaterial: () => new MeshStandardMaterial(),
  } as unknown as FloorMaterialLibrary;
  assert.equal(buildCourtPaving(null, floors, "1k"), null);
  const paving = buildCourtPaving({
    mapId: "court",
    anchors: [{
      id: "LMK_FOUNTAIN_01", type: "landmark", zone: "FOUNTAIN_COURT",
      pos: { x: 24.5, y: 43.5, z: 0 }, widthM: 3,
    }],
  }, floors, "2k")!;
  assert.deepEqual(paving.position.toArray(), [24.5, 0, 43.5]);
  const { geometry } = paving;
  geometry.computeBoundingBox();
  assert.ok(geometry.boundingBox!.min.y > 0.005 && geometry.boundingBox!.max.y < 0.012);
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex()!;
  const point = (i: number) => new Vector3().fromBufferAttribute(position, index.getX(i));
  let apron = 0;
  let hall = 0;
  let west = 0;
  let east = 0;
  for (let i = 0; i < index.count; i += 3) {
    const a = point(i);
    const projected = point(i + 1).sub(a).cross(point(i + 2).sub(a)).y / 2;
    assert.ok(projected > 0, `folded or degenerate face at triangle ${i / 3}`);
    if (Math.hypot(a.x, a.z) <= 3.501) apron += projected;
    else if (a.x > 0) east += projected;
    else if (a.z < -2) west += projected;
    else hall += projected;
  }
  // A 64-sided ring underlaps the basin by 4 cm and extends 2 m past it.
  const expected = 32 * Math.sin(Math.PI / 32) * (3.5 ** 2 - 1.46 ** 2);
  assert.ok(Math.abs(apron - expected) < 0.0001);
  // The 9 cm parabolic bow adds 6 cm on average to each sill's depth.
  assert.ok(Math.abs(hall - 4.62 * (0.68 + 0.06)) < 0.01);
  assert.ok(Math.abs(west - 5 * (0.76 + 0.06)) < 0.01);
  assert.ok(Math.abs(east - 5 * (0.57 + 0.06)) < 0.01);
});

test("the forecourts and garden aprons have closed borders and no folded or raised faces", () => {
  const floors = { createStandardMaterial: () => new MeshStandardMaterial() } as unknown as FloorMaterialLibrary;
  const [south, north] = buildArrivalPaving(floors, "2k", 0);
  assert.ok(south && north);
  const area = (mesh: typeof south) => {
    const g = mesh.geometry;
    const index = g.getIndex()!;
    const p = g.getAttribute("position");
    const vertex = (j: number) => new Vector3().fromBufferAttribute(p, index.getX(j));
    let sum = 0;
    for (let i = 0; i < index.count; i += 3) {
      const a = vertex(i);
      assert.ok(a.y >= 0.006 && a.y <= 0.01);
      const triangle = vertex(i + 1).sub(a).cross(vertex(i + 2).sub(a)).y / 2;
      assert.ok(triangle > 0, `${mesh.name} triangle ${i/3}`);
      sum += triangle;
    }
    return sum;
  };
  assert.ok(Math.abs(area(south) - (18 * 0.59 + 0.186) * (14 * 0.59 + 0.186)) < 0.001);
  const octagon = 8 * Math.tan(Math.PI / 8) * (4.989 ** 2 - 1.61 ** 2);
  assert.ok(Math.abs(area(north) - octagon) < 0.001);
  const [bath, palm, dye] = buildGardenPaving({ mapId: "bazaar-map", anchors: [
    { id: "COVER_BATH_BASIN", widthM: 3 }, { id: "COVER_PALM_BED", widthM: 3.5 }, { id: "COVER_DYE_VATS", widthM: 3 },
  ].map(a => ({ ...a, zone: "test", type: "cover_cluster", pos: { x: 0, y: 0, z: 0 } })) }, floors, "2k");
  assert.ok(bath && palm && dye);
  assert.ok(Math.abs(area(bath) - 8 * Math.tan(Math.PI / 8) * (2.4 ** 2 - 1.474 ** 2)) < 0.001);
  const apron = (w: number, d: number) => (w + 0.986) * (d + 0.986) - (w - 0.052) * (d - 0.052);
  assert.ok(Math.abs(area(palm) - apron(3.5, 8)) < 0.001);
  assert.ok(Math.abs(area(dye) - apron(3, 4)) < 0.001);
});
