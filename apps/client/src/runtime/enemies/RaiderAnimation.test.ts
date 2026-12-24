import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AnimationClip, Bone, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Ray, Skeleton,
  SkinnedMesh, Texture, Uint16BufferAttribute, Vector3, type Object3D,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  FLINCH_PEAK_S, FLINCH_PITCH_RAD, FlinchSpring, HEADSHOT_HEAD_SNAP_RAD, RaiderAnimation, RaiderMotion,
  resolveHitReactionFrame,
} from "./RaiderAnimation";

test("raider footsteps follow collision-resolved distance and stop against a wall", () => {
  const motion = new RaiderMotion();
  const position = new Vector3();
  motion.update(position, 0, 1 / 60, true);
  for (let frame = 0; frame < 60; frame++) {
    position.z -= 1.1 / 60;
    motion.update(position, 0, 1 / 60, true);
  }
  assert.ok(Math.abs(motion.phase - 1.1 / 1.35) < 1e-10);
  assert.ok(motion.moveWeight > .99);
  assert.equal(motion.forward, 1);
  const phase = motion.phase;
  for (let frame = 0; frame < 30; frame++) motion.update(position, 0, 1 / 60, true);
  assert.equal(motion.phase, phase);
  assert.equal(motion.moving, false);
  assert.ok(motion.moveWeight < .0001);
});

test("raider direction follows movement relative to aim, including diagonal stride", () => {
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    for (const [forward, right] of [[1,0],[-1,0],[0,1],[0,-1],[Math.SQRT1_2,Math.SQRT1_2]]) {
      const motion = new RaiderMotion();
      motion.update(new Vector3(), yaw, .1, true);
      const p = new Vector3(
        (-Math.sin(yaw) * forward! + Math.cos(yaw) * right!) * .11, 0,
        (-Math.cos(yaw) * forward! - Math.sin(yaw) * right!) * .11,
      );
      motion.update(p, yaw, .1, true);
      assert.ok(Math.abs(motion.forward - forward!) < 1e-10);
      assert.ok(Math.abs(motion.right - right!) < 1e-10);
      assert.ok(Math.abs(motion.phase * (forward! > 0 ? 1.35 : 1.1) * motion.forwardWeight - .11 * Math.abs(forward!)) < 1e-10);
      assert.ok(Math.abs(motion.phase * .6 * motion.sideWeight - .11 * Math.abs(right!)) < 1e-10);
    }
  }
});

test("diagonal cadence stays between forward and lateral cadence at equal ground speed", () => {
  for (const speed of [1.1, 2, 3.75]) {
    const cycles = (angle: number) => {
      const motion = new RaiderMotion();
      motion.update(new Vector3(), 0, .1, true);
      motion.update(new Vector3(Math.sin(angle), 0, -Math.cos(angle)).multiplyScalar(.1 * speed), 0, .1, true);
      return motion.phase;
    };
    const forward = cycles(0), lateral = cycles(Math.PI / 2);
    for (const angle of [Math.PI / 4, -Math.PI / 4, Math.PI / 3, -Math.PI / 3]) {
      const diagonal = cycles(angle);
      assert.ok(forward < diagonal && diagonal < lateral, JSON.stringify({ speed, angle, forward, diagonal, lateral }));
    }
  }
});

test("raider stride grows with speed while full-speed cadence stays natural", () => {
  for (const [forward, right, maxCadence] of [[1, 0, 1.5], [-1, 0, 1.5], [0, 1, 2.5], [0, -1, 2.5]]) {
    const strides: number[] = [];
    for (const speed of [1.1, 1.9, 3]) {
      const motion = new RaiderMotion();
      const position = new Vector3();
      motion.update(position, 0, 1 / 60, true);
      let cycles = 0;
      for (let frame = 0; frame < 120; frame++) {
        position.x += right! * speed / 60;
        position.z -= forward! * speed / 60;
        const previousPhase = motion.phase;
        motion.update(position, 0, 1 / 60, true);
        cycles += (motion.phase - previousPhase + 1) % 1;
      }
      const cadence = cycles / 2;
      if (speed === 1.1) assert.ok(Math.abs(speed / cadence - (forward! > 0 ? 1.35 : forward! < 0 ? 1.1 : .6)) < 1e-10);
      strides.push(speed / cadence);
      if (speed === 3) assert.ok(Math.abs(cadence - maxCadence!) < 1e-10);
    }
    assert.ok(strides[1]! > strides[0]! * 1.2, `${forward},${right}: ${strides}`);
    assert.ok(strides[2]! > strides[1]! * 1.2, `${forward},${right}: ${strides}`);
  }
});

test("pause, falling, respawn and teleports cannot drive a false walking cycle", () => {
  const motion = new RaiderMotion();
  motion.update(new Vector3(), 0, .1, true);
  motion.update(new Vector3(0,0,-.11), 0, .1, true);
  const beforePause = JSON.stringify(motion);
  for (const dt of [0, -1, NaN, Infinity]) motion.update(new Vector3(50,0,50), 0, dt, true);
  assert.equal(JSON.stringify(motion), beforePause);
  const phase = motion.phase;
  motion.update(new Vector3(0,-.1,-.22), 0, .1, false);
  assert.equal(motion.phase, phase);
  motion.update(new Vector3(50,0,50), 0, .1, true);
  assert.equal(motion.phase, phase);
  motion.reset();
  motion.update(new Vector3(-50,0,-50), 0, .1, true);
  assert.equal(motion.phase, 0);
  assert.equal(motion.moving, false);
});

// ── Hit flinch and death ────────────────────────────────────────────────────

function stubCanvasDocument(): void {
  const noop: any = new Proxy(function () {}, {
    get: (_target, key) => (key === Symbol.toPrimitive ? undefined : noop),
    apply: () => noop,
    set: () => true,
  });
  (globalThis as { document?: unknown }).document ??= {
    createElement: () => ({ width: 0, height: 0, getContext: () => noop }),
  };
}

/** Minimal raider rig: the bones, rigid boot vertices and clip names the runtime requires. */
function buildTestRaider(): { model: Group; chest: Bone; head: Bone } {
  const model = new Group();
  const bone = (name: string, x: number, y: number, parent?: Bone): Bone => {
    const result = new Bone();
    result.name = name;
    result.position.set(x, y, 0);
    parent?.add(result);
    return result;
  };
  const pelvis = bone("Pelvis", 0, 1);
  const chest = bone("Chest", 0, .45, pelvis);
  const head = bone("Head", 0, .35, chest);
  const bones = [pelvis, chest, head];
  const footVertices: number[] = [];
  const skinIndex: number[] = [];
  for (const [side, x] of [["L", .1], ["R", -.1]] as const) {
    const thigh = bone(`Thigh_${side}`, x, 0, pelvis);
    const shin = bone(`Shin_${side}`, 0, -.45, thigh);
    const foot = bone(`Foot_${side}`, 0, -.42, shin);
    bones.push(thigh, shin, foot);
    for (const dz of [-.1, .1]) {
      footVertices.push(x, .0, dz);
      skinIndex.push(bones.indexOf(foot), 0, 0, 0);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(footVertices, 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(skinIndex.map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  const high = new SkinnedMesh(geometry, new MeshBasicMaterial());
  high.name = "Raider_High";
  high.add(pelvis);
  model.add(high);
  model.updateMatrixWorld(true);
  high.bind(new Skeleton(bones));
  const low = new Group();
  low.name = "Raider_Low";
  model.add(low);
  return { model, chest, head };
}

const CLIP_NAMES = ["Idle", ...["Walk", "Run"].flatMap((gait) =>
  ["Forward", "Backward", "Left", "Right"].map((direction) => gait + direction))];

function worldUp(object: Object3D): Vector3 {
  object.updateWorldMatrix(true, false);
  return new Vector3(0, 1, 0).applyQuaternion(object.getWorldQuaternion(new Quaternion()));
}

async function loadRaider() {
  stubCanvasDocument();
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  // Parse the shipping skeleton, skin and clips without a browser image decoder.
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  return loader.parseAsync(Uint8Array.from(bytes).buffer, "");
}

test("all exported Raider cycles close without a one-frame hitch at the seam", async () => {
  const { animations } = await loadRaider();
  assert.deepEqual(animations.map(clip => clip.name).sort(), [...CLIP_NAMES].sort());
  for (const clip of animations) {
    for (const track of clip.tracks) {
      const { values, times } = track;
      const size = track.getValueSize();
      const delta = (i: number, j: number) => {
        if (track.name.endsWith(".quaternion")) {
          const q = (key: number) => new Quaternion().fromArray(values, key * size).normalize();
          return q(i).angleTo(q(j));
        }
        const p = (key: number) => new Vector3().fromArray(values, key * size);
        return p(i).distanceTo(p(j));
      };
      const last = times.length - 1;
      const label = clip.name + " " + track.name;
      assert.ok(delta(0, last) < .00001, label + " has different endpoints");
      if (track.name === "Pelvis.position" && last > 1) {
        assert.ok(Math.max(delta(0, 1), delta(last - 1, last)) < .012, label + " jumps beside the seam");
      }
    }
  }
});

test("the installed rig transfers weight through both elbows without losing hand contact", async () => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  const chest = scene.getObjectByName("Chest")!;
  const relative = (name: string) => chest.worldToLocal(scene.getObjectByName(name)!.getWorldPosition(new Vector3()));
  const arms = ["L", "R"].map(side => ({
    hand: relative("Hand_" + side), elbow: relative("Forearm_" + side), side,
  }));
  for (const [vx, vz] of [[0, -1.1], [0, -3.75], [3, 0]] as const) {
    animation.reset();
    root.position.set(0, 0, 0);
    let contacts = 0;
    const travel = new Map<string, number>();
    for (let frame = 0; frame <= 120; frame++) {
      root.position.set(vx * frame / 60, 0, vz * frame / 60);
      animation.update(root.position, 0, 1 / 60, true);
      if (animation.stepped) contacts++;
      for (const { side, hand, elbow } of arms) {
        const drift = hand.distanceTo(relative("Hand_" + side));
        assert.ok(drift < .001, `${side} wrist moved ${drift} m relative to chest`);
        travel.set(side, Math.max(travel.get(side) ?? 0, elbow.distanceTo(relative("Forearm_" + side))));
      }
    }
    for (const [side, distance] of travel) assert.ok(distance > .01, `${side} elbow moved only ${distance} m`);
    assert.ok(contacts >= 3, "footfalls survive transitions out of idle");
  }
  animation.dispose();
});

test("a sidestep banks the boots, carries the pack and casts a separate moving contact per foot", async () => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  const foot = scene.getObjectByName("Foot_R")!;
  const pack = scene.getObjectByName("Pack")!;
  const shadows = ["Raider_ContactShadow", "Raider_ContactShadow_L"].map(name => scene.getObjectByName(name)!);
  const startPack = pack.quaternion.clone();
  const startFoot = foot.getWorldQuaternion(new Quaternion());
  let peakBank = 0, packTravel = 0, widest = 0;
  for (let i = 0; i < 180; i++) {
    root.position.x = 1.1 * i / 60;
    animation.update(root.position, 0, 1 / 60, true);
    if (i < 30) continue;
    const ankles = ["R", "L"].map(side => scene.getObjectByName("Foot_" + side)!.getWorldPosition(new Vector3()));
    widest = Math.max(widest, ankles[0]!.x - ankles[1]!.x);
    peakBank = Math.max(peakBank, foot.getWorldQuaternion(new Quaternion()).angleTo(startFoot));
    packTravel = Math.max(packTravel, pack.quaternion.angleTo(startPack));
    shadows.forEach((shadow, index) => {
      const at = shadow.getWorldPosition(new Vector3());
      assert.ok(Math.abs(at.x - ankles[index]!.x) < .005 && at.y < .01 && at.y > 0);
    });
  }
  assert.ok(widest < .78 && widest > .45, `ankle separation ${widest}`);
  assert.ok(peakBank > .15 && peakBank < .5, `boot rotation ${peakBank}`);
  assert.ok(packTravel > .02 && packTravel < .12, `pack rotation ${packTravel}`);
  animation.die(1, 0, false);
  assert.ok(shadows.every(shadow => !shadow.visible));
  animation.dispose();
  assert.ok(shadows.every(shadow => !shadow.parent));
});

test("the barrel tracks height and heading and drops on patrol with a permanent support grip", async () => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  const heading = 1.2;
  root.rotation.y = heading + Math.PI / 2;
  root.position.set(-4, 1.4, 9);
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const hand = () => muzzle.worldToLocal(scene.getObjectByName("Hand_L")!.getWorldPosition(new Vector3()));
  const rest = hand();
  const direction = () => new Vector3(1, 0, 0).applyQuaternion(muzzle.getWorldQuaternion(new Quaternion()));
  const pose = { engaged: true, aimPitch: 0, aimYaw: 0, distance: 5 };
  const tick = () => animation.update(root.position, heading, 1 / 60, true, undefined, 5, pose);
  const settle = () => { for (let i = 0; i < 60; i++) tick(); };
  for (const [pitch, yaw] of [[0,0], [.22,.3], [-.18,-.24]] as const) {
    pose.aimPitch = pitch;
    pose.aimYaw = yaw;
    settle();
    const target = new Vector3(-Math.sin(heading+yaw), Math.tan(pitch), -Math.cos(heading+yaw))
      .multiplyScalar(pose.distance).add(root.position);
    target.y += 1.5;
    const bore = new Ray(muzzle.getWorldPosition(new Vector3()), direction());
    assert.ok(bore.distanceToPoint(target) < .1, `barrel missed by ${bore.distanceToPoint(target)}`);
    assert.ok(hand().distanceTo(rest) < .001);
  }
  pose.engaged = false;
  settle();
  assert.ok(direction().y < -.15);
  for (let i = 0; i < 120; i++) {
    tick();
    assert.ok(hand().distanceTo(rest) < .001);
  }
  pose.engaged = true;
  pose.aimPitch = pose.aimYaw = 0;
  settle();
  assert.ok(hand().distanceTo(rest) < .001 && Math.abs(direction().y) < .05);
  animation.dispose();
});

test("rifle, barrel and both grips stay aligned as the shoulders turn and absorb bursts", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const barrel = scene.getObjectByName("MuzzleSocket")!;
  const chest = scene.getObjectByName("Chest")!;
  const gun = scene.getObjectByName("Raider_Rifle")!;
  assert.equal(scene.getObjectByName("Raider_Magazine"), undefined);
  assert.equal(scene.getObjectByName("Raider_Spent"), undefined);
  const relative = (node: Object3D) => barrel.worldToLocal(node.getWorldPosition(new Vector3()));
  const held = [gun, scene.getObjectByName("Hand_R")!, scene.getObjectByName("Hand_L")!];
  const rest = held.map(relative);
  const rifleAxis = () => chest.getWorldQuaternion(new Quaternion()).invert().multiply(barrel.getWorldQuaternion(new Quaternion()));
  const neutral = rifleAxis();
  for (const hz of [30, 60, 120]) {
    animation.reset();
    let peak = 0;
    for (let frame = 0; frame <= hz * 3; frame++) {
      const s = frame / hz;
      root.position.set(Math.sin(s*4) * .6, 0, -s * 1.7);
      const yaw = .45 * Math.sin(s * 4);
      root.rotation.y = yaw + Math.PI / 2;
      if (frame % Math.round(hz / 8) === 0) animation.shoot();
      const pose = { engaged: s < 2, aimPitch: .32 * Math.sin(s*4), aimYaw: .45 * Math.cos(s*4), distance: 5 };
      animation.update(root.position, yaw, 1 / hz, true, undefined, 5, pose);
      held.forEach((node, i) => {
        const error = relative(node).distanceTo(rest[i]!);
        assert.ok(error < .001, `${node.name} missed grip at ${hz} Hz, ${frame} by ${error} m`);
      });
      if (s < 2) peak = Math.max(peak, rifleAxis().angleTo(neutral));
    }
    assert.ok(peak > .045 && peak < .22, `independent shoulder movement ${peak}`);
  }
});

test("flinch spring peaks at 1 about 40 ms after a kick and is under 3% by 0.3 s", () => {
  const spring = new FlinchSpring();
  spring.kick();
  let peak = 0;
  let peakAt = 0;
  for (let t = 1; t <= 300; t++) {
    spring.step(.001);
    if (spring.value > peak) { peak = spring.value; peakAt = t / 1000; }
  }
  assert.ok(Math.abs(peak - 1) < 1e-3, `${peak}`);
  assert.ok(Math.abs(peakAt - FLINCH_PEAK_S) < .0011 && FLINCH_PEAK_S > .035 && FLINCH_PEAK_S < .045, `${peakAt}`);
  assert.ok(Math.abs(spring.value) < .03, `${spring.value}`);
  // The first lobe (the visible flinch) is over in roughly 0.1 s.
  const lobe = new FlinchSpring();
  lobe.kick();
  lobe.step(.12);
  assert.ok(lobe.value < .05);
});

test("flinch spring is frame-rate independent", () => {
  const at = (steps: number) => {
    const spring = new FlinchSpring();
    spring.kick();
    for (let i = 0; i < steps; i++) spring.step(.1 / steps);
    return spring.value;
  };
  for (const steps of [3, 6, 12, 15]) assert.ok(Math.abs(at(steps) - at(1)) < 1e-9, `${steps}`);
});

test("hit reaction leans along the shot and twists away from the shooter", () => {
  // Facing -Z (yaw 0), shot from the front travels +Z.
  const front = resolveHitReactionFrame(0, 0, 1, 1)!;
  // Positive rotation about the lean axis tips the up vector along the shot.
  const up = new Vector3(0, 1, 0).applyAxisAngle(new Vector3(front.leanAxisX, 0, front.leanAxisZ), .1);
  assert.ok(up.z > 0 && Math.abs(up.x) < 1e-12);
  // Head-on: the entry point's side picks the twist, else the fallback.
  assert.equal(front.twistSign, 1);
  assert.equal(resolveHitReactionFrame(0, 0, 1, 1, .2, 0)!.twistSign, -1);
  assert.equal(resolveHitReactionFrame(0, 0, 1, -1, -.2, 0)!.twistSign, 1);
  // Shooter on the right (+X) of a -Z-facing raider: forward turns toward -X.
  const side = resolveHitReactionFrame(0, -1, 0, -1)!;
  assert.equal(side.twistSign, 1);
  const forward = new Vector3(0, 0, -1).applyAxisAngle(new Vector3(0, 1, 0), side.twistSign * .1);
  assert.ok(forward.x < 0);
  assert.equal(resolveHitReactionFrame(0, 0, 0, 1), null);
});

test("raider flinch is an additive chest rotation on top of the sampled clip", () => {
  stubCanvasDocument();
  const { model, chest } = buildTestRaider();
  const animation = new RaiderAnimation(model, CLIP_NAMES.map((name) => new AnimationClip(name, 1, [])));
  const position = new Vector3();
  animation.update(position, 0, 1 / 60, true);
  const rest = worldUp(chest);
  const frame = resolveHitReactionFrame(0, 0, 1, 1)!;
  animation.hit(frame.leanAxisX, frame.leanAxisZ, frame.twistSign);
  let maxTilt = 0;
  let towardShot = 0;
  for (let i = 0; i < 6; i++) {
    animation.update(position, 0, 1 / 120, true);
    const upNow = worldUp(chest);
    const tilt = upNow.angleTo(rest);
    if (tilt > maxTilt) { maxTilt = tilt; towardShot = upNow.z - rest.z; }
  }
  assert.ok(Math.abs(maxTilt - FLINCH_PITCH_RAD) < .15 * FLINCH_PITCH_RAD, `${maxTilt * 180 / Math.PI} deg`);
  assert.ok(towardShot > 0, "the chest leans away from the shooter");
  for (let i = 0; i < 60; i++) animation.update(position, 0, 1 / 120, true);
  assert.ok(worldUp(chest).angleTo(rest) < .2 * Math.PI / 180, "the flinch settles and never compounds");
  animation.dispose();
});

test("the head lags the flinch and the knees absorb it without moving a planted boot", () => {
  stubCanvasDocument();
  const { model, chest, head } = buildTestRaider();
  const animation = new RaiderAnimation(model, CLIP_NAMES.map((name) => new AnimationClip(name, 1, [])));
  const pelvis = model.getObjectByName("Pelvis")!;
  const foot = model.getObjectByName("Foot_R")!;
  const position = new Vector3();
  animation.update(position, 0, 1 / 60, true);
  const atRest = foot.getWorldPosition(new Vector3());
  const restHeight = pelvis.position.y;
  animation.hit(1, 0, 1);
  for (let i = 0; i < 5; i++) animation.update(position, 0, 1 / 120, true);
  assert.ok(worldUp(chest).z - worldUp(head).z > .02);
  assert.ok(restHeight - pelvis.position.y > .005);
  assert.ok(foot.getWorldPosition(new Vector3()).distanceTo(atRest) < .001);
  for (let i = 0; i < 60; i++) animation.update(position, 0, 1 / 60, true);
  assert.ok(Math.abs(pelvis.position.y - restHeight) < .0001);
  assert.ok(worldUp(head).distanceTo(worldUp(chest)) < .001);
  animation.dispose();
});

test("raider death freezes live sampling and a headshot snaps the head back 15 deg until reset", () => {
  stubCanvasDocument();
  const { model, chest, head } = buildTestRaider();
  const animation = new RaiderAnimation(model, CLIP_NAMES.map((name) => new AnimationClip(name, 1, [])));
  const position = new Vector3();
  animation.update(position, 0, 1 / 60, true);
  const headRest = head.quaternion.clone();
  const headUp = worldUp(head);
  const shadow = model.children.find((child) => child instanceof Mesh && child.geometry instanceof PlaneGeometry) as Mesh;
  assert.ok(shadow, "contact shadow is parented to the model");
  assert.equal(shadow.visible, true, "grounded raider shows its contact shadow");
  const frame = resolveHitReactionFrame(0, 0, 1, 1)!;
  animation.die(frame.leanAxisX, frame.leanAxisZ, true);
  assert.equal(animation.isFrozen(), true);
  assert.equal(shadow.visible, false, "the shadow must not tip up with the falling body");
  const snapped = worldUp(head);
  assert.ok(Math.abs(snapped.angleTo(headUp) - HEADSHOT_HEAD_SNAP_RAD) < 1e-6);
  assert.ok(snapped.z > headUp.z, "the head is thrown back along the shot");
  const chestPose = chest.quaternion.clone();
  animation.hit(frame.leanAxisX, frame.leanAxisZ, 1);
  animation.update(new Vector3(0, 0, -.05), 0, 1 / 60, true);
  assert.ok(chest.quaternion.equals(chestPose), "no sampling or flinch after death");
  assert.equal(shadow.visible, false, "frozen update does not re-show the shadow");
  const shin = model.getObjectByName("Shin_L")!;
  const boot = model.getObjectByName("Foot_L")!;
  const ankleBefore = boot.quaternion.clone();
  const pelvis = model.getObjectByName("Pelvis")!;
  const kneeBefore = shin.quaternion.clone();
  const hipBefore = pelvis.position.y;
  animation.updateFall(.2);
  assert.ok(hipBefore - pelvis.position.y > .1, "hips yield before the root lands");
  assert.ok(kneeBefore.angleTo(shin.quaternion) > .25, "the knees bend under the torso");
  assert.ok(chestPose.angleTo(chest.quaternion) > .1, "torso folds independently of the root");
  const folded = shin.quaternion.clone();
  animation.updateFall(.2);
  assert.ok(folded.angleTo(shin.quaternion) < 1e-6, "the fall is sampled, not accumulated");
  model.rotation.x = 80 * Math.PI / 180;
  animation.updateFall(.4);
  assert.ok(ankleBefore.angleTo(boot.quaternion) < .001, "boots rotate with the falling shins");
  assert.ok(worldUp(boot).z > .4, "the heel releases from the standing pose");
  model.rotation.x = 0;
  animation.reset();
  assert.equal(animation.isFrozen(), false);
  assert.equal(shadow.visible, true, "reset restores the contact shadow");
  assert.ok(head.quaternion.angleTo(headRest) < 1e-9);
  animation.update(position, 0, 1 / 60, true);
  assert.ok(Math.abs(pelvis.position.y - hipBefore) < .0001);
  assert.ok(kneeBefore.angleTo(shin.quaternion) < .001);
  animation.dispose();
});
