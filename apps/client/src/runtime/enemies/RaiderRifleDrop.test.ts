import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Box3, Mesh, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { FallGround } from "./RaiderRagdoll";
import { RaiderAnimation } from "./RaiderAnimation";
import { RaiderRifleDrop } from "./RaiderRifleDrop";

async function loadRaider() {
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  scene.rotation.y = Math.PI / 2;
  return { scene, animations };
}

test("the dropped rifle inherits motion, clears cover and settles identically after replay", async () => {
  const { scene } = await loadRaider();
  const chest = scene.getObjectByName("Chest")!;
  const gun = scene.getObjectByName("Raider_Rifle") as Mesh;
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const mount = gun.position.clone();
  const wall = 1.15;
  const world = new WorldColliders([{
    id: "cover", kind: "wall", min: { x: wall, y: -1, z: -4 }, max: { x: wall + .2, y: 3, z: 4 },
  }], { x: -4, y: -4, w: 8, h: 8 });
  const ground = new FallGround(scene.position, new Vector3(0, 1, 0), world);
  const drop = new RaiderRifleDrop(scene, new Vector3(3, 0, 0), new Vector3(0, 0, 1), ground, .14);
  chest.rotateZ(-.16);
  drop.update(.14);
  assert.ok(gun.position.distanceTo(mount) < 1e-6);
  const release = muzzle.getWorldPosition(new Vector3());
  const offset = muzzle.worldToLocal(gun.getWorldPosition(new Vector3()));
  chest.rotateX(.5);
  drop.update(.24);
  const flight = muzzle.getWorldPosition(new Vector3());
  assert.ok(flight.x > release.x + .2 && flight.y < release.y, "sideways momentum and gravity");
  assert.ok(muzzle.worldToLocal(gun.getWorldPosition(new Vector3())).distanceTo(offset) < 1e-5);
  let contact = false;
  const box = new Box3();
  for (let frame = 15; frame <= 48; frame++) {
    drop.update(frame / 60);
    gun.updateWorldMatrix(true, false);
    box.setFromObject(gun, true);
    contact ||= box.max.x > wall - .05;
    assert.ok(box.max.x <= wall, "wall deflects the rifle");
  }
  assert.ok(contact && Math.abs(box.min.y) < .02 && box.max.y < .12);
  const rest = muzzle.getWorldPosition(new Vector3());
  drop.update(.08);
  assert.ok(gun.position.distanceTo(mount) < 1e-6);
  drop.update(.33);
  drop.update(.8);
  assert.ok(muzzle.getWorldPosition(new Vector3()).distanceTo(rest) < 1e-6);
});

test("the barrel dips around the trigger hand and a grounded boot deflects the rifle", async () => {
  const { scene } = await loadRaider();
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const grip = scene.getObjectByName("Hand_R")!;
  const socket = () => muzzle.worldToLocal(grip.getWorldPosition(new Vector3()));
  const pivot = socket();
  const gun = scene.getObjectByName("Raider_Rifle") as Mesh;
  const ground = new FallGround(scene.position, new Vector3(0, 1, 0));
  const drop = new RaiderRifleDrop(scene, new Vector3(), new Vector3(0, 0, 1), ground, .125);
  const distant = new Vector3(4, 0, 4);
  const boot = distant.clone();
  const body = { hips: distant, chest: distant, head: distant, arms: [],
    legs: [{ hip: distant, knee: distant, foot: boot }] };
  const tick = (i: number) => {
    drop.step(i / 120, body);
    drop.update(i / 120);
    scene.updateMatrixWorld(true);
  };
  tick(8);
  const start = muzzle.getWorldPosition(new Vector3());
  for (let i = 9; i <= 15; i++) {
    tick(i);
    assert.ok(socket().distanceTo(pivot) < .001, "trigger wrist stays on the grip while the muzzle dips");
  }
  assert.ok(muzzle.getWorldPosition(new Vector3()).y < start.y - .08);
  for (let i = 16; i <= 120; i++) tick(i);
  const rest = new Box3().setFromObject(gun, true).getCenter(new Vector3());
  boot.copy(rest).setY(.13);
  const closest = new Vector3();
  const positions = gun.geometry.getAttribute("position");
  let minGap = Infinity;
  for (let i = 1; i <= 120; i++) {
    tick(i);
    for (let v = 0; v < positions.count; v++) {
      closest.fromBufferAttribute(positions, v).applyMatrix4(gun.matrixWorld);
      minGap = Math.min(minGap, boot.distanceTo(closest));
    }
  }
  assert.ok(minGap > .105, `boot clearance ${minGap}`);
  const deflected = new Box3().setFromObject(gun, true);
  assert.ok(deflected.getCenter(closest).distanceTo(rest) > .18);
  assert.ok(Math.abs(deflected.min.y) < .02 && deflected.max.y < .12);
});

test("the sprinting headshot drops the stock below the hood before the shoulder lands", async t => {
  const context = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  });
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => context }) } });
  const { scene, animations } = await loadRaider();
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  for (let frame = -48; frame <= 0; frame++) {
    scene.position.z = -3 * frame / 60;
    animation.update(scene.position, 0, 1 / 60, true, undefined, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  }
  animation.die(1, 0, true, 1, 1.68);
  const gun = scene.getObjectByName("Raider_Rifle")!;
  const head = scene.getObjectByName("Head")!;
  const box = new Box3();
  for (const time of [.2, .3]) {
    animation.updateFall(time);
    scene.updateMatrixWorld(true);
    box.setFromObject(gun, true);
    assert.ok(box.max.y < head.getWorldPosition(new Vector3()).y - .08, "stock clears the falling head");
    assert.ok(box.min.y > 0, "the loose rifle falls freely before its first contact");
  }
});
