import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Box3, Mesh, MeshStandardMaterial, PerspectiveCamera, ShaderLib, Texture, Vector3, type BufferGeometry } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { FallGround } from "./RaiderRagdoll";
import { RaiderRifleDrop } from "./RaiderRifleDrop";
import { buildCarbine, SquadRifle } from "./SquadRifle";
import faces from "./magazineFaces.json";

async function model() {
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  scene.rotation.y = Math.PI / 2;
  scene.updateMatrixWorld(true);
  const gun = scene.getObjectByName("Raider_Rifle");
  assert.ok(gun instanceof Mesh && gun.material instanceof MeshStandardMaterial);
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  return { scene, gun, muzzle };
}

test("British carbine shares one geometry and respects the original muzzle and budget without altering the donor", async () => {
  const { gun, muzzle } = await model();
  const other = gun.clone();
  const original = gun.geometry;
  const actor = new SquadRifle(gun, muzzle);
  const second = new SquadRifle(other, muzzle);
  const old = muzzle.matrixWorld.clone();
  actor.setSquad("british");
  assert.notEqual(gun.geometry, original);
  assert.equal(other.geometry, original);
  assert.ok(gun.geometry.index.count <= 3280 * 3, "keep the carbine within the allowance in fitExtremities");
  assert.ok(gun.geometry.getAttribute("position").count <= 5054);
  assert.equal(actor.material.vertexColors, true);
  assert.equal(actor.material.map, null);
  const bounds = new Box3();
  const positions = gun.geometry.getAttribute("position");
  const toMuzzle = old.clone().invert().multiply(gun.matrixWorld);
  for (let i = 0; i < positions.count; i++) {
    bounds.expandByPoint(new Vector3().fromBufferAttribute(positions, i).applyMatrix4(toMuzzle));
  }
  assert.ok(Math.abs(bounds.max.x) < .001 && bounds.min.x > -1 && bounds.min.x < -.95);
  assert.ok(bounds.min.y > -.23 && bounds.min.y < -.20);
  assert.ok(muzzle.matrixWorld.equals(old));
  second.setSquad("british");
  assert.equal(other.geometry, gun.geometry);
  actor.setSquad("brazilian");
  assert.equal(gun.geometry, original);
  assert.ok(actor.material.map);
  assert.notEqual(actor.material.color.getHex(), second.material.color.getHex());
  actor.setSquad("raiders");
  assert.equal(gun.geometry, original);
  assert.ok(actor.material.map);
  assert.equal(actor.material.vertexColors, false);
});

test("each rifle shades the live grips and clears the front contact as the support hand leaves", async () => {
  const { scene, gun, muzzle } = await model();
  const rifle = new SquadRifle(gun, muzzle);
  const camera = new PerspectiveCamera();
  camera.position.set(3, 1.6, -4);
  camera.lookAt(0, 1.25, 0);
  camera.updateMatrixWorld();
  const arm = scene.getObjectByName("Forearm_L")!;
  const rest = arm.quaternion.clone();
  const render = () => {
    scene.updateMatrixWorld(true);
    rifle.material.onBeforeRender(null as never, null as never, camera, gun.geometry, gun, null as never);
  };
  const position = (x: number, y: number) => muzzle.localToWorld(new Vector3(x, y, 0)).applyMatrix4(camera.matrixWorldInverse);
  for (const id of ["raiders", "british", "brazilian", "raiders"] as const) {
    rifle.setSquad(id);
    const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
    rifle.material.onBeforeCompile(shader as never, null as never);
    const support = shader.uniforms.uForeEnd!.value;
    const trigger = shader.uniforms.uGrip!.value;
    assert.ok(support instanceof Vector3 && trigger instanceof Vector3);
    arm.quaternion.copy(rest);
    render();
    const forward = position(-.395, -.043), rear = position(-.65, -.086);
    assert.ok(support.distanceTo(forward) < .001 && trigger.distanceTo(rear) < .001);
    arm.rotateX(.87);
    render();
    assert.ok(support.distanceTo(forward) > .20 && trigger.distanceTo(rear) < .001);
  }
});

test("the optic and stock clear the wall and come to rest with the released British carbine", async () => {
  const { scene, gun, muzzle } = await model();
  new SquadRifle(gun, muzzle).setSquad("british");
  const wall = 1.15;
  const world = new WorldColliders([{
    id: "cover", kind: "wall", min: { x: wall, y: -1, z: -4 }, max: { x: wall + .2, y: 3, z: 4 },
  }], { x: -4, y: -4, w: 8, h: 8 });
  const ground = new FallGround(scene.position, new Vector3(0, 1, 0), world);
  const drop = new RaiderRifleDrop(scene, new Vector3(3, 0, 0), new Vector3(0, 0, 1), ground, .14);
  scene.getObjectByName("Chest")!.rotateZ(-.16);
  drop.update(.14);
  const release = muzzle.getWorldPosition(new Vector3());
  const box = new Box3();
  for (let i = 18; i <= 120; i++) {
    drop.update(i / 120);
    gun.updateWorldMatrix(true, false);
    box.setFromObject(gun, true);
    assert.ok(box.max.x <= wall && box.min.y > -.01, JSON.stringify({ i, box }));
  }
  assert.ok(muzzle.getWorldPosition(new Vector3()).y < release.y - .1);
  assert.ok(Math.abs(box.min.y) < .02 && box.max.y < .12);
});

test("the magazine bake still matches both complete rifle sources and every split is watertight", async () => {
  const { gun, muzzle } = await model();
  const verify = (geometry: BufferGeometry, expected: string, indices: number[], moving: (i: number) => boolean) => {
    const hash = createHash("sha256");
    for (const attr of [geometry.attributes.position!, geometry.attributes.normal!, geometry.attributes.uv!, geometry.index!]) {
      hash.update(attr.array);
    }
    assert.equal(hash.digest("hex"), expected, "inspect the new magazine and rerun assets:rifle-magazines");
    const index = geometry.index!;
    for (let i = 0; i < index.count; i += 3) {
      const part = moving(index.getX(i));
      assert.equal(part, moving(index.getX(i + 1)));
      assert.equal(part, moving(index.getX(i + 2)));
    }
    // Normals and UVs split vertices at seams. Weld by position for the
    // boundary check, independently of the offline simplifier.
    const vertex = (id: number) => new Vector3().fromBufferAttribute(geometry.attributes.position!, id).toArray().join();
    const edges = new Set<string>();
    for (let i = 0; i < indices.length; i += 3) for (let j = 0; j < 3; j++) {
      const id = indices[i + j]!;
      assert.ok(moving(id));
      const a = vertex(id), b = vertex(indices[i + (j + 1) % 3]!);
      assert.notEqual(a, b);
      assert.ok(!edges.has(a + "/" + b));
      edges.add(a + "/" + b);
    }
    for (const edge of edges) assert.ok(edges.has(edge.split("/").reverse().join("/")), "open magazine edge");
  };
  verify(gun.geometry, faces.rifle, faces.curved, i => (i >= 198 && i < 838) || (i >= 3841 && i < 3902));
  verify(buildCarbine(gun, muzzle, gun.material), faces.carbine, faces.straight, i => i >= 1470 && i < 1734);
});

test("concurrent reloads share materials' source data but isolate motion, reset and disposal", async () => {
  const { scene, gun, muzzle } = await model();
  const other = gun.clone();
  gun.parent!.add(other);
  scene.updateMatrixWorld(true);
  const one = new SquadRifle(gun, muzzle), two = new SquadRifle(other, muzzle);
  for (const squad of ["raiders", "british", "brazilian"] as const) {
    one.setSquad(squad);
    two.setSquad(squad);
    const seated = gun.geometry, original = seated.attributes.position!.array.slice();
    const material = gun.material;
    one.reload(.34, .1, 1/60, scene.position);
    const active = gun.geometry;
    assert.equal(other.geometry, seated);
    assert.notEqual(active, seated);
    two.reload(.36, .3, 1/60, scene.position);
    const sibling = other.geometry;
    assert.notEqual(sibling, active);
    assert.equal(sibling.index, active.index);
    assert.equal(sibling.attributes.uv, active.attributes.uv);
    assert.notEqual(sibling.attributes.position, active.attributes.position);
    const unchanged = sibling.attributes.position!.array.slice();
    for (const phase of [.38, .43, .5, .56, .64]) one.reload(phase, .5, .04, scene.position);
    assert.equal(gun.material, material);
    assert.equal(gun.geometry, active);
    assert.equal(active.groups.length, 0);
    assert.equal(active.index!.count / 3, squad === "british" ? 2828 : 3798);
    assert.equal(active.drawRange.count, active.index!.count, "both magazines in the same draw");
    assert.deepEqual(sibling.attributes.position!.array, unchanged);
    assert.deepEqual(seated.attributes.position!.array, original);
    one.reset();
    assert.equal(gun.geometry, seated);
    one.reload(.36, .3, 1/60, scene.position);
    assert.equal(gun.geometry, active, "reuse the actor's private streams");
    one.dispose();
    assert.equal(gun.geometry, seated);
    assert.ok(sibling.index && sibling.attributes.uv);
    two.reset();
    assert.equal(other.geometry, seated);
  }
  two.dispose();
});

test("a radio takeover, late pose or change of squad cannot strand a loose magazine", async () => {
  const { scene, gun, muzzle } = await model();
  const rifle = new SquadRifle(gun, muzzle), original = gun.geometry;
  for (const phase of [.34, .395, .44, .47, .56, .62]) {
    for (let i = 31; i <= phase * 100; i++) rifle.reload(i / 100, 1, .02, scene.position);
    assert.equal(gun.userData.magazineOut, true);
    rifle.reload(undefined, 0, 1/60, scene.position);
    assert.equal(gun.userData.magazineOut, true, "instant reattachment");
    for (let i = 0; i < 60; i++) rifle.reload(undefined, 0, 1/60, scene.position);
    assert.equal(gun.geometry, original);
    assert.equal(gun.userData.magazineOut, false);
  }
  // Visibility resumed between release and pickup. The spent magazine
  // has already left and the spare is still inside the vest.
  rifle.reload(.44, 1, 1/60, scene.position);
  rifle.release();
  rifle.fall(0);
  assert.equal(gun.geometry.drawRange.count / 3, 3186, "a stowed magazine followed the released gun");
  rifle.setSquad("british");
  assert.equal(gun.userData.magazineOut, false);
  assert.equal(gun.geometry.index!.count / 3, 2692);
  rifle.dispose();
});
