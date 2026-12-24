import { parseAnchorsSpec } from "../spec/parseMapSpec";
import { gardenCover } from "../world/gardenCover";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Group, Mesh, MeshStandardMaterial } from "three";
import type { RuntimeTraversalSurface } from "../spec/types";
import { buildDistricts, dressDistricts } from "./buildDistricts";
import { STREET_ATMOSPHERE } from "./buildStreetAtmosphere";

const surfaces = (JSON.parse(readFileSync(
  new URL("../../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8",
)) as { traversalSurfaces: RuntimeTraversalSurface[] }).traversalSurfaces;

test("all six dressed districts respect openings and clearance, including the tea ramp and stairs", () => {
  const plain = () => new MeshStandardMaterial();
  const root = new Group();
  buildDistricts(root, { std: plain, packed: plain }, plain());
  assert.equal(root.children.length, 6);
  const incursions = new Set<string>();
  for (const district of root.children) {
    assert.ok(district.children.length > 0 && district.children.length <= 6, district.name);
    for (const mesh of district.children) {
      assert.ok(mesh instanceof Mesh && mesh.userData.renderOnly, mesh.name);
      const p = mesh.geometry.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        assert.ok(Number.isFinite(x + y + z));
        if (y >= 3.85) continue;
        for (const surface of surfaces) {
          const { rect } = surface;
          const u = x - rect.x, v = z - rect.y;
          if (Math.min(u, v, rect.w - u, rect.h - v) <= 0.301) continue;
          const level = surface.kind === "flat" ? surface.elevationM :
            surface.startElevationM + (surface.endElevationM - surface.startElevationM)
              * (surface.axis === "x" ? u / rect.w : v / rect.h);
          if (y - level < 2.449) incursions.add(
            [district.name, mesh.name, surface.id, x.toFixed(1), y.toFixed(1), z.toFixed(1)].join(" "),
          );
        }
      }
    }
  }
  assert.deepEqual([...incursions], []);
});

test("the final combined dressing keeps supported awnings, overhead clearance and counter limits", () => {
  const data = dressDistricts(STREET_ATMOSPHERE);
  for (const a of data.awnings) assert.ok(a.frontZ - a.valanceM >= 2.45 - 1e-6, a.id);
  for (const span of data.spans) {
    const low = Math.min(span.a[2], span.b[2]) - span.dropM - span.sagM;
    assert.ok(low >= 4.2 - 1e-6, span.id);
  }
  for (const a of data.market!.wallArt) assert.ok(a.projectionM <= 0.3 || a.zTop - a.heightM >= 2.2, a.id);
  for (const l of data.market!.lanterns) assert.ok(l.bottomAboveFloorM >= 2.2, l.id);
  for (const g of data.market!.counterGoods) assert.ok(g.projectionM <= g.counterFrontM, g.id);
});

test("no mounted art passes through another panel, an awning ledger or an air conditioner", () => {
  const data = dressDistricts(STREET_ATMOSPHERE);
  type Fixture = { id: string; center: [number, number]; inward: [number, number]; widthM: number };
  function overlaps(a: Fixture, b: Fixture) {
    const axis = a.inward[0] ? 0 : 1;
    const tangent = axis === 0 ? 1 : 0;
    return a.inward[axis] === b.inward[axis]
      && Math.abs(a.center[axis] - b.center[axis]) < 0.15
      && Math.abs(a.center[tangent] - b.center[tangent]) < (a.widthM + b.widthM) / 2 + 0.02;
  }
  const art = data.market!.wallArt;
  for (const a of art) {
    const bottom = a.zTop - a.heightM - 0.08;
    for (const b of art) {
      if (a.id >= b.id || !overlaps(a, b)) continue;
      assert.ok(bottom > b.zTop || b.zTop - b.heightM - 0.08 > a.zTop, a.id + " crosses " + b.id);
    }
    for (const b of data.awnings) {
      if (overlaps(a, b)) assert.ok(b.topZ < bottom || b.topZ > a.zTop + 0.08, a.id + " crosses " + b.id);
    }
    for (const unit of data.wallKit) {
      if (unit.kind !== "ac_split" || !unit.center || !unit.inward) continue;
      if (overlaps(a, { ...unit, center: unit.center, inward: unit.inward, widthM: 0.9 })) {
        assert.ok(a.zTop < unit.z - 0.03 || bottom > unit.z + 0.54, a.id + " crosses " + unit.id);
      }
    }
  }
});

test("Garden Circuit keeps walking space clear around the five cover pieces and through all ten gates", () => {
  const plain = () => new MeshStandardMaterial();
  const root = new Group();
  buildDistricts(root, { std: plain, packed: plain }, plain(), "circuit");
  assert.equal(root.children.length, 3);
  const anchors = parseAnchorsSpec(JSON.parse(readFileSync(
    new URL("../../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8",
  )));
  const cover = gardenCover(anchors).filter(c => c.min.y < 2.45);
  const issues = new Set<string>();
  for (const group of root.children) {
    assert.ok(group.children.length > 0 && group.children.length <= 6);
    for (const mesh of group.children) {
      assert.ok(mesh instanceof Mesh);
      const p = mesh.geometry.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        assert.ok(Number.isFinite(x + y + z));
        if (y >= 2.45) continue;
        if (cover.some(c => x >= c.min.x - 0.12 && x <= c.max.x + 0.12 && z >= c.min.z - 0.12 && z <= c.max.z + 0.12)) continue;
        if (surfaces.some(({rect:r}) => Math.min(x-r.x, r.x+r.w-x, z-r.y, r.y+r.h-z) > 0.301)) {
          issues.add([group.name, mesh.name, x.toFixed(2), y.toFixed(2), z.toFixed(2)].join(" "));
        }
      }
    }
  }
  assert.deepEqual([...issues].slice(0, 10), []);
});
