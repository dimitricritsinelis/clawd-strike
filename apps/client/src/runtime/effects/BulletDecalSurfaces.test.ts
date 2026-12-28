import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BoxGeometry, DataTexture, DoubleSide, Float32BufferAttribute, InstancedMesh, Matrix4,
  Mesh, MeshStandardMaterial, PlaneGeometry, Texture, Vector3,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { BulletDecalSurfaces, createDecalSurfaceHit } from "./BulletDecalSurfaces";

const eye = new Vector3(0, 0, 5);
const forward = new Vector3(0, 0, -1);

test("Bazaar finishes keep their atlas family and resolve distinct impact responses", () => {
  for (const [name, surface, impact, source] of [
    ["bz06_dressed_sandstone", "masonry", "default"],
    ["bz11_rug_plaster", "masonry", "plaster"],
    ["bz07_spice_sand", "masonry", "plaster", "ph_plastered_wall"],
    ["bz20_dyers_stoneware", "masonry", "ceramic", "ph_plastered_wall"],
    ["bz17_tea_porcelain", "masonry", "ceramic"],
    ["v3-fountain-glazed-tile-segments", "masonry", "ceramic"],
    ["court_glaze", "masonry", "ceramic"],
    ["bz04_craft_dark_iron", "metal", "metal"],
    ["bz12_stock_brass_pot_01", "metal", "brass"],
    ["v3-fountain-bronze-spouts", "metal", "brass"],
    ["bz04_fixed_glass", "glass", "glass"],
    ["bz10_textile_worktop", "wood", "wood"],
    ["r8_market_sack", "soft", "soft"],
  ] as const) {
    const material = new MeshStandardMaterial({ name });
    if (source) material.userData.bz07SourceMaterial = source;
    const surfaces = new BulletDecalSurfaces([new Mesh(new PlaneGeometry(), material)]);
    const hit = createDecalSurfaceHit();
    assert.ok(surfaces.raycast(eye, forward, 0, 10, hit), name);
    assert.deepEqual([hit.surface, hit.impact], [surface, impact], name);
  }
});

test("the installed Rug Gate arch inherits stone from its own finish", async () => {
  const bytes = readFileSync(new URL(
    "../../../public/assets/models/environment/bazaar/props/bz04_rug_gate/bz04-rug-gate.glb", import.meta.url,
  ));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  scene.traverse(node => {
    if (node instanceof Mesh) node.material.userData.propModelId = "bz04_rug_gate";
  });
  const surfaces = new BulletDecalSurfaces([scene]);
  const hit = createDecalSurfaceHit();
  assert.ok(surfaces.raycast({ x: 0, y: 7, z: -5 }, { x: 0, y: 0, z: 1 }, 0, 10, hit));
  assert.match(hit.objectName, /radial_ring/);
  assert.equal(hit.surface, "masonry");
  assert.equal(hit.impact, "default");
});

test("moving lanterns and fixed fittings can share one breeze batch", () => {
  const geometry = new PlaneGeometry(2, 1, 2, 1);
  const positions = geometry.getAttribute("position");
  const breeze = new Float32BufferAttribute(new Float32Array(positions.count * 4), 4);
  for (let i = 0; i < positions.count; i++) {
    breeze.setXYZW(i, positions.getX(i) < 0 ? 0.02 : 0, 0, 0, 1.3);
  }
  geometry.setAttribute("breeze", breeze);
  const surfaces = new BulletDecalSurfaces([new Mesh(geometry, new MeshStandardMaterial({ name: "r8_market_iron" }))]);
  const hit = createDecalSurfaceHit();
  assert.ok(surfaces.raycast({ x: -0.6, y: 0, z: 5 }, forward, 0, 10, hit));
  assert.equal(hit.moving, true);
  assert.ok(surfaces.raycast({ x: 0.6, y: 0, z: 5 }, forward, 0, 10, hit));
  assert.equal(hit.moving, false, "phase alone does not displace a pinned triangle");
});

test("foliage reports only the closest visible leaf within range and never supports a mark", () => {
  const map = new DataTexture(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]), 2, 1);
  const leaves = new InstancedMesh(new PlaneGeometry(2, 2),
    new MeshStandardMaterial({ name: "court_leaves", map, alphaTest: 0.43 }), 2);
  leaves.setMatrixAt(0, new Matrix4().makeTranslation(0, 0, 1));
  leaves.setMatrixAt(1, new Matrix4().makeTranslation(0, 0, 3));
  const surfaces = new BulletDecalSurfaces([leaves]);
  const hit = createDecalSurfaceHit();
  const right = new Vector3(0.5, 0, 5);
  assert.equal(surfaces.raycast(right, forward, 0, 10, hit), false);
  assert.equal(surfaces.raycastFoliage(right, forward, 0, 1.9, hit), false);
  assert.equal(surfaces.raycastFoliage({ x: -0.5, y: 0, z: 5 }, forward, 0, 10, hit), false, "transparent cutout");
  assert.ok(surfaces.raycastFoliage(right, forward, 0, 10, hit));
  assert.equal(hit.impact, "foliage");
  assert.equal(hit.distance, 2);
  assert.equal(surfaces.ringIsSupported(hit.point, hit.normal, hit.tangent, new Vector3(0, 1, 0), 0.05, 8), false);
  assert.ok(surfaces.raycastFoliage(right, forward, 2.1, 10, hit));
  assert.equal(hit.distance, 4);
});

test("a mixed batch shares one BVH and preserves the solid hit behind a frond", () => {
  const wood = new MeshStandardMaterial({ name: "palm_trunk", side: DoubleSide });
  const leaf = new MeshStandardMaterial({ name: "palm_frond" });
  const mesh = new Mesh(new BoxGeometry(), [wood, wood, wood, wood, leaf, wood]);
  const surfaces = new BulletDecalSurfaces([mesh]);
  assert.equal(surfaces.pendingBuildCount, 1);
  const hit = createDecalSurfaceHit();
  assert.ok(surfaces.raycast(eye, forward, 0, 10, hit));
  assert.equal(hit.distance, 5.5);
  assert.equal(hit.impact, "wood");
  assert.ok(surfaces.raycastFoliage(eye, forward, 0, hit.distance, hit));
  assert.equal(hit.distance, 4.5);
  assert.equal(hit.impact, "foliage");
});
