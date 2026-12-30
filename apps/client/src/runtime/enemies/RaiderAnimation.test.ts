import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import type { SquadId } from "../combat/CombatKit";
import {
  AnimationClip, Bone, Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Ray, Skeleton,
  SkinnedMesh, Texture, Uint16BufferAttribute, Vector3, type Object3D,
} from "three";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { selectFall } from "./RaiderFall";
import { SquadUniform } from "./SquadUniform";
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
      assert.ok(Math.abs(motion.phase * .72 * motion.sideWeight - .11 * Math.abs(right!)) < 1e-10);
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
      if (speed === 1.1) assert.ok(Math.abs(speed / cadence - (forward! > 0 ? 1.35 : forward! < 0 ? 1.1 : .72)) < 1e-10);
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

const CLIP_NAMES = ["Idle", "PatrolForward", ...["Walk", "Run"].flatMap((gait) =>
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

test("a moving caller signals at the hood, keeps the trigger hand seated and regains the fore-end", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const left = scene.getObjectByName("Hand_L")!;
  const right = scene.getObjectByName("Hand_R")!;
  const head = scene.getObjectByName("Head")!;
  const grip = (hand: Object3D) => muzzle.worldToLocal(hand.getWorldPosition(new Vector3()));
  const trigger = grip(right), foreEnd = grip(left);
  for (const [hz, distance] of [[30, 16], [60, 4], [120, 4]] as const) {
    animation.reset();
    let previous: Vector3 | undefined;
    for (let frame = -hz / 2; frame <= Math.ceil(hz * 1.25); frame++) {
      const s = frame / hz, yaw = .2 * Math.sin(s * 3);
      root.position.set(.2 * Math.sin(s * 4), 0, -s * 1.8);
      root.rotation.y = yaw + Math.PI / 2;
      animation.update(root.position, yaw, 1 / hz, true, undefined, distance, {
        engaged: s < .7, distance, aimPitch: .22 * Math.cos(s * 4), aimYaw: .32 * Math.sin(s * 3),
        radioPhase: Math.max(0, s / 1.25),
      });
      const wrist = head.worldToLocal(left.getWorldPosition(new Vector3()));
      if (s >= .4 && s <= .8) {
        assert.ok(wrist.distanceTo(new Vector3(.144, -.014, -.252)) < .002);
        assert.ok(grip(left).distanceTo(foreEnd) > .25);
      }
      if (previous && s >= 0) assert.ok(wrist.distanceTo(previous) * hz < 3, "wrist jumped during call");
      previous = wrist;
      assert.ok(grip(right).distanceTo(trigger) < .001);
    }
    assert.ok(grip(left).distanceTo(foreEnd) < .001);
  }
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

test("raider death freezes live sampling and the headshot impulse follows the shot", () => {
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
  assert.ok(worldUp(head).angleTo(headUp) < 1e-6, "the killing frame keeps the live head pose");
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
  assert.equal(HEADSHOT_HEAD_SNAP_RAD, 6 * Math.PI / 180);
  let previous = 0;
  for (let i = 1; i <= 4; i++) {
    animation.updateFall(i / 120);
    // Isolate the neck impulse from the torso's own recoil.
    const carried = headUp.clone().applyQuaternion(chest.getWorldQuaternion(new Quaternion()));
    const snapped = worldUp(head);
    const impulse = snapped.angleTo(carried);
    assert.ok(snapped.z > carried.z, "the head is thrown back along the shot");
    assert.ok(impulse > previous && impulse - previous < HEADSHOT_HEAD_SNAP_RAD / 2);
    previous = impulse;
  }
  assert.ok(Math.abs(previous - HEADSHOT_HEAD_SNAP_RAD) < 1e-6);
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

test("the installed raider releases the rifle, lands along the hit and returns to its live grip", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const position = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  const gun = scene.getObjectByName("Raider_Rifle") as Mesh;
  const grip = gun.position.clone();
  for (const [x, z, side, headshot] of [[0, 1, 1, false], [0, 1, -1, true], [1, 0, -1, false], [0, -1, 1, false]] as const) {
    animation.reset();
    assert.ok(gun.position.distanceTo(grip) < 1e-6);
    animation.update(root.position, 0, 1 / 60, true);
    const start = position("Pelvis");
    animation.die(z, -x, headshot, side);
    animation.updateFall(.2);
    assert.ok(start.y - position("Pelvis").y > .12);
    assert.ok(position("Head").y > 1.1);
    animation.updateFall(.8);
    const head = position("Head");
    assert.ok(head.y > .09 && head.y < .46);
    assert.ok(head.x * x + head.z * z > .6, "shoulders fall along the shot");
    assert.ok(position("Hand_L").y < .25 && position("Hand_R").y < .25);
    assert.ok(root.position.lengthSq() === 0, "visual root never sinks");
    root.updateMatrixWorld(true);
    const points = Array.from({ length: gun.geometry.attributes.position!.count }, (_, i) =>
      gun.getVertexPosition(i, new Vector3()).applyMatrix4(gun.matrixWorld));
    const floor = Math.min(...points.map(p => p.y));
    assert.ok(Math.abs(floor) < .02 && points.every(p => p.y < .12), "rifle rests on its side");
    for (const name of ["Raider_Low", "Raider_High"]) {
      const mesh = scene.getObjectByName(name) as SkinnedMesh;
      mesh.skeleton.update();
      const bind = mesh.geometry.attributes.position!;
      const vertices = Array.from({ length: bind.count }, (_, i) =>
        mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld));
      const bottom = Math.min(...vertices.map(p => p.y));
      assert.ok(Math.abs(bottom) < .045, name + " floor contact " + bottom);
      // A glove vertex bound to the mask pulled a 70 cm spike out of the wrist.
      const indices = mesh.geometry.index!;
      const a = new Vector3(), b = new Vector3();
      let stretch = 0;
      for (let i = 0; i < indices.count; i++) {
        const j = indices.getX(i), k = indices.getX(i % 3 === 2 ? i - 2 : i + 1);
        if (bind.getY(j) < 1.1) continue;
        const length = a.fromBufferAttribute(bind, j).distanceTo(b.fromBufferAttribute(bind, k));
        stretch = Math.max(stretch, vertices[j]!.distanceTo(vertices[k]!) - length);
      }
      assert.ok(stretch < .20, name + " upper body stretch " + stretch);
    }
    animation.updateFall(.33);
    animation.updateFall(.8);
    assert.ok(position("Head").distanceTo(head) < 1e-6, "no dependence on intermediate frames");
  }
});

test("a crate correction before rifle release gives the same drop at 120 Hz and on direct seek", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const world = new WorldColliders([{
    id: "crate", kind: "prop", min: { x: -2, y: 0, z: -1.05 }, max: { x: 2, y: .75, z: -.45 },
  }], { x: -8, y: -8, w: 16, h: 16 });
  for (let i = -48; i <= 0; i++) {
    root.position.z = -2.8 * i / 60;
    animation.update(root.position, 0, 1 / 60, true, world.traversalSurfaces, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  }
  const gun = scene.getObjectByName("Raider_Rifle")!;
  const at = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  const grip = gun.worldToLocal(at("Hand_R"));
  animation.die(-1, 0, false, 1, 1.22, world);
  animation.updateFall(1.25);
  const rest = at("MuzzleSocket");
  for (let tick = 1; tick <= 150; tick++) {
    animation.updateFall(tick / 120);
    if (tick === 13) {
      const held = at("MuzzleSocket");
      animation.updateFall(tick / 120);
      assert.ok(held.distanceTo(at("MuzzleSocket")) < 1e-6);
      assert.ok(grip.distanceTo(gun.worldToLocal(at("Hand_R"))) < .001);
    }
  }
  assert.ok(rest.distanceTo(at("MuzzleSocket")) < 1e-6, "sampling the last held frame changed the drop");
});

test("the struck region leads the reaction while the feet stay planted", () => {
  stubCanvasDocument();
  for (const hz of [30, 60, 120]) {
    const impact = (zone: "legs" | "body" | "head") => {
      const { model, chest, head } = buildTestRaider();
      const animation = new RaiderAnimation(model, CLIP_NAMES.map(name => new AnimationClip(name, 1, [])));
      const foot = model.getObjectByName("Foot_R")!;
      const hips = model.getObjectByName("Pelvis")!;
      const tick = () => animation.update(model.position, 0, 1 / hz, true);
      tick();
      const start = foot.getWorldPosition(new Vector3());
      const height = hips.position.y;
      let drop = 0, twist = 0, snap = 0;
      animation.hit(1, 0, 1, zone);
      for (let frame = 0; frame < hz / 2; frame++) {
        tick();
        drop = Math.max(drop, height - hips.position.y);
        twist = Math.max(twist, chest.quaternion.angleTo(new Quaternion()));
        snap = Math.max(snap, worldUp(head).z);
        assert.ok(foot.getWorldPosition(new Vector3()).distanceTo(start) < .001);
      }
      assert.ok(Math.abs(hips.position.y - height) < .001);
      animation.dispose();
      return { drop, twist, snap };
    };
    const legs = impact("legs"), torso = impact("body"), head = impact("head");
    assert.ok(legs.drop > torso.drop * 2);
    assert.ok(torso.twist > Math.max(head.twist, legs.twist) * 1.5);
    assert.ok(head.snap > torso.snap * 1.5);
  }
});

test("the installed rig distinguishes a walk, tucked run, aimed hold and braced fire", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const muzzle = scene.getObjectByName("MuzzleSocket")!;
  const hips = scene.getObjectByName("Pelvis")!;
  const hands = ["Hand_R", "Hand_L"].map(name => scene.getObjectByName(name)!);
  const grip = (hand: Object3D) => muzzle.worldToLocal(hand.getWorldPosition(new Vector3()));
  const rest = hands.map(grip);
  const sample = (speed: number, engaged: boolean, firing: boolean) => {
    let boreY = 0, hipY = 0;
    for (let frame = 0; frame < 90; frame++) {
      root.position.z -= speed / 60;
      if (firing && frame % 12 === 0) animation.shoot();
      animation.update(root.position, 0, 1/60, true, undefined, 5,
        { engaged, aimPitch: 0, aimYaw: 0, distance: 5 });
      hands.forEach((hand, i) => assert.ok(grip(hand).distanceTo(rest[i]!) < .001));
      if (frame < 30) continue;
      boreY += new Vector3(1, 0, 0).applyQuaternion(muzzle.getWorldQuaternion(new Quaternion())).y / 60;
      hipY += hips.getWorldPosition(new Vector3()).y / 60;
    }
    return { boreY, hipY };
  };
  const walk = sample(1, false, false);
  const run = sample(3.15, false, false);
  const aim = sample(0, true, false);
  const burst = sample(0, true, true);
  assert.ok(run.boreY < walk.boreY - .15);
  assert.ok(walk.boreY < aim.boreY - .1);
  assert.ok(burst.hipY < aim.hipY - .015);
  assert.ok(Math.abs(burst.boreY - aim.boreY) < .05);
});

// Ignore joint seams. Only compare faces whose three vertices belong to the same limb.
function limbFaces(mesh: SkinnedMesh, bone: string) {
  const { index, attributes: { skinIndex, skinWeight, position } } = mesh.geometry;
  const joint = mesh.skeleton.bones.findIndex(b => b.name === bone);
  const points = Array.from({ length: position!.count }, (_, i) => {
    let dominant = 0;
    for (let j = 1; j < 4; j++) {
      if (skinWeight!.getComponent(i, j) > skinWeight!.getComponent(i, dominant)) dominant = j;
    }
    if (skinIndex!.getComponent(i, dominant) === joint) return mesh.getVertexPosition(i, new Vector3());
  });
  const faces = [];
  for (let i = 0; i < (index?.count ?? points.length); i += 3) {
    const a = points[index?.getX(i) ?? i], b = points[index?.getX(i + 1) ?? i + 1], c = points[index?.getX(i + 2) ?? i + 2];
    if (a && b && c) faces.push({ a, b, c, bounds: new Box3().setFromPoints([a, b, c]) });
  }
  assert.ok(faces.length, `${mesh.name} has no faces for ${bone}`);
  return faces;
}

function limbsIntersect(mesh: SkinnedMesh, first: string, second: string) {
  const left = limbFaces(mesh, first), right = limbFaces(mesh, second);
  const ray = new Ray(), hit = new Vector3();
  const crosses = (from: Vector3, to: Vector3, { a, b, c }: typeof left[number]) => {
    ray.origin.copy(from);
    ray.direction.subVectors(to, from).normalize();
    return ray.intersectTriangle(a, b, c, false, hit) && hit.distanceToSquared(from) <= to.distanceToSquared(from);
  };
  for (const x of left) for (const y of right) {
    if (!x.bounds.intersectsBox(y.bounds)) continue;
    if (crosses(x.a, x.b, y) || crosses(x.b, x.c, y) || crosses(x.c, x.a, y)
      || crosses(y.a, y.b, x) || crosses(y.b, y.c, x) || crosses(y.c, y.a, x)) return true;
  }
  return false;
}

test("both raider meshes settle without boots, shins or hands cutting through the body", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group().add(scene);
  root.rotation.y = Math.PI / 2;
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const bounds = { x: -8, y: -8, w: 16, h: 16 };
  const flat = new WorldColliders([], bounds);
  const steps = new WorldColliders([], bounds, [-4, .30, .78, 1.26].map((z, i, edges) => ({
    id: String(i), zoneId: "t", kind: "flat" as const,
    rect: { x: -4, y: z, w: 8, h: (edges[i + 1] ?? 4) - z }, elevationM: i * .15,
  })));
  const overlaps: string[] = [];
  for (const [name, world, axis, headshot, pairs] of [
    ["headshot", flat, 1, true, [["Foot_L", "Thigh_L"], ["Hand_R", "Pack"]]],
    ["rear hit", flat, -1, false, [["Foot_R", "Foot_L"]]],
    ["stairs", steps, 1, false, [["Shin_R", "Shin_L"]]],
  ] as const) {
    animation.reset();
    for (let i = 0; i <= 48; i++) {
      animation.update(root.position, 0, 1 / 60, true, world.traversalSurfaces, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    animation.die(axis, 0, headshot, headshot ? -1 : 1, headshot ? 1.68 : 1.22, world);
    animation.updateFall(1.25);
    root.updateMatrixWorld(true);
    for (const detail of ["Raider_High", "Raider_Low"]) {
      const mesh = scene.getObjectByName(detail) as SkinnedMesh;
      mesh.skeleton.update();
      for (const [a, b] of pairs) {
        if (limbsIntersect(mesh, a, b)) overlaps.push(`${detail} ${name} ${a} intersects ${b}`);
      }
    }
  }
  assert.deepEqual(overlaps, []);
});

test("the fatal hit selects six distinct Blender actions", () => {
  assert.equal(selectFall(false, 1.2, 0, -1), "back");
  assert.equal(selectFall(true, 1.7, 0, -1), "snap");
  assert.equal(selectFall(false, .57, 0, -1), "knees");
  assert.equal(selectFall(false, 1.2, 3, -1), "stumble");
  assert.equal(selectFall(false, 1.2, 0, 0), "side");
  assert.equal(selectFall(false, 1.2, 0, 1), "fold");
});

test("all six falls carry the live aim through a stagger and settle without a spine snap", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const hips = scene.getObjectByName("Pelvis")!, head = scene.getObjectByName("Head")!;
  const chest = scene.getObjectByName("Chest")!;
  const chain = [hips, scene.getObjectByName("Spine")!, chest, head];
  const at = (bone: Object3D) => bone.getWorldPosition(new Vector3());
  for (const [name, degrees, height, speed] of [
    ["back", 0, 1.22, 0], ["snap", -15, 1.68, 0], ["knees", 0, .57, 0],
    ["side", 90, 1.22, 0], ["fold", 180, 1.22, 0], ["stumble", 0, 1.22, 3],
  ] as const) {
    animation.reset();
    for (let frame = -48; frame <= 0; frame++) {
      root.position.z = -speed * frame / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 3,
        { engaged: true, distance: 5, aimYaw: -.48, aimPitch: -.24 });
    }
    const angle = degrees * Math.PI / 180;
    const hit = resolveHitReactionFrame(0, Math.sin(angle), Math.cos(angle), 1)!;
    const start = at(hips), aim = chest.getWorldQuaternion(new Quaternion());
    const previous = chain.map(bone => bone.quaternion.clone());
    animation.die(hit.leanAxisX, hit.leanAxisZ, name === "snap", hit.twistSign, height);
    chain.forEach((bone, i) => assert.ok(bone.quaternion.equals(previous[i]!), name + " changed the killing frame"));
    let loaded = 0;
    for (let i = 1; i <= 120; i++) {
      animation.updateFall(i / 120);
      chain.forEach((bone, j) => {
        const last = previous[j]!;
        assert.ok(last.angleTo(bone.quaternion) < .15, name + " snapped " + bone.name + " at step " + i);
        last.copy(bone.quaternion);
      });
      if (i === 12) {
        loaded = start.y - at(hips).y;
        assert.ok(loaded > 0 && loaded < .08, name + " lost its stance too early");
        assert.ok(chest.getWorldQuaternion(new Quaternion()).angleTo(aim) < .3, name + " spun away from aim");
      }
      if (i === 24) assert.ok(start.y - at(hips).y > 2 * loaded, name + " did not buckle");
    }
    const rest = at(head);
    animation.updateFall(1.25);
    assert.ok(rest.y < .4 && rest.distanceTo(at(head)) < .025, name + " never settled");
  }
});

test("a stationary rear hit folds over one knee before the shoulder lands", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const at = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  for (let frame = -48; frame <= 0; frame++) {
    animation.update(root.position, 0, 1 / 60, true, undefined, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  }
  const start = at("Pelvis");
  animation.die(-1, 0, false, 1, 1.22);
  let trailing = at("Foot_L");
  for (let frame = 1; frame <= 18; frame++) {
    animation.updateFall(frame / 60);
    const next = at("Foot_L");
    assert.ok(next.z - trailing.z < .05, "the loose leg kicked back on frame " + frame);
    trailing = next;
  }
  assert.ok(at("Shin_L").y + .1 < at("Shin_R").y, "the knees give way separately");
  const boot = at("Foot_R");
  animation.updateFall(26 / 60);
  assert.ok(at("Pelvis").y < .39 && at("Head").y > .29, "the hips drop before the hood lands");
  const catchPoint = at("Head");
  assert.ok(at("Foot_R").distanceTo(boot) < .27, "the loaded boot kicked backward");
  for (const side of ["L", "R"]) {
    const thigh = at("Thigh_" + side), knee = at("Shin_" + side), foot = at("Foot_" + side);
    const flex = knee.clone().sub(thigh).angleTo(foot.sub(knee));
    assert.ok(flex > Math.PI / 4, "a stationary hit extended the " + side + " leg into a running stride");
  }
  animation.updateFall(30 / 60);
  const ribs = at("Chest"), hood = at("Head");
  animation.updateFall(1.25);
  assert.ok(ribs.y - at("Chest").y > .025 && hood.y - at("Head").y > .055,
    "the bracing arm yields after the hips land");
  assert.ok(catchPoint.z - at("Head").z > .075, "the shoulder carries forward over the hand");
  assert.ok(start.z - at("Pelvis").z < .6, "the stationary body launched forward");
  assert.ok(at("Shin_L").distanceTo(at("Shin_R")) < .95, "the resting knees spread too far apart");
});

test("the support grip opens first and the living rig resets both hands at both detail levels", async t => {
  const { scene, animations } = await loadRaider();
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const meshes = ["Raider_High", "Raider_Low"].map(name => scene.getObjectByName(name) as SkinnedMesh);
  const weights = (mesh: SkinnedMesh) => ["Release_L", "Release_R"].map(key =>
    mesh.morphTargetInfluences![mesh.morphTargetDictionary![key]!]);
  animation.update(scene.position, 0, 1 / 60, true);
  for (const mesh of meshes) assert.deepEqual(weights(mesh), [0, 0]);
  const gun = scene.getObjectByName("Raider_Rifle")!;
  const hand = scene.getObjectByName("Hand_R")!;
  const grip = () => gun.worldToLocal(hand.getWorldPosition(new Vector3()));
  const held = grip();
  animation.die(0, -1, false);
  animation.updateFall(.09);
  for (const mesh of meshes) {
    const [left, right] = weights(mesh);
    assert.ok(left! > .3 && right === 0);
  }
  assert.ok(grip().distanceTo(held) < .001);
  animation.updateFall(.42);
  assert.ok(grip().distanceTo(held) > .15);
  for (const mesh of meshes) assert.deepEqual(weights(mesh), [1, 1]);
  animation.reset();
  for (const mesh of meshes) assert.deepEqual(weights(mesh), [0, 0]);
});

test("a sprint carries through a frontal hit, low hits drop to the knees and cover deflects the trunk", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const at = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  for (let i = -36; i <= 0; i++) {
    root.position.z = -3 * i / 60;
    animation.update(root.position, 0, 1 / 60, true);
  }
  animation.die(1, 0, false);
  animation.updateFall(.1);
  assert.ok(at("Pelvis").z < -.16);
  animation.updateFall(.8);
  assert.ok(at("Head").z < -1.3);
  animation.reset();
  animation.update(root.position, 0, 1 / 60, true);
  animation.die(1, 0, false, 1, .57);
  animation.updateFall(.4);
  assert.ok(Math.min(at("Shin_R").y, at("Shin_L").y) < .19 && at("Head").y > .9);
  const wall = new WorldColliders([{
    id: "wall", kind: "wall", min: { x: -1.4, y: 0, z: .58 }, max: { x: 1.6, y: 2.15, z: .83 },
  }], { x: -5, y: -5, w: 10, h: 10 });
  animation.reset();
  animation.update(root.position, 0, 1 / 60, true);
  animation.die(1, 0, false, 1, 1.2, wall);
  for (let i = 1; i <= 60; i++) {
    animation.updateFall(i / 60);
    assert.ok(at("Head").z < .42 && at("Pelvis").z < .33);
  }
  const head = at("Head");
  assert.ok(Math.abs(head.x) < .35 && head.y > .55 && head.y < 1.05, "the pack supports a seated slump");
  assert.ok(at("Pelvis").y > .23 && at("Pelvis").y < .34);
  assert.ok(Math.min(at("Foot_L").z, at("Foot_R").z) < -.5);
  assert.ok(Math.abs(at("Thigh_L").y - at("Thigh_R").y) > .02, "one hip takes the load");
  animation.updateFall(1.25);
  assert.ok(head.distanceTo(at("Head")) < .015, "the supported torso settles before the cutoff");
  const resting = at("Head");
  animation.updateFall(2);
  assert.ok(resting.distanceTo(at("Head")) < 1e-6, "a resting body cannot drift");
  const side = new WorldColliders([{
    id: "side", kind: "wall", min: { x: .58, y: 0, z: -3 }, max: { x: 1, y: 2.15, z: 3 },
  }], { x: -5, y: -5, w: 10, h: 10 });
  animation.reset();
  animation.update(root.position, 0, 1 / 60, true);
  animation.die(0, -1, false, -1, 1.2, side, -.17);
  animation.updateFall(1);
  assert.ok(Math.abs(at("Head").z) > .7 && at("Head").y < .42, "a shoulder impact deflects along the wall");
});

test("One Tap drives the installed rig along the shot and yields to cover on the fall clock", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const at = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  const wall = new WorldColliders([{
    id: "wall", kind: "wall", min: { x:-3, y:0, z:.85 }, max: { x:3, y:3, z:.95 },
  }], { x:-5, y:-5, w:10, h:10 });
  const fall = (oneTap: boolean, speed = 0, headshot = false, world?: WorldColliders) => {
    animation.reset();
    for (let i = -36; i <= 0; i++) {
      root.position.z = speed * i / 60;
      animation.update(root.position, 0, 1 / 60, true);
    }
    animation.die(1, 0, headshot, 1, headshot ? 1.67 : 1.2, world, 0, oneTap);
    const start = at("Pelvis");
    let peak = 0;
    for (let i = 1; i <= 75; i++) {
      animation.updateFall(i / 60);
      const head = at("Head"), hips = at("Pelvis");
      peak = Math.max(peak, head.z, hips.z);
      assert.ok(hips.y > .12 && head.y > .10);
      if (world) assert.ok(head.z < .85 && hips.z < .85);
    }
    const resting = at("Pelvis");
    animation.updateFall(2);
    assert.ok(at("Pelvis").distanceTo(resting) < 1e-6);
    return { travel: resting.z - start.z, peak };
  };
  const ordinary = fall(false);
  const rail = fall(true);
  assert.ok(rail.travel > ordinary.travel + 1);
  for (const speed of [-4, 0, 4]) {
    for (const headshot of [true, false]) {
      const { travel, peak } = fall(true, speed, headshot);
      assert.ok(travel > 1 && peak < 3.8, JSON.stringify({speed, headshot, travel, peak}));
    }
  }
  fall(true, 4, true, wall);
  fall(true, 0, false, wall);
});

for (const squad of ["raiders", "british", "brazilian"] as const) {
  test(`both ${squad} meshes stay supported on walls, low cover, steps and ramps`, async t => {
    await checkFallSupport(squad, t);
  });
}

async function checkFallSupport(squad: SquadId, t: TestContext) {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  new SquadUniform(scene, "Hawk").setSquad(squad);
  animation.setSquad(squad);
  const bounds = { x: -8, y: -8, w: 16, h: 16 };
  const wall = { id: "back", kind: "wall" as const, min: { x: -3, y: 0, z: .58 }, max: { x: 3, y: 2.15, z: 1.18 } };
  const corner = { ...wall, id: "side", min: { x: .58, y: 0, z: -3 }, max: { x: 1.18, y: 2.15, z: 3 } };
  const crate = { ...wall, kind: "prop" as const, min: { ...wall.min, z: .45 }, max: { ...wall.max, y: .75 } };
  const ledge = (height: number, front: boolean) => new WorldColliders([{
    ...crate, min: { ...wall.min, z: front ? -1.33 : .58 }, max: { ...wall.max, y: height, z: front ? -.73 : 1.18 },
  }], bounds);
  const front = { ...wall, min: { ...wall.min, z: -2 }, max: { ...wall.max, z: -1.4 } };
  const stairs = Array.from({ length: 25 }, (_, i) => ({
    id: String(i), zoneId: "t", kind: "flat" as const,
    rect: { x: -8, y: (i - 12.5) * .46, w: 16, h: .46 }, elevationM: (i - 12) * .14,
  }));
  const terrace = [-4, .30, .78, 1.26].map((z, i, edges) => ({
    id: String(i), zoneId: "t", kind: "flat" as const,
    rect: { x: -4, y: z, w: 8, h: (edges[i + 1] ?? 4) - z }, elevationM: i * .15,
  }));
  const ramp = { id: "ramp", zoneId: "t", kind: "ramp" as const, axis: "y" as const, rect: bounds,
    startElevationM: -.8, endElevationM: .8 };
  const p = new Vector3();
  for (const [name, world, vx, vz, angle, height, strideFrames = 48] of [
    ["wall", new WorldColliders([wall], bounds), 0, 0, Math.PI / 6, 1.68],
    ["crate", new WorldColliders([crate], bounds), 0, 0, Math.PI / 6, 1.68],
    ["backpedal", ledge(.75, false), 0, 2.8, 0, 1.22],
    ["backpedal into dye vats", ledge(.9, false), 0, 2.8, 0, 1.22],
    ["sprint into low lip", ledge(.55, true), 0, -3, 0, 1.22],
    ["diagonal into low lip", ledge(.55, true), 2, -2, Math.PI, 1.22],
    ["sprint into crate", ledge(.75, true), 0, -3, 0, 1.22],
    ["sprint into dye vats", ledge(.9, true), 0, -3, 0, 1.22],
    ["blocked sprint", new WorldColliders([front], bounds), 0, -3, Math.PI, 1.68],
    ["corner", new WorldColliders([wall, corner], bounds), 2, 2, 0, 1.22],
    ["stairs", new WorldColliders([], bounds, stairs), 0, 0, 0, 1.22],
    ["terrace", new WorldColliders([], bounds, terrace), 0, 0, 0, 1.22],
    ["running knee drop", new WorldColliders([], bounds), 0, -3, 0, .57, 27],
    ["running headshot", new WorldColliders([], bounds), 0, -3.75, 0, 1.68, 27],
    ["ramp", new WorldColliders([], bounds, [ramp]), 0, -3, 0, 1.68],
  ] as const) {
    const floor = (z: number) => name === "terrace" ? (z < .30 ? 0 : z < .78 ? .15 : z < 1.26 ? .30 : .45)
      : name === "stairs" ? .14 * Math.round(z / .46) : name === "ramp" ? z * .1 : 0;
    animation.reset();
    for (let i = -strideFrames; i <= 0; i++) {
      root.position.set(vx * i / 60, floor(vz * i / 60), vz * i / 60);
      animation.update(root.position, 0, 1 / 60, true, world.traversalSurfaces, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    const hit = resolveHitReactionFrame(0, Math.sin(angle), Math.cos(angle), 1)!;
    animation.die(hit.leanAxisX, hit.leanAxisZ, height > 1.5, angle === Math.PI / 6 ? -1 : hit.twistSign, height, world);
    const knees = ["Shin_L", "Shin_R"].map(name => scene.getObjectByName(name)!);
    const previous = knees.map(b => b.getWorldPosition(new Vector3()));
    const cover = world.colliders.find(b => b.kind === "prop");
    const pelvis = scene.getObjectByName("Pelvis")!;
    const last = pelvis.getWorldPosition(new Vector3());
    const standing = last.y;
    const lead = scene.getObjectByName("Foot_L")!;
    const catchPoint = new Vector3();
    let lowestHip = standing;
    for (let frame = 1; frame <= 75; frame++) {
      const elapsed = frame / 60;
      animation.updateFall(elapsed);
      if (name === "terrace") {
        const height = pelvis.getWorldPosition(p).y;
        lowestHip = Math.min(lowestHip, height);
        assert.ok(height - lowestHip < .035, `step lifted the hips at frame ${frame}`);
      }
      if (name === "corner" && frame === 75) {
        const lean = pelvis.getWorldPosition(p).x - scene.getObjectByName("Head")!.getWorldPosition(p).x;
        assert.ok(lean > .15, "the shoulder releases down the open face of the corner");
        assert.ok(scene.getObjectByName("Hand_L")!.getWorldPosition(p).y < .22, "the outside glove drops past the knee");
      }
      if (cover) {
        pelvis.getWorldPosition(p);
        assert.ok(p.y <= standing + .01, `${name} lifted above standing height at frame ${frame}`);
        assert.ok(p.y - last.y < .04 && p.distanceTo(last) < .08, `${name} shoved the hips at frame ${frame}`);
        if (vz < 0 && frame >= 22) assert.ok(p.y - last.y < .015, `${name} bounced off the lip at frame ${frame}`);
        last.copy(p);
      }
      knees.forEach((knee, i) => {
        knee.getWorldPosition(p);
        assert.ok(p.distanceTo(previous[i]!) < .17, `${knee.name} jumped on ${name} at frame ${frame}`);
        previous[i]!.copy(p);
      });
      const backpedal = cover && vz > 0;
      if (backpedal && frame === 15) lead.getWorldPosition(catchPoint);
      if (backpedal && frame === 28) {
        assert.ok(Math.abs(lead.getWorldPosition(p).z - catchPoint.z) < .06, name + " dragged the planted heel");
      }
      if (![12, 21, 23, 28, 36, 75].includes(frame) && !(name === "stairs" && frame === 26) &&
          !(backpedal && frame === 15)) continue;
      root.updateMatrixWorld(true);
      if (backpedal && frame === 75) {
        const seat = scene.getObjectByName("Raider_ContactShadow_L")!;
        const heel = scene.getObjectByName("Raider_ContactShadow")!;
        const boot = scene.getObjectByName("Foot_R")!.getWorldPosition(new Vector3());
        assert.ok(seat.visible && seat.getWorldPosition(p).setY(last.y).distanceTo(last) < .08, name + " seat shadow");
        assert.ok(heel.visible && heel.getWorldPosition(p).setY(boot.y).distanceTo(boot) < .01, name + " heel shadow");
      }
      for (const detail of ["Raider_High", "Raider_Low"]) {
        const mesh = scene.getObjectByName(detail) as SkinnedMesh;
        mesh.skeleton.update();
        const support = vz < 0 ? "Chest" : "Pack";
        const { skinIndex, skinWeight } = mesh.geometry.attributes;
        let lowest = Infinity, depth = 0, back = -Infinity, gap = Infinity, palm = Infinity, heel = Infinity, seat = Infinity;
        let hood = Infinity, vest = Infinity, cheek = Infinity;
        for (let j = 0; j < mesh.geometry.attributes.position!.count; j++) {
          mesh.getVertexPosition(j, p).applyMatrix4(mesh.matrixWorld);
          lowest = Math.min(lowest, p.y - floor(p.z));
          back = Math.max(back, p.z);
          if (backpedal && mesh.skeleton.bones[skinIndex!.getX(j)]!.name === "Foot_R") heel = Math.min(heel, p.y);
          if (frame === 75 && skinWeight!.getX(j) > .5) {
            const bone = mesh.skeleton.bones[skinIndex!.getX(j)]!.name;
            if (bone === "Pelvis" || bone.startsWith("Thigh")) seat = Math.min(seat, p.y - floor(p.z));
            if (bone === "Head") hood = Math.min(hood, p.y - floor(p.z));
            if (bone === "Chest" || bone === "Spine") vest = Math.min(vest, p.y - floor(p.z));
            if (cover) {
              const distance = Math.hypot(Math.max(0, p.y - cover.maxY),
                Math.max(0, cover.minZ - p.z, p.z - cover.maxZ), Math.max(0, cover.minX - p.x, p.x - cover.maxX));
              if (bone === support) gap = Math.min(gap, distance);
              if (bone === "Head") cheek = Math.min(cheek, distance);
              if (bone.startsWith("Hand")) palm = Math.min(palm, distance);
            }
          }
          for (const b of world.colliders) {
            depth = Math.max(depth, Math.min(p.x - b.minX, b.maxX - p.x, p.z - b.minZ, b.maxZ - p.z, b.maxY - p.y));
          }
        }
        const label = `${detail} on ${name} at ${elapsed}s`;
        if (name === "terrace" && frame === 75) {
          assert.ok(Math.max(seat, vest, hood) < .045, `${label} unsupported hip, vest or hood ${seat}, ${vest}, ${hood}`);
        }
        if ((name === "running knee drop" || name === "running headshot") && frame === 75) {
          assert.ok(Math.max(vest, hood) < .03, `${label} propped on the outer thigh ${vest}, ${hood}`);
        }
        assert.ok(lowest > -.02 && lowest < .04, `${label} ground clearance ${lowest}`);
        assert.ok(depth < .015, `${label} penetration ${depth}`);
        if (backpedal && frame === 15) assert.ok(heel > .015 && heel < .08, label + " briefly unloads the trailing boot");
        if (backpedal && frame >= 28) assert.ok(heel < .02, label + " boot lands before the pelvis");
        if (elapsed === 1.25 && name === "wall") assert.ok(back > .55, label + " reaches the wall");
        if (frame === 75 && (backpedal || name === "wall" || name === "corner" || name === "crate")) {
          assert.ok(seat < (detail === "Raider_High" ? .01 : .02), `${label} seat floats by ${seat}m`);
        }
        if (cover && frame === 75) {
          assert.ok(gap < .02, `${label} unsupported ${vz < 0 ? "vest" : "pack"} by ${gap}m`);
          assert.ok(last.y < (vz < 0 ? cover.maxY - .06 : .34), label + " hips sink below the lip");
          if (vz < 0) {
            if (cover.maxY >= .75) assert.ok(cheek < .03, label + " hood floats above the lip by " + cheek);
            assert.ok(scene.getObjectByName("Head")!.getWorldPosition(p).z < -.62, label + " carries forward");
            assert.ok(palm < .04, `${label} both hands float above the lip by ${palm}m`);
          } else assert.ok(back < cover.minZ + .04, label + " slumps on the near side");
        }
      }
    }
    const foot = scene.getObjectByName("Foot_R")!;
    const rest = foot.getWorldPosition(new Vector3());
    animation.updateFall(.05);
    animation.updateFall(1.25);
    assert.ok(foot.getWorldPosition(p).distanceTo(rest) < .00001, name + " contact changed on replay");
  }
}

function bootVertices(mesh: SkinnedMesh, name: string): number[] {
  const { skinIndex, skinWeight, position } = mesh.geometry.attributes;
  const joint = mesh.skeleton.bones.findIndex(b => b.name === name);
  return Array.from({ length: position!.count }, (_, i) => i)
    .filter(i => skinIndex!.getX(i) === joint && skinWeight!.getX(i) > .9);
}

test("running hits pivot over a loaded sole without skating through the catch", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const mesh = scene.getObjectByName("Raider_High") as SkinnedMesh;
  const boots = ["Foot_L", "Foot_R"].map(name => bootVertices(mesh, name));
  const p = new Vector3();
  for (const headshot of [false, true]) {
    animation.reset();
    for (let i = -48; i <= 0; i++) {
      root.position.z = -3 * i / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    animation.die(1, 0, headshot, headshot ? 1 : -1, headshot ? 1.68 : 1.22);
    const last = boots.map(() => ({ index: -1, at: new Vector3() }));
    let contacts = 0;
    for (let frame = 0; frame <= 42; frame++) {
      animation.updateFall(frame / 60);
      root.updateMatrixWorld(true);
      mesh.skeleton.update();
      boots.forEach((indices, side) => {
        const contact = last[side]!;
        if (contact.index >= 0) {
          // Follow the same material point. Comparing two different lowest
          // vertices mistakes a heel-to-toe roll for a slide.
          mesh.getVertexPosition(contact.index, p).applyMatrix4(mesh.matrixWorld);
          if (Math.abs(p.y) < .012) {
            contacts++;
            assert.ok(Math.hypot(p.x - contact.at.x, p.z - contact.at.z) < .04, "boot slipped at " + frame);
          }
        }
        contact.index = -1;
        contact.at.y = .012;
        for (const j of indices) {
          mesh.getVertexPosition(j, p).applyMatrix4(mesh.matrixWorld);
          if (p.y < contact.at.y) { contact.index = j; contact.at.copy(p); }
        }
      });
    }
    assert.ok(contacts > 10, "the running fall kept a loaded boot");
  }
});

test("the loaded sole resists cumulative slip as the wall or ground takes the torso", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const mesh = scene.getObjectByName("Raider_High") as SkinnedMesh;
  const wall = new WorldColliders([{
    id: "wall", kind: "wall", min: { x: -1.4, y: 0, z: .58 }, max: { x: 1.6, y: 2.15, z: .83 },
  }], { x: -5, y: -5, w: 10, h: 10 });
  const graze = new WorldColliders([{
    id: "side", kind: "wall", min: { x: .58, y: 0, z: -1.5 }, max: { x: .83, y: 2.15, z: 1.5 },
  }], { x: -5, y: -5, w: 10, h: 10 });
  const ledge = new WorldColliders([{
    id: "ledge", kind: "prop", min: { x: -1.5, y: 0, z: -1.33 }, max: { x: 1.5, y: .75, z: -.73 },
  }], { x: -5, y: -5, w: 10, h: 10 });
  const stairs = new WorldColliders([], { x: -5, y: -5, w: 10, h: 10 },
    Array.from({ length: 4 }, (_, i) => ({
      id: String(i), zoneId: "t", kind: "flat" as const, elevationM: i * .15,
      rect: { x: -4, y: i ? .3 + (i - 1) * .48 : -4, w: 8, h: i ? .48 : 4.3 },
    })));
  for (const [name, x, z, twist, entry, world, first, last, headshot] of [
    ["Foot_L", 1, 0, -1, 0, undefined, 21, 25, true],
    ["Foot_L", 1, 0, -1, 0, undefined, 70, 75, true],
    ["Foot_L", 1, 0, 1, 0, stairs, 41, 47],
    ["Foot_L", 1, 0, 1, 0, ledge, 43, 53],
    ["Foot_R", 0, -1, -1, -.17, graze, 30, 34],
    ["Foot_L", 1, 0, -1, 0, wall, 26, 36],
    ["Foot_L", 0, -1, -1, -.17, undefined, 28, 37],
    ["Foot_R", -1, 0, 1, 0, undefined, 32, 49],
  ] as const) {
    animation.reset();
    for (let i = -48; i <= 0; i++) {
      root.position.z = world === ledge ? -3 * i / 60 : 0;
      animation.update(root.position, 0, 1 / 60, true, world?.traversalSurfaces, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    animation.die(x, z, !!headshot, twist, headshot ? 1.68 : 1.22, world, entry);
    const p = new Vector3(), previous = new Vector3();
    const at = (j: number) => mesh.getVertexPosition(j, p).applyMatrix4(mesh.matrixWorld);
    const pelvis = scene.getObjectByName("Pelvis")!;
    let contact = -1, travel = 0;
    for (let frame = first; frame <= last; frame++) {
      animation.updateFall(frame / 60);
      root.updateMatrixWorld(true);
      mesh.skeleton.update();
      if (world === graze) assert.ok(pelvis.getWorldPosition(p).y < .35, "wall contact lifted the hips");
      if (frame === first) {
        // Keep tracking this exact vertex, even if another edge rolls lower.
        let lowest = Infinity;
        for (const j of bootVertices(mesh, name)) {
          if (at(j).y < lowest) { lowest = p.y; contact = j; }
        }
      }
      at(contact);
      assert.ok(Math.abs(p.y) < .008, `${name} lost contact on frame ${frame}`);
      if (frame > first) travel += Math.hypot(p.x - previous.x, p.z - previous.z);
      previous.copy(p);
    }
    assert.ok(travel < (headshot ? .03 : .055), `${name} slid ${travel} m over frames ${first} to ${last}`);
  }
});

test("a backpedaling headshot into cover keeps the thigh and boot continuous at extension", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const world = new WorldColliders([{
    id: "crate", kind: "prop", min: { x: -2, y: 0, z: 1.4 }, max: { x: 2, y: .75, z: 2 },
  }], { x: -8, y: -8, w: 16, h: 16 });
  for (let i = -48; i <= 0; i++) {
    root.position.z = 3 * i / 60;
    animation.update(root.position, 0, 1 / 60, true, world.traversalSurfaces, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  }
  const bones = ["Thigh_R", "Thigh_L", "Foot_R", "Foot_L"].map(name => scene.getObjectByName(name)!);
  const previous = bones.map(bone => bone.getWorldQuaternion(new Quaternion()));
  const q = new Quaternion();
  const hit = resolveHitReactionFrame(0, 0, 1, 1)!;
  animation.die(hit.leanAxisX, hit.leanAxisZ, true, hit.twistSign, 1.68, world);
  const pelvis = scene.getObjectByName("Pelvis")!, p = new Vector3();
  let lowestHip = Infinity;
  for (let frame = 1; frame <= 75; frame++) {
    animation.updateFall(frame / 60);
    const height = pelvis.getWorldPosition(p).y;
    lowestHip = Math.min(lowestHip, height);
    assert.ok(height - lowestHip < .01, "the pack catch bounced the hips on frame " + frame);
    bones.forEach((bone, index) => {
      bone.getWorldQuaternion(q);
      const turn = q.angleTo(previous[index]!);
      assert.ok(turn < Math.PI / 6, `${bone.name} turned ${turn} rad on frame ${frame}`);
      previous[index]!.copy(q);
    });
  }
});

test("both legs keep the loaded knee hinge and release the ankle through deep falls", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const legs = ["R", "L"].map(side => {
    const foot = scene.getObjectByName("Foot_" + side)!, shin = foot.parent!;
    return { foot, shin, bind: foot.quaternion.clone() };
  });
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  for (const [degrees, speed, height, entry, frames = 48, maxKneeStep = .17] of [
    [0, 0, 1.22, .14], [90, 0, 1.22, -.14], [0, 0, .57, .14],
    [180, 0, 1.68, -.14], [135, 0, 1.22, .14], [225, 0, 1.22, -.14],
    [0, -3, 1.22, .14], [0, -3.75, 1.68, -.14], [225, -3, 1.68, -.14, 68],
    [135, 0, 1.22, -.14, 48, .12], [225, 0, 1.22, .14, 48, .12],
  ] as const) {
    animation.reset();
    for (let i = -frames; i <= 0; i++) {
      root.position.z = i * speed / 60;
      animation.update(root.position, 0, 1 / 60, true);
    }
    const checks = legs.map(({ foot, shin, bind }) => {
      const lower = () => foot.position.clone().applyQuaternion(shin.quaternion);
      const hinge = lower().cross(shin.position).normalize();
      const lastKnee = shin.getWorldPosition(new Vector3());
      const lastBoot = foot.getWorldQuaternion(new Quaternion());
      return () => {
        const axis = lower().cross(shin.position).normalize();
        assert.ok(axis.angleTo(hinge) < .01, shin.name + " changed bend plane");
        assert.ok(shin.position.angleTo(lower()) <= 150 * Math.PI / 180 + 1e-5, shin.name + " folded through the calf");
        assert.ok(foot.quaternion.angleTo(bind) < 1.1, foot.name + " folded against the shin");
        const knee = shin.getWorldPosition(new Vector3()), boot = foot.getWorldQuaternion(new Quaternion());
        assert.ok(lastKnee.distanceTo(knee) < maxKneeStep, shin.name + " jumped at " + degrees + " degrees");
        assert.ok(lastBoot.angleTo(boot) < Math.PI / 4, foot.name + " flipped");
        lastKnee.copy(knee);
        lastBoot.copy(boot);
      };
    });
    const angle = degrees * Math.PI / 180;
    const hit = resolveHitReactionFrame(0, Math.sin(angle), Math.cos(angle), 1, entry)!;
    animation.die(hit.leanAxisX, hit.leanAxisZ, height > 1.5, hit.twistSign, height, undefined, entry);
    for (let frame = 1; frame <= 75; frame++) {
      animation.updateFall(frame / 60);
      for (const check of checks) check();
    }
  }
});

test("knees stay continuous across shot angles and changes of stride", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const knees = ["Shin_R", "Shin_L"].map(name => scene.getObjectByName(name)!);
  const point = new Vector3();
  const arms = ["UpperArm_R", "UpperArm_L", "Forearm_R", "Forearm_L", "Hand_R", "Hand_L"]
    .map(name => scene.getObjectByName(name)!);
  const rotation = new Quaternion();
  for (const speed of [-3, 0, 2]) for (let degrees = 0; degrees < 360; degrees += 15) {
    animation.reset();
    for (let i = -36; i <= 0; i++) {
      root.position.z = i * speed / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 3, { engaged:true, distance:3, aimYaw:0, aimPitch:0 });
    }
    const angle = degrees * Math.PI / 180;
    const hit = resolveHitReactionFrame(0, Math.sin(angle), Math.cos(angle), 1)!;
    animation.die(hit.leanAxisX, hit.leanAxisZ, false, hit.twistSign);
    const previous = knees.map(b => b.getWorldPosition(new Vector3()));
    const last = arms.map(b => b.getWorldQuaternion(new Quaternion()));
    for (let i = 1; i <= 54; i++) {
      animation.updateFall(i / 60);
      arms.forEach((arm, index) => {
        arm.getWorldQuaternion(rotation);
        assert.ok(rotation.angleTo(last[index]!) < Math.PI / 4, `${arm.name} flipped on frame ${i}`);
        last[index]!.copy(rotation);
      });
      knees.forEach((knee, index) => {
        knee.getWorldPosition(point);
        const travel = point.distanceTo(previous[index]!);
        assert.ok(travel < .17, `${knee.name} moved ${travel} m at ${degrees} deg, ${speed} m/s on frame ${i}`);
        previous[index]!.copy(point);
      });
    }
  }
});

test("off-centre knee drops and headshots preserve support through contact and replay", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const at = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
  const limbs = ["Shin_L", "Shin_R", "Foot_L", "Foot_R"];
  const shot = (speed: number, frames: number, height: number, degrees: number, side: number) => {
    animation.reset();
    for (let i = -frames; i <= 0; i++) {
      root.position.z = i * speed / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    const angle = degrees * Math.PI / 180;
    const hit = resolveHitReactionFrame(0, Math.sin(angle), Math.cos(angle), 1, side, 0)!;
    animation.die(hit.leanAxisX, hit.leanAxisZ, height > 1.5, hit.twistSign, height, undefined, side);
    const previous = limbs.map(at);
    let impactZ: number | undefined;
    for (let frame = 1; frame <= 75; frame++) {
      animation.updateFall(frame / 60);
      if (impactZ === undefined && at("Head").y < .25) impactZ = at("Pelvis").z;
      limbs.forEach((name, i) => {
        const p = at(name);
        assert.ok(p.distanceTo(previous[i]!) < .17, `${name} jumped on frame ${frame} at ${degrees}°`);
        previous[i]!.copy(p);
      });
    }
    const hips = at("Pelvis");
    if (speed < 0) {
      assert.ok(impactZ !== undefined && impactZ - hips.z > .12, "slide carries the runner past shoulder impact");
    }
    const settled = [...limbs, "Head", "Hand_R", "MuzzleSocket"].map(at);
    animation.updateFall(.05);
    animation.updateFall(1.25);
    [...limbs, "Head", "Hand_R", "MuzzleSocket"].forEach((name, i) => {
      assert.ok(at(name).distanceTo(settled[i]!) < .00001, name + " changed with skipped frames");
    });
    return hips;
  };
  for (const side of [-.14, .14]) {
    const chest = shot(0, 48, 1.22, 0, side);
    const head = shot(0, 48, 1.68, 0, side);
    assert.ok(chest.z - head.z > .2, "the standing headshot collapses nearer its stance");
    shot(0, 48, .57, 0, side);
    shot(0, 48, 1.68, 135, side);
    shot(-3, 48, 1.22, 0, side);
    shot(-3, 68, 1.68, 0, side);
  }
});

test("falling arms keep the live elbow hinge and release the wrist without a flip", async t => {
  const { scene, animations } = await loadRaider();
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const up = new Vector3(0, 1, 0);
  const neutral = new Quaternion();
  for (const [x, z, speed, height] of [
    [1, 0, 0, 1.2], [-1, 0, 0, 1.2], [0, 1, 0, 1.2], [1, 0, 0, .57],
    [1, 0, -3, 1.2], [1, 0, 0, 1.68], [1, 0, -3, 1.68], [-1, 0, 2, 1.2],
  ] as const) {
    animation.reset();
    for (let i = -48; i <= 0; i++) {
      root.position.z = speed * i / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 3, { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    const arms = ["Hand_L", "Hand_R"].map(name => {
      const hand = scene.getObjectByName(name)!, elbow = hand.parent!;
      const axis = () => new Vector3().crossVectors(up, up.clone().applyQuaternion(elbow.quaternion)).normalize();
      const hinge = axis(), previous = elbow.quaternion.clone();
      const roll = hinge.clone().applyQuaternion(previous.clone().invert());
      return () => {
        const flex = up.angleTo(up.clone().applyQuaternion(elbow.quaternion));
        assert.ok(flex > .12 && flex < 2.58, elbow.name + " reached a hard stop");
        assert.ok(hinge.angleTo(axis()) < .01, elbow.name + " bent out of plane");
        assert.ok(roll.angleTo(axis().applyQuaternion(elbow.quaternion.clone().invert())) < .8, elbow.name + " twisted");
        assert.ok(previous.angleTo(elbow.quaternion) < .3, elbow.name + " snapped");
        assert.ok(hand.quaternion.angleTo(neutral) < .85, hand.name + " folded against the cuff");
        previous.copy(elbow.quaternion);
      };
    });
    animation.die(x, z, height > 1.5, 1, height);
    for (let frame = 1; frame <= 75; frame++) {
      animation.updateFall(frame / 60);
      for (const check of arms) check();
    }
  }
});

test("wall slumps unload the collarbones, release the grips and replay the same arm contacts", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const wall = new WorldColliders([{
    id: "wall", kind: "wall", min: { x: -2, y: 0, z: .58 }, max: { x: 2, y: 2, z: .83 },
  }], { x: -8, y: -8, w: 16, h: 16 });
  const bone = (name: string) => scene.getObjectByName(name)!;
  const arms = ["L", "R"].map(side => ({
    collar: bone("Shoulder_" + side), elbow: bone("Forearm_" + side), hand: bone("Hand_" + side),
  }));
  const grip = (hand: Object3D) => bone("Raider_Rifle").worldToLocal(hand.getWorldPosition(new Vector3()));
  const pose = () => arms.flatMap(({ collar, elbow, hand }) => [collar, elbow.parent!, elbow, hand])
    .map(node => node.getWorldQuaternion(new Quaternion()).normalize());
  const live = () => {
    animation.reset();
    for (let i = 0; i < 48; i++) animation.update(root.position, 0, 1 / 60, true, wall.traversalSurfaces, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  };
  live();
  const start = pose();
  const grips = arms.map(({ hand }) => grip(hand));
  const collars = arms.map(({ collar }) => collar.quaternion.clone());
  animation.die(1, 0, false, -1, 1.22, wall);
  animation.updateFall(.05);
  arms.forEach(({ hand }, i) => assert.ok(grip(hand).distanceTo(grips[i]!) < .001, hand.name + " slipped"));
  animation.updateFall(.5);
  const at = (name: string) => bone(name).getWorldPosition(new Vector3());
  const seat = at("Pelvis"), ribs = at("Chest"), hood = at("Head");
  animation.updateFall(1.25);
  assert.ok(seat.distanceTo(at("Pelvis")) < .025, "the seat stays planted once the hips land");
  assert.ok(ribs.x - at("Chest").x > .025, "the ribs continue to fold along the wall");
  assert.ok(hood.x - at("Head").x > .07 && hood.y - at("Head").y > .025, "the hood drops past the shoulder");
  const rest = pose();
  arms.forEach(({ collar }, i) => assert.ok(collar.quaternion.angleTo(collars[i]!) > .015, collar.name + " stayed rigid"));
  const up = new Vector3(0, 1, 0);
  const flex = arms.map(({ elbow }) => up.angleTo(up.clone().applyQuaternion(elbow.quaternion)));
  assert.ok(Math.max(...flex) > .45, "both elbows locked straight");
  for (const detail of ["Raider_High", "Raider_Low"]) {
    const mesh = bone(detail) as SkinnedMesh;
    for (const key of ["Release_L", "Release_R"]) {
      const weight = mesh.morphTargetInfluences![mesh.morphTargetDictionary![key]!]!;
      assert.ok(weight > .65 && weight < 1, key + " relaxed after opening");
    }
  }
  const matches = (expected: Quaternion[]) => pose().forEach((q, i) => assert.ok(q.angleTo(expected[i]!) < .0001, "replay mismatch at " + i + " " + q.angleTo(expected[i]!)));
  animation.updateFall(1.25);
  matches(rest);
  animation.updateFall(.05);
  for (let frame = 4; frame <= 75; frame++) animation.updateFall(frame / 60);
  matches(rest);
  live();
  matches(start);
});

test("released sleeves and gloves clear the pack during the roll and the floor on a knee drop", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const chest = scene.getObjectByName("Chest")!;
  const point = new Vector3(), pack = new Vector3();
  const skins = ["Raider_High", "Raider_Low"].map(name => {
    const mesh = scene.getObjectByName(name) as SkinnedMesh;
    const { skinIndex, skinWeight } = mesh.geometry.attributes;
    const vertices: number[] = [];
    for (let j = 0; j < skinIndex!.count; j++) {
      const bone = mesh.skeleton.bones[skinIndex!.getX(j)]!;
      if (skinWeight!.getX(j) > .5 && /^(Hand|Forearm)_/.test(bone.name)) vertices.push(j);
    }
    assert.ok(vertices.length > 0);
    return { mesh, vertices };
  });
  for (const [height, side] of [[1.68, -1], [1.22, 1], [.57, 1]] as const) {
    animation.reset();
    for (let i = 0; i <= 48; i++) animation.update(root.position, 0, 1 / 60, true, undefined, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    animation.die(1, 0, height > 1.5, side, height);
    for (const frame of [24, 27, 30, 32, 33, 34, 35, 36, 45, 75]) {
      animation.updateFall(frame / 60);
      root.updateMatrixWorld(true);
      // Interior of the installed pack, away from straps and cloth seams.
      chest.localToWorld(pack.set(-.32, .01, -.075));
      for (const { mesh, vertices } of skins) {
        mesh.skeleton.update();
        let floor = Infinity, distance = Infinity;
        for (const j of vertices) {
          mesh.getVertexPosition(j, point).applyMatrix4(mesh.matrixWorld);
          floor = Math.min(floor, point.y);
          distance = Math.min(distance, point.distanceTo(pack));
        }
        assert.ok(floor > -.02, mesh.name + " sleeve or glove sank on frame " + frame);
        assert.ok(distance > .16, mesh.name + " arm crossed the pack on frame " + frame);
      }
    }
  }
});

test("rewinding a sprint fall to frame zero restores the original stride before the first physics step", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  for (let i = -48; i <= 0; i++) {
    root.position.z = -3 * i / 60;
    animation.update(root.position, 0, 1 / 60, true, undefined, 3,
      { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
  }
  animation.die(1, 0, false, -1);
  const bones = ["Shin_L", "Shin_R", "Foot_L", "Foot_R", "MuzzleSocket"].map(name => scene.getObjectByName(name)!);
  const pose = () => bones.map(bone => bone.getWorldPosition(new Vector3()));
  const start = pose();
  animation.updateFall(.001);
  const paused = pose();
  animation.updateFall(1.25);
  const rest = pose();
  for (const [time, expected] of [[.001, paused], [.001, paused], [1.25, rest], [0, start], [0, start], [1.25, rest]] as const) {
    animation.updateFall(time);
    pose().forEach((p, i) => assert.ok(p.distanceTo(expected[i]!) < .00001, `${bones[i]!.name} moved on replay at ${time}`));
  }
});

test("mirrored knee drops and rear headshots clear the cuffs without a boot jump or skid", async t => {
  const { scene, animations } = await loadRaider();
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  const mesh = scene.getObjectByName("Raider_High") as SkinnedMesh;
  const legs = ["R", "L"].map(side => {
    const boot = scene.getObjectByName("Foot_" + side)!;
    return { boot, bindInverse: boot.quaternion.clone().invert(), sole: bootVertices(mesh, boot.name) };
  });
  const animation = new RaiderAnimation(scene, animations);
  t.after(() => animation.dispose());
  const p = new Vector3();
  for (const side of [-1, 1] as const) for (const rear of [false, true]) {
    animation.reset();
    for (let i = -48; i <= 0; i++) {
      animation.update(root.position, 0, 1 / 60, true, undefined, 3,
        { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 });
    }
    const previous = legs.map(({ boot }) => ({
      ankle: boot.getWorldPosition(new Vector3()), sample: new Vector3(), vertex: -1,
    }));
    animation.die(rear ? -1 : 1, 0, rear, side, rear ? 1.68 : .42, undefined, rear ? .14 * side : 0);
    for (let frame = 1; frame <= 75; frame++) {
      animation.updateFall(frame / 60);
      root.updateMatrixWorld(true);
      mesh.skeleton.update();
      legs.forEach(({ boot, bindInverse, sole }, i) => {
        const last = previous[i]!, shin = boot.parent!;
        const label = boot.name + " at " + frame;
        const flex = shin.position.angleTo(boot.position.clone().applyQuaternion(shin.quaternion));
        assert.ok(flex <= 126.01 * Math.PI / 180, label + " folded into the thigh");
        const ankle = boot.rotation.clone().setFromQuaternion(bindInverse.clone().multiply(boot.quaternion), "XYZ");
        assert.ok(ankle.x >= -1.081 && ankle.x <= .551 && Math.abs(ankle.y) <= .391 && Math.abs(ankle.z) <= .361,
          label + " exceeded the local ankle limits");
        boot.getWorldPosition(p);
        assert.ok(last.ankle.distanceTo(p) < .17, label + " jumped");
        last.ankle.copy(p);
        if (rear) return;
        if (last.vertex >= 0) {
          mesh.getVertexPosition(last.vertex, p).applyMatrix4(mesh.matrixWorld);
          if (Math.abs(p.y) < .012) assert.ok(p.distanceTo(last.sample) < .04, label + " slid");
        }
        last.vertex = -1;
        last.sample.y = .012;
        for (const j of sole) {
          mesh.getVertexPosition(j, p).applyMatrix4(mesh.matrixWorld);
          if (p.y < last.sample.y) { last.vertex = j; last.sample.copy(p); }
        }
      });
    }
  }
});
