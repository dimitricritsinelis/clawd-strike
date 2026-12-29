import assert from "node:assert/strict";
import test from "node:test";
import { AdditiveBlending, FrontSide, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from "three";
import { BulletDecalSurfaces, createDecalSurfaceHit } from "../../effects/BulletDecalSurfaces";
import { PLAYER_EYE_HEIGHT_M } from "../../sim/PlayerController";
import { Batches } from "./buildStreetAtmosphere";
import { buildEastQuarter } from "./eastQuarter";
import { buildSoukSunlight, SOUK_ROOF } from "./soukSunlight";

test("Souk light projects the slats along the sun, staying above combat and inside the hall", () => {
  const sun = { x: 24, y: 65, z: -73 };
  const { geometry, material } = buildSoukSunlight(sun);
  const p = geometry.getAttribute("position");
  const local = geometry.getAttribute("localPoint");
  const top = SOUK_ROOF.y + SOUK_ROOF.rise;
  const banks = new Set<number>();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const jumpEye = PLAYER_EYE_HEIGHT_M + 6.35 ** 2 / (2 * 20);
    assert.ok(x > 41 && x < 53 && z > 38 && z < 48 && y > jumpEye + 0.2 && y < top + 1e-5);
    const roofX = x + (top - y) * sun.x / sun.y;
    const roofZ = z + (top - y) * sun.z / sun.y;
    const offset = roofX - SOUK_ROOF.x;
    banks.add(Math.sign(offset));
    assert.ok(Math.abs(offset) > 1.8 && Math.abs(offset) < 5.6);
    assert.ok(Math.abs(roofZ - SOUK_ROOF.z + 2 * SOUK_ROOF.pitch - local.getZ(i)) < 1e-5);
    assert.ok(Math.abs(roofZ - SOUK_ROOF.z) < 3);
  }
  assert.equal(banks.size, 2);
  assert.equal(material.uniforms.frequency!.value, 2 * Math.PI / SOUK_ROOF.pitch);
});

test("neither visibility rays nor bullet impacts register the light volumes", () => {
  const light = buildSoukSunlight({ x: 24, y: 65, z: -73 });
  const surfaces = new BulletDecalSurfaces([light]);
  assert.equal(surfaces.entryCount, 0);
  const up = new Vector3(0, 1, 0);
  for (const x of [43, 49.5]) {
    const eye = new Vector3(x, PLAYER_EYE_HEIGHT_M, 43);
    const ray = new Raycaster(eye, up);
    assert.ok(ray.intersectObject(new Mesh(light.geometry, light.material)).length > 0);
    assert.equal(ray.intersectObject(light).length, 0);
    assert.equal(surfaces.raycast(eye, up, 0, 10, createDecalSurfaceHit()), false);
  }
});

test("both banks share one depth-tested transparent batch with no shadow or depth writes", () => {
  const mesh = buildSoukSunlight({ x: 24, y: 65, z: -73 });
  assert.ok(mesh.userData.renderOnly && !mesh.castShadow && !mesh.receiveShadow);
  assert.equal(mesh.geometry.groups.length, 0);
  assert.equal(mesh.geometry.index?.count, 24 * 3);
  assert.equal(mesh.material.side, FrontSide);
  assert.equal(mesh.material.blending, AdditiveBlending);
  assert.ok(mesh.material.transparent && mesh.material.depthTest && !mesh.material.depthWrite);
});

test("each shaft passes through a real gap between the Souk timbers", () => {
  const batches = new Batches();
  buildEastQuarter(batches);
  const group = new Group();
  const m = new MeshStandardMaterial();
  batches.build(group, { courtWood: m, courtMetal: m, courtGlaze: m, courtStone: m }, new Set());
  const sun = new Vector3(24, 65, -73).normalize();
  const p = buildSoukSunlight(sun).geometry.getAttribute("position");
  const { x, y, z, rise, pitch } = SOUK_ROOF;
  for (const side of [-1, 1]) {
    const corners = Array.from({ length: p.count }, (_, i) => new Vector3().fromBufferAttribute(p, i))
      .filter(v => v.y > 6 && Math.sign(v.x - x) === side);
    const center = corners.reduce((a, b) => a.add(b), new Vector3()).divideScalar(corners.length);
    const cast = (dx: number, dz: number) => {
      const origin = new Vector3(center.x + dx, y + rise, z + dz);
      origin.addScaledVector(sun, (2.5 - origin.y) / sun.y);
      return new Raycaster(origin, sun, 0, 7).intersectObject(group)[0]?.object.name;
    };
    for (let i = -7; i < 3; i++) {
      assert.equal(cast(0, i * pitch), "r8-courtWood");
      for (const dx of [-0.65, 0, 0.65]) assert.equal(cast(dx, (i + 0.5) * pitch), undefined);
    }
  }
});
