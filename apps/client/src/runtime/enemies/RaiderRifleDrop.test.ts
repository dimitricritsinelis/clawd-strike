import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { Box3, Mesh, MeshStandardMaterial, Quaternion, Texture, Vector3, type Object3D } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { FallGround } from "./RaiderRagdoll";
import { RaiderAnimation } from "./RaiderAnimation";
import { RaiderRifleDrop } from "./RaiderRifleDrop";
import { SquadRifle } from "./SquadRifle";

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

function releaseMagazine(t: TestContext, scene: Object3D, squad: "raiders" | "british") {
  scene.updateMatrixWorld(true);
  const gun = scene.getObjectByName("Raider_Rifle");
  assert.ok(gun instanceof Mesh && gun.material instanceof MeshStandardMaterial);
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const rifle = new SquadRifle(gun, muzzle);
  t.after(() => rifle.dispose());
  rifle.setSquad(squad);
  rifle.reload(.5, 1, 1 / 60, scene.position);
  rifle.release();
  rifle.fall(1);
  assert.equal(gun.userData.magazineOut, true);
  // The two loose magazines still have vertices in the same position
  // buffer. Only the visible receiver belongs in the collision checks.
  const { drawRange: range, index } = gun.geometry;
  const shell = [...new Set<number>(index!.array.slice(range.start, range.start + range.count))];
  return { gun, muzzle, rifle, shell };
}

test("a rifle dropped during a reload contacts the ground at the exposed pistol grip", async t => {
  for (const squad of ["raiders", "british"] as const) {
    const { scene } = await loadRaider();
    const { gun, muzzle, rifle, shell } = releaseMagazine(t, scene, squad);
    const positions = gun.geometry.getAttribute("position");
    const grip = new Vector3(0, Infinity, 0), vertex = new Vector3();
    const local = muzzle.matrixWorld.clone().invert().multiply(gun.matrixWorld);
    for (const index of shell) {
      vertex.fromBufferAttribute(positions, index).applyMatrix4(local);
      if (vertex.y < grip.y) grip.copy(vertex);
    }
    assert.ok(grip.x < -.65 && grip.x > -.72 && grip.y > -.16 && grip.y < -.15, squad + " exposed grip");
    const contacts: Vector3[] = [];
    const drop = new RaiderRifleDrop(scene, new Vector3(), new Vector3(0, 0, 1), {
      floor: () => 0,
      constrain(point, radius) {
        contacts.push(point.clone().setY(point.y - radius));
        return false;
      },
    }, .125);
    rifle.reset(); // A later reset cannot change which prop was released.
    drop.update(.125);
    drop.update(16 / 120);
    assert.equal(contacts.length, 3);
    for (const point of contacts) muzzle.worldToLocal(point);
    assert.ok(contacts.some(p => p.distanceTo(grip) < .026), squad + " missed the grip base");
    assert.ok(contacts.every(p => p.y > -.17), squad + " hit an absent magazine");
  }
});

test("landing on the shorter grip cannot flip an empty rifle over the receiver", async () => {
  const { scene } = await loadRaider();
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const gun = scene.getObjectByName("Raider_Rifle")!;
  const chest = scene.getObjectByName("Chest")!;
  chest.rotateZ(.14);
  chest.rotateX(.95);
  gun.userData.magazineOut = true;
  const ground = new FallGround(scene.position, new Vector3(0, 1, 0));
  const drop = new RaiderRifleDrop(scene, new Vector3(0, 0, -3), new Vector3(0, 0, 1), ground, .14);
  drop.update(.14);
  const previous = muzzle.getWorldQuaternion(new Quaternion()), rotation = new Quaternion();
  const offset = muzzle.worldToLocal(gun.getWorldPosition(new Vector3()));
  for (let i = 17; i <= 120; i++) {
    drop.update(i / 120);
    muzzle.getWorldQuaternion(rotation);
    assert.ok(rotation.angleTo(previous) < .45, "barrel flipped on tick " + i);
    previous.copy(rotation);
    assert.ok(muzzle.worldToLocal(gun.getWorldPosition(new Vector3())).distanceTo(offset) < 1e-5);
  }
  const rest = muzzle.getWorldPosition(new Vector3());
  drop.update(0);
  drop.update(1);
  assert.ok(muzzle.getWorldQuaternion(rotation).equals(previous));
  assert.ok(muzzle.getWorldPosition(new Vector3()).equals(rest));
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

async function animatedRaider(t: TestContext) {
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
  return { scene, animation };
}

test("the sprinting headshot drops the stock below the hood before the shoulder lands", async t => {
  const { scene, animation } = await animatedRaider(t);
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

test("a glancing corner impact slides the rifle past the bent knee without kicking the stock back through the body",
  t => checkCorner(t));

for (const [squad, weapon] of [["raiders", "AK"], ["british", "carbine"]] as const) {
  test(`the empty ${weapon} clears the same knee and corner`, t => checkCorner(t, squad));
}

async function checkCorner(t: TestContext, reload?: "raiders" | "british") {
  const { scene, animation } = await animatedRaider(t);
  if (reload) animation.setSquad(reload);
  const world = new WorldColliders([
    { id: "back", kind: "wall", min: { x: -1.4, y: 0, z: .58 }, max: { x: 1.6, y: 2.15, z: .83 } },
    { id: "side", kind: "wall", min: { x: .58, y: 0, z: -2.17 }, max: { x: .83, y: 2.15, z: .83 } },
  ], { x: -4, y: -4, w: 8, h: 8 });
  for (let frame = -48; frame <= 0; frame++) {
    scene.position.set(frame / 30, 0, frame / 30);
    animation.update(scene.position, 0, 1 / 60, true, world.traversalSurfaces, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  }
  const shell = reload ? releaseMagazine(t, scene, reload).shell : undefined;
  animation.die(1, 0, false, 1, 1.22, world);
  const gun = scene.getObjectByName("Raider_Rifle") as Mesh;
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const shin = scene.getObjectByName("Shin_R")!;
  const position = gun.geometry.getAttribute("position");
  const knee = new Vector3(), vertex = new Vector3(), last = new Vector3(), tip = new Vector3();
  const bounds = new Box3();
  let clearance = Infinity;
  for (let tick = 14; tick <= 120; tick++) {
    animation.updateFall(tick / 120);
    scene.updateMatrixWorld(true);
    muzzle.getWorldPosition(tip);
    if (tick > 14) assert.ok(tip.distanceTo(last) < .09, `muzzle jumped at tick ${tick}`);
    last.copy(tip);
    shin.getWorldPosition(knee);
    bounds.makeEmpty();
    for (let i = 0; i < (shell?.length ?? position.count); i++) {
      vertex.fromBufferAttribute(position, shell?.[i] ?? i).applyMatrix4(gun.matrixWorld);
      clearance = Math.min(clearance, vertex.distanceTo(knee));
      bounds.expandByPoint(vertex);
    }
    assert.ok(bounds.max.x <= .58 && bounds.max.z <= .58 && bounds.min.y > -.01, `solid contact at tick ${tick}`);
  }
  assert.ok(clearance > .14, `knee clearance ${clearance}`);
  assert.ok(bounds.min.x > knee.x && bounds.max.z < 0 && bounds.max.y < .12, "settles beside the boot");
  animation.updateFall(0);
  animation.updateFall(1);
  assert.ok(muzzle.getWorldPosition(tip).distanceTo(last) < 1e-5, "same landing when skipping the release");
}
