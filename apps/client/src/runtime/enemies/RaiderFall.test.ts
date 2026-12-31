import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { Group, MathUtils, Quaternion, SkinnedMesh, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { RaiderAnimation } from "./RaiderAnimation";
import { FALL_SETTLED_S } from "./RaiderFall";
import { STEP } from "./RaiderRagdoll";

const bounds = { x: -8, y: -8, w: 16, h: 16 };
const end = Math.round(FALL_SETTLED_S / STEP);

async function loadFall(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const context = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => context }) } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const root = new Group().add(scene);
  root.rotation.y = Math.PI / 2;
  const bone = (name: string) => scene.getObjectByName(name)!;
  const at = (name: string) => bone(name).getWorldPosition(new Vector3());
  const joints = ["Hand_L", "Hand_R", "Foot_L", "Foot_R"].map(name => {
    const tip = bone(name);
    return { tip, joint: tip.parent!, bind: tip.quaternion.clone() };
  });
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const start = (height: number, side: 1 | -1, degrees = 0, speed = 0, world?: WorldColliders, entry = 0) => {
    animation.reset();
    for (let i = -42; i <= 0; i++) {
      root.position.z = i * speed / 60;
      animation.update(root.position, 0, 1 / 60, true, world?.traversalSurfaces, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    const angle = MathUtils.degToRad(degrees);
    animation.die(Math.cos(angle), -Math.sin(angle), height > 1.5, side, height, world, entry);
  };
  return { animation, root, at, bone, start, joints };
}

test("strike height shifts the initial load from the belt to the shoulders", async t => {
  const { animation, start, at } = await loadFall(t);
  const reaction = (height: number) => {
    start(height, 1);
    const feet = [at("Foot_L"), at("Foot_R")];
    animation.updateFall(.15);
    assert.ok(Math.min(feet[0]!.distanceTo(at("Foot_L")), feet[1]!.distanceTo(at("Foot_R"))) < .025);
    return { hips: at("Pelvis").y, head: at("Head").z, hand: at("Hand_R").y };
  };
  const low = reaction(.86), vest = reaction(1.22), high = reaction(1.48);
  assert.ok(low.hips < vest.hips - .03, "waist impact did not buckle the knees");
  assert.ok(low.head + .05 < vest.head && vest.head + .05 < high.head, "all torso hits used the same pitch");
  assert.ok(low.hand < vest.hand && vest.hand < high.hand, "the grip ignored the shoulder turn");
});

test("the catching glove beats the hip to the floor, then the elbow folds and the hand rests", async t => {
  const { animation, root, start, at, bone } = await loadFall(t);
  const mesh = bone("Raider_High") as SkinnedMesh;
  const indices = mesh.geometry.getAttribute("skinIndex"), weights = mesh.geometry.getAttribute("skinWeight");
  const hand = mesh.skeleton.bones.findIndex(b => b.name === "Hand_R");
  const glove = Array.from({ length: indices.count }, (_, i) => i)
    .filter(i => indices.getX(i) === hand && weights.getX(i) > .5);
  const point = new Vector3();
  const gap = () => {
    root.updateMatrixWorld(true);
    mesh.skeleton.update();
    let lowest = Infinity;
    for (const i of glove) lowest = Math.min(lowest, mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).y);
    return lowest;
  };
  const elbow = bone("Forearm_R"), wrist = bone("Hand_R");
  const flex = () => elbow.position.angleTo(point.copy(wrist.position).applyQuaternion(elbow.quaternion));
  start(1.22, -1, 105, 0, undefined, .13);
  animation.updateFall(.4);
  assert.ok(at("Pelvis").y > .34 && Math.abs(gap()) < .02, "missed the catch");
  const opening = flex();
  animation.updateFall(.5);
  assert.ok(flex() - opening > .4, "the arm stayed rigid under load");
  for (const [degrees, height] of [[105, 1.22], [90, 1.68], [135, 1.22]] as const) {
    start(height, 1, degrees);
    animation.updateFall(1.14);
    const last = at("Hand_R");
    animation.updateFall(FALL_SETTLED_S);
    assert.ok(Math.abs(gap()) < .035, `floating glove after ${degrees}° fall`);
    assert.ok(at("Hand_R").distanceTo(last) < .015, `late hand slide after ${degrees}° fall`);
  }
});

test("the hood settles over the struck shoulder and the recovering knee stays continuous", async t => {
  const { animation, start, at, bone } = await loadFall(t);
  start(1.68, 1, 120);
  let lowest = Infinity;
  for (let i = 52; i <= 84; i++) {
    animation.updateFall(i * STEP);
    const height = at("Head").y;
    lowest = Math.min(lowest, height);
    assert.ok(height - lowest < .025, "hood rebounded on tick " + i);
  }
  const shin = bone("Shin_L");
  for (const [height, side, degrees] of [[1.22, 1, 135], [.57, -1, 0]] as const) {
    start(height, side, degrees);
    const last = at("Shin_R"), rotation = shin.quaternion.clone();
    for (let i = 1; i <= end; i++) {
      animation.updateFall(i * STEP);
      const point = at("Shin_R");
      if (height < .72) assert.ok(point.distanceTo(last) < .07, "folding knee jumped on tick " + i);
      assert.ok(rotation.angleTo(shin.quaternion) < .22, "shin snapped at extension on tick " + i);
      last.copy(point);
      rotation.copy(shin.quaternion);
    }
  }
});

test("the trigger wrist checks the rifle at release and resting hands cannot kick it away", async t => {
  const { animation, start, at } = await loadFall(t);
  for (const [height, side, speed] of [[1.22, 1, 0], [1.68, -1, 0], [.52, -1, 0], [1.22, -1, -3]] as const) {
    start(height, side, 0, speed);
    const last = at("MuzzleSocket"), step = new Vector3();
    for (let i = 1; i <= end; i++) {
      animation.updateFall(i * STEP);
      const point = at("MuzzleSocket");
      const delta = point.clone().sub(last);
      // A reversal at release is visible even when the positions join.
      if (i <= 24) assert.ok(delta.distanceTo(step) < .045, "abrupt muzzle change on tick " + i);
      if (i >= 120) assert.ok(delta.length() < .008, "late rifle shove on tick " + i);
      step.copy(delta);
      last.copy(point);
    }
    animation.updateFall(0);
    animation.updateFall(FALL_SETTLED_S);
    assert.ok(at("MuzzleSocket").distanceTo(last) < .00001, "drop changed on direct seek");
  }
});

test("a crossing hit transfers support without dragging a loaded boot or chattering at rest", async t => {
  const { animation, root, start, at, bone } = await loadFall(t);
  const mesh = bone("Raider_High") as SkinnedMesh;
  const indices = mesh.geometry.getAttribute("skinIndex"), weights = mesh.geometry.getAttribute("skinWeight");
  const boots = ["Foot_L", "Foot_R"].map(name => {
    const index = mesh.skeleton.bones.findIndex(b => b.name === name);
    const sole = Array.from({ length: indices.count }, (_, i) => i)
      .filter(i => indices.getX(i) === index && weights.getX(i) > .95);
    return { sole, index: -1, position: new Vector3() };
  });
  const point = new Vector3();
  const vertex = (j: number) => mesh.getVertexPosition(j, point).applyMatrix4(mesh.matrixWorld);
  for (const sign of [-1, 1] as const) for (const angle of [105, 120, 135, 155]) {
    start(angle < 135 ? 1.22 : 1.68, sign === 1 ? -1 : 1, angle * sign, 0, undefined, sign * .13);
    const markers = ["Pelvis", "Shin_L", "Shin_R"].map(name => ({ name, last: at(name) }));
    let slip = 0;
    for (let i = 0; i <= end; i++) {
      animation.updateFall(i * STEP);
      for (const { name, last } of markers) {
        const p = at(name);
        const limit = i > 125 ? .002 : name === "Pelvis" ? .04 : .08;
        assert.ok(p.distanceTo(last) < limit, `${name} jumped on tick ${i} at ${angle * sign} degrees`);
        last.copy(p);
      }
      if (i > 45) continue;
      root.updateMatrixWorld(true);
      mesh.skeleton.update();
      let lowest = Infinity;
      for (const boot of boots) {
        // Follow one material point through contact. Comparing two
        // different lowest vertices counts a heel roll as a slide.
        if (i && Math.abs(boot.position.y) < .01) {
          const p = vertex(boot.index);
          if (Math.abs(p.y) < .01) slip += Math.hypot(p.x - boot.position.x, p.z - boot.position.z);
        }
        boot.position.y = Infinity;
        for (const j of boot.sole) {
          const p = vertex(j);
          if (p.y < boot.position.y) { boot.position.copy(p); boot.index = j; }
        }
        lowest = Math.min(lowest, boot.position.y);
      }
      assert.ok(Math.abs(lowest) < .015, `lost support on tick ${i} at ${angle * sign} degrees`);
    }
    assert.ok(slip < .08, `loaded boots moved ${slip} m at ${angle * sign} degrees`);
  }
});

test("a tight wall takes the pack progressively without throwing the shoulders forward", async t => {
  const { animation, root, start, at, bone } = await loadFall(t);
  const wall = new WorldColliders([{
    id: "wall", kind: "wall", min: { x: -3, y: 0, z: .31 }, max: { x: 3, y: 2.15, z: .61 },
  }], bounds);
  const mesh = bone("Raider_High") as SkinnedMesh;
  const p = new Vector3();
  for (const side of [-1, 1] as const) {
    start(1.22, side, 0, 0, wall);
    const markers = ["Pelvis", "Chest", "Head", "Forearm_L"].map(name => ({ name, last: at(name) }));
    for (let i = 1; i <= 12; i++) {
      animation.updateFall(i * STEP);
      for (const { name, last } of markers) {
        const point = at(name);
        assert.ok(point.distanceTo(last) < .04, name + " jumped on tick " + i);
        last.copy(point);
      }
    }
    root.updateMatrixWorld(true);
    mesh.skeleton.update();
    for (let j = 0; j < mesh.geometry.attributes.position!.count; j++) {
      mesh.getVertexPosition(j, p).applyMatrix4(mesh.matrixWorld);
      assert.ok(p.z < .32, `wall contact on side ${side}, vertex ${j} at ${p.z} m after 100 ms`);
    }
  }
});

test("the falling arm clears a raised lip without lifting the hips or folding the wrist", async t => {
  const { animation, start, at, joints } = await loadFall(t);
  const crate = new WorldColliders([{
    id: "vat", kind: "prop", min: { x: -3, y: 0, z: -1.33 }, max: { x: 3, y: .9, z: -.73 },
  }], bounds);
  const axis = new Vector3(), delta = new Quaternion();
  for (const [height, side, speed, block] of [
    [1.22, 1, -3, crate], [1.68, -1, 0], [.52, 1, 0], [1.22, 1, -3.75],
  ] as const) {
    start(height, side, 0, speed, block);
    let previous = at("Pelvis");
    for (let i = 1; i <= end; i++) {
      animation.updateFall(i * STEP);
      const hips = at("Pelvis");
      if (block && i > 36) assert.ok(hips.y - previous.y < .014, "hand lifted the pelvis on tick " + i);
      previous = hips;
      for (const { tip, joint, bind } of joints) {
        const leg = tip.name.startsWith("Foot");
        const flex = MathUtils.radToDeg(joint.position.angleTo(axis.copy(tip.position).applyQuaternion(joint.quaternion)));
        assert.ok(flex > 0 && flex <= (leg ? 140 : 145) + .001, joint.name + " flexion " + flex);
        if (leg) continue;
        delta.copy(bind).invert().multiply(tip.quaternion);
        axis.set(delta.x, delta.y, delta.z).setLength(MathUtils.radToDeg(tip.quaternion.angleTo(bind)) * Math.sign(delta.w));
        assert.ok(axis.z >= -20.001 && axis.z <= 30.001, tip.name + " deviation " + axis.z);
        assert.ok(Math.abs(axis.x) <= 60.001, tip.name + " flexion " + axis.x);
      }
    }
  }
});
