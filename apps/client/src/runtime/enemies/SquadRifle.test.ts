import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Box3, Mesh, MeshStandardMaterial, PerspectiveCamera, ShaderLib, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { FallGround } from "./RaiderRagdoll";
import { RaiderRifleDrop } from "./RaiderRifleDrop";
import { SquadRifle } from "./SquadRifle";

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
  assert.ok(gun.geometry.index.count <= 3800 * 3);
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
