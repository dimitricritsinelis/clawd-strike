import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Euler, Group, MathUtils, Mesh, MeshStandardMaterial, Quaternion, Ray, SkinnedMesh, Texture, Triangle, Vector3, type BufferGeometry } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { SquadRifle } from "./SquadRifle";
import { SquadUniform } from "./SquadUniform";
import { RaiderAnimation } from "./RaiderAnimation";
import { RAIDER_CROUCH_DROP_M } from "./enemyDimensions";
import { isEnemyHeadHeight } from "../combat/enemyHitZone";

async function loadRig() {
  // Exercise the installed rig and rigid soles. Only texture decoding and
  // drawing the contact shadows need browser stand-ins.
  const context = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => context }) } });
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const root = new Group();
  root.rotation.y = Math.PI / 2;
  root.add(scene);
  // Save the bind frames before the mixer samples Idle.
  const joints = ["Foot_R", "Foot_L", "Hand_R", "Hand_L"].map(name => {
    const tip = root.getObjectByName(name)!, joint = tip.parent!;
    const hinge = () => tip.position.clone().applyQuaternion(joint.quaternion).cross(joint.position).normalize();
    return { tip, joint, hinge, bind: hinge(), rest: tip.quaternion.clone() };
  });
  const spineBind = root.getObjectByName("Spine")!.getWorldQuaternion(new Quaternion());
  return { root, animation: new RaiderAnimation(scene, animations), joints, spineBind };
}

test("the assault stance bends the installed knees over planted soles and lifts both boots during a jump", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const point = (name: string) => root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const grips = joints.slice(2).map(({ tip }) => muzzle.worldToLocal(point(tip.name)));
  const pose = { engaged: true, distance: 8, aimPitch: 0, aimYaw: 0, crouch: 0, jump: 0 };
  for (const hz of [30, 60, 120]) {
    root.position.set(0, 0, 0);
    animation.reset();
    for (let i = -hz / 2; i <= hz * 1.5; i++) {
      const s = i / hz;
      pose.crouch = MathUtils.smoothstep(s, 0, .16) * (1 - MathUtils.smoothstep(s, .65, .84));
      pose.jump = Math.max(0, (s - 1) * 2);
      root.position.y = 2.5 * pose.jump * (1 - pose.jump);
      const drop = RAIDER_CROUCH_DROP_M * pose.crouch;
      pose.aimPitch = Math.atan2(drop - root.position.y, pose.distance);
      const airborne = root.position.y > 0;
      animation.update(root.position, 0, 1 / hz, !airborne, undefined, 8, pose);
      if (i < 0) continue;
      assert.ok(!animation.stepped, "no phantom footsteps from a stationary crouch or in midair");
      const headY = point("Head").y + .095;
      assert.ok(isEnemyHeadHeight(headY, root.position.y, drop));
      assert.ok(headY < root.position.y + 1.8 - drop);
      for (const [index, { tip, hinge, bind }] of joints.entries()) {
        assert.ok(hinge().angleTo(bind) < .001);
        if (index >= 2) assert.ok(muzzle.worldToLocal(point(tip.name)).distanceTo(grips[index - 2]!) < .001);
      }
      for (const leg of animation["legs"]) {
        const low = Math.min(...leg.solePoints.map(v => v.clone().applyMatrix4(leg.foot.matrixWorld).y));
        if (!airborne) assert.ok(Math.abs(low) < .001, "rolling heel kept its toe planted");
        else if (pose.jump > .44 && pose.jump < .54) assert.ok(low > root.position.y + .06);
      }
      if (s > .28 && s < .65) {
        const ray = new Ray(point(muzzle.name), new Vector3(1, 0, 0).applyQuaternion(muzzle.getWorldQuaternion(new Quaternion())));
        assert.ok(ray.distanceToPoint(new Vector3(0, 1.5, -8)) < .06);
      }
    }
  }
});

test("knees and elbows flex on their bind hinges while aiming, carrying and changing direction", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const barrel = root.getObjectByName("MuzzleSocket")!;
  const grips = joints.slice(2).map(({ tip }) => barrel.worldToLocal(tip.getWorldPosition(new Vector3())));
  const pose = { engaged: true, distance: 5, aimPitch: 0, aimYaw: 0 };
  for (const [vx, vz, engaged] of [[1.9, 0, true], [0, -3.15, false], [-1.6, 1.2, true]] as const) {
    pose.engaged = engaged;
    for (let i = 0; i < 100; i++) {
      root.position.x += vx / 60;
      root.position.z += vz / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 5, pose);
      for (const [index, { tip, joint, hinge, bind, rest }] of joints.entries()) {
        const error = hinge().angleTo(bind);
        assert.ok(error < .001, `${joint.name} bent off axis by ${error} rad`);
        if (index >= 2) {
          const grip = barrel.worldToLocal(tip.getWorldPosition(new Vector3()));
          assert.ok(grip.distanceTo(grips[index - 2]!) < .001, `${tip.name} slipped off the rifle`);
          assert.ok(tip.quaternion.angleTo(rest) < .72, `${tip.name} twisted around the grip`);
        }
      }
      if (engaged && i > 40) {
        const target = root.position.clone().add(new Vector3(0, 1.5, -pose.distance));
        const ray = new Ray(barrel.getWorldPosition(new Vector3()),
          new Vector3(1, 0, 0).applyQuaternion(barrel.getWorldQuaternion(new Quaternion())));
        assert.ok(ray.distanceToPoint(target) < .06, "weight transfer pulled the barrel off target");
      }
    }
  }
});

test("the defensive pause loads the legs toward cover without moving the boots, sights or first footfall", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const point = (name: string) => root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const feet = joints.slice(0, 2);
  for (const hz of [30, 60, 120]) for (const side of [-1, 1]) {
    const distance = side > 0 ? 4.5 : 14;
    const sample = (anticipate: boolean) => {
      root.position.set(0, 0, 0);
      animation.reset();
      const contacts: number[] = [];
      const boots: Vector3[] = [];
      const pose = { engaged: true, distance, aimYaw: 0, aimPitch: 0 };
      const target = { x: side * 1.65, z: .55 };
      const travel = new Vector3(target.x, 0, target.z).normalize();
      const pelvis = new Vector3(), head = new Vector3();
      for (let frame = -hz / 2; frame < hz; frame++) {
        const time = frame / hz;
        root.position.addScaledVector(travel, Math.min(3.2, Math.max(0, (time - .4) * 14)) / hz);
        const waiting = time >= 0 && time < .4;
        animation.update(root.position, 0, 1 / hz, true, undefined, distance, {
          ...pose, dashTarget: anticipate && waiting ? target : null,
        });
        if (animation.stepped) contacts.push(frame);
        if (frame === -1) for (const { tip } of feet) boots.push(point(tip.name));
        if (waiting) {
          assert.equal(animation.motion.phase, 0);
          assert.ok(!animation.stepped);
          feet.forEach(({ tip }, i) => assert.ok(point(tip.name).distanceTo(boots[i]!) < .001));
          const ray = new Ray(point(muzzle.name), new Vector3(1, 0, 0).applyQuaternion(muzzle.getWorldQuaternion(new Quaternion())));
          assert.ok(ray.distanceToPoint(new Vector3(0, 1.5, -distance)) < .06);
          pelvis.copy(point("Pelvis"));
          head.copy(point("Head"));
        }
      }
      return { pelvis, head, contacts };
    };
    const idle = sample(false), ready = sample(true);
    const shift = ready.pelvis.sub(idle.pelvis);
    assert.ok(shift.y < -.025 && shift.y > -.045 && side * shift.x > .02);
    assert.ok(side * (ready.head.x - idle.head.x) > .035 && ready.head.distanceTo(idle.head) < .08);
    assert.ok(ready.contacts.length > 0);
    assert.deepEqual(ready.contacts, idle.contacts);
  }
});

test("braking into a burst settles the hips and keeps both grips through recoil", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const pelvis = root.getObjectByName("Pelvis")!;
  const grips = joints.slice(2).map(({ tip }) => {
    const grip = () => muzzle.worldToLocal(tip.getWorldPosition(new Vector3()));
    return { grip, rest: grip() };
  });
  for (const hz of [30, 60, 120]) {
    animation.reset();
    root.position.set(0, 0, 0);
    let height = 0, peakPitch = 0;
    for (let i = -hz; i <= hz; i++) {
      root.position.x += Math.min(2.8, Math.max(0, -14 * i / hz)) / hz;
      animation.update(root.position, 0, 1 / hz, true, undefined, 6,
        { engaged: true, distance: 6, aimYaw: 0, aimPitch: 0 });
      if (i >= 0 && i < hz * .4 && i % Math.round(hz / 8) === 0) animation.shoot();
      if (i >= 0) {
        const barrel = new Vector3(1, 0, 0).applyQuaternion(muzzle.getWorldQuaternion(new Quaternion()));
        peakPitch = Math.max(peakPitch, barrel.y);
        if (i === hz) assert.ok(peakPitch - barrel.y > .025, "missing kick or recovery");
      }
      const y = pelvis.getWorldPosition(new Vector3()).y;
      if (i >= -hz / 5) {
        assert.ok(Math.abs(y - height) * hz < 1.5, `hip snap at ${hz} Hz frame ${i}`);
        for (const { grip, rest } of grips) assert.ok(grip().distanceTo(rest) < .001);
      }
      height = y;
    }
  }
});

test("a running hit loads the struck shoulder first, then the rifle and pack settle over the same step", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const pack = root.getObjectByName("Pack")!;
  const point = (name: string) => root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const hands = joints.slice(2).map(({ tip }) => ({ tip, grip: muzzle.worldToLocal(point(tip.name)) }));
  const pose = { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 };
  for (const hz of [30, 60, 120]) for (const squad of ["british", "raiders", "brazilian"] as const) {
    animation.setSquad(squad);
    const run = (side: 0 | 1 | -1) => {
      animation.reset();
      const frames = [];
      for (let i = -hz; i <= hz / 2; i++) {
        root.position.z = -1.75 * i / hz;
        if (side && i === 0) animation.hit(1, 0, side);
        animation.update(root.position, 0, 1 / hz, true, undefined, hz === 30 ? 15 : 5, pose);
        if (i < 0) continue;
        for (const { tip, grip } of hands) assert.ok(muzzle.worldToLocal(point(tip.name)).distanceTo(grip) < .001);
        frames.push({
          barrel: point(muzzle.name), hips: point("Pelvis"), pack: pack.quaternion.clone(),
          left: point("UpperArm_L").z, right: point("UpperArm_R").z, step: animation.stepped,
        });
      }
      return frames;
    };
    const free = run(0);
    for (const side of [1, -1] as const) {
      const hit = run(side);
      const early = hz / 30, late = hz / 10;
      const shoulder = side === 1 ? "left" : "right";
      assert.ok(hit[early]![shoulder] - free[early]![shoulder] > .065);
      assert.ok((free[early]!.barrel.x - hit[early]!.barrel.x) * side > .065);
      assert.ok(free[early]!.hips.y - hit[early]!.hips.y > .008);
      assert.ok(free[late]!.barrel.y - hit[late]!.barrel.y > .035);
      assert.ok(hit[late]!.pack.angleTo(free[late]!.pack) > .012);
      assert.ok(hit.at(-1)!.barrel.distanceTo(free.at(-1)!.barrel) < .003);
      assert.ok(hit.at(-1)!.pack.angleTo(free.at(-1)!.pack) < .006);
      assert.deepEqual(hit.map(f => f.step), free.map(f => f.step));
    }
  }
});

test("a fatal interruption carries the radio gesture or a hit on reversal into a wall slump", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const wall = new WorldColliders([{
    id: "wall", kind: "prop", min: { x: -3, y: 0, z: .58 }, max: { x: 3, y: 2.5, z: 1.5 },
  }], { x: -8, y: -8, w: 16, h: 16 });
  const point = (name: string) => root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const hand = root.getObjectByName("Hand_L")!;
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const foreEnd = muzzle.worldToLocal(point(hand.name));
  // Interrupt the 1.25 s gesture on the way up, at the hood and on the
  // way down. The fourth case takes a nonlethal hit at zero lateral speed.
  for (const hz of [30, 60, 120]) for (const callTime of [1 / 6, .6, 1.1, 0]) {
    animation.reset();
    root.position.set(0, 0, 0);
    const distance = hz === 30 ? 14 : 4.5;
    const previous = new Vector3();
    for (let i = -hz; i <= Math.round((callTime || .1) * hz); i++) {
      if (callTime) root.position.x = .6 * (i / hz - callTime);
      else {
        root.position.x += Math.max(-2, Math.min(2, -14 * i / hz)) / hz;
        if (i === 0) animation.hit(1, 0, 1);
      }
      animation.update(root.position, 0, 1 / hz, true, wall.traversalSurfaces, distance,
        { engaged: true, distance, aimYaw: 0, aimPitch: 0, radioPhase: callTime ? Math.max(0, i / hz / 1.25) : 0 });
      const wrist = point(hand.name);
      if (i >= 0) assert.ok(wrist.distanceTo(previous) * hz < 6, "wrist jumped before the fatal hit");
      previous.copy(wrist);
    }
    const gap = muzzle.worldToLocal(point(hand.name)).distanceTo(foreEnd);
    assert.ok(callTime ? gap > .25 : gap < .001);
    const tracked = ["Hand_L", "Hand_R", "Head", "Pelvis", "Foot_L", "Foot_R"];
    const last = tracked.map(point);
    const wrist = hand.quaternion.clone();
    animation.die(1, 0, false, 1, 1.2, wall);
    for (let i = 0; i <= 1.3 * hz; i++) {
      if (i) animation.updateFall(i / hz);
      const label = `${hz} Hz, call time ${callTime}, frame ${i}`;
      tracked.forEach((name, j) => {
        const now = point(name);
        const speed = name.startsWith("Hand") ? 8 : name.startsWith("Foot") ? 6 : 5;
        assert.ok(now.distanceTo(last[j]!) < (i ? speed / hz : .0001), `${name} jumped at ${label}`);
        assert.ok(now.z < .58, `${name} crossed the wall at ${label}`);
        last[j]!.copy(now);
      });
      assert.ok(wrist.angleTo(hand.quaternion) < (i ? 11 / hz : .0001), `wrist flipped at ${label}`);
      wrist.copy(hand.quaternion);
    }
    assert.ok(point("Pelvis").y < .3 && point("Head").y > .4);
    assert.ok(point(muzzle.name).y < .15);
  }
});

test("the shoulder reaches through a hard turn before the support elbow locks", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const hand = root.getObjectByName("Hand_L")!, elbow = hand.parent!;
  const rest = muzzle.worldToLocal(hand.getWorldPosition(new Vector3()));
  const pose = { engaged: true, distance: 5, aimPitch: -.36, aimYaw: -.49 };
  for (const hz of [30, 60, 120]) {
    animation.reset();
    root.position.setScalar(0);
    for (let i = 0; i < hz; i++) {
      const yaw = -4 * Math.min(.75, i / hz);
      root.rotation.y = Math.PI / 2 + yaw;
      root.position.x -= 3.15 * Math.sin(yaw) / hz;
      root.position.z -= 3.15 * Math.cos(yaw) / hz;
      animation.update(root.position, yaw, 1 / hz, true, undefined, 5, pose);
      const grip = muzzle.worldToLocal(hand.getWorldPosition(new Vector3()));
      const bend = elbow.position.angleTo(hand.position.clone().applyQuaternion(elbow.quaternion));
      assert.ok(bend > .25 && grip.distanceTo(rest) < .001, `${hz} Hz, frame ${i}, elbow bend ${bend}`);
    }
  }
});

test("the waist follows the hips while the head stays steady on a running target", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const spine = root.getObjectByName("Spine")!, head = root.getObjectByName("Head")!;
  const hips = root.getObjectByName("Pelvis")!;
  const rest = spine.getWorldQuaternion(new Quaternion()).invert();
  const twist: number[] = [], sway: number[] = [], gaze: number[] = [];
  for (let i = 0; i < 150; i++) {
    root.position.z -= 3.15 / 60;
    animation.update(root.position, 0, 1 / 60, true, undefined, 5,
      { engaged: true, distance: 5, aimPitch: 0, aimYaw: 0 });
    if (i < 60) continue;
    const waist = spine.getWorldQuaternion(new Quaternion()).multiply(rest);
    twist.push(new Euler().setFromQuaternion(waist, "YXZ").y);
    sway.push(hips.getWorldPosition(new Vector3()).x);
    gaze.push(head.getWorldPosition(new Vector3()).x);
  }
  const span = (values: number[]) => Math.max(...values) - Math.min(...values);
  assert.ok(span(twist) > .045 && span(twist) < .15, `waist rotation ${span(twist)} rad`);
  assert.ok(span(sway) > .04 && span(gaze) < .5 * span(sway), `hip and head travel ${span(sway)}, ${span(gaze)}`);
});

test("patrol and aimed walks share cadence but use different foot paths and posture", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const at = (name: string) => root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const sample = (engaged: boolean) => {
    animation.reset();
    let width = 0, forward = 0, muzzle = 0;
    const contacts: number[] = [];
    // Compare three whole strides after the initial blend. Different heel
    // rolls can make the sole touch down one sample earlier.
    const frames = Math.round(3 * 1.35 * 60 / 1.1);
    for (let i = 0; i < 60 + frames; i++) {
      root.position.z = -1.1 * i / 60;
      animation.update(root.position, 0, 1 / 60, true, undefined, 5,
        { engaged, distance: 5, aimPitch: 0, aimYaw: 0 });
      if (i < 60) continue;
      width += at("Foot_R").x - at("Foot_L").x;
      forward += root.position.z - at("Head").z;
      muzzle += at("MuzzleSocket").y;
      if (animation.stepped) contacts.push(i);
    }
    return { width: width / frames, forward: forward / frames, muzzle: muzzle / frames, contacts };
  };
  const patrol = sample(false), combat = sample(true);
  assert.equal(patrol.contacts.length, 6);
  assert.equal(combat.contacts.length, 6);
  patrol.contacts.forEach((frame, i) => assert.ok(Math.abs(frame - combat.contacts[i]!) <= 1));
  assert.ok(combat.width - patrol.width > .05, "aim from a wider stance");
  assert.ok(combat.forward - patrol.forward > .025, "lean forward over the rifle when aiming");
  assert.ok(combat.muzzle - patrol.muzzle > .22, "carry the barrel low on patrol");
});

test("slow lateral steps stay near three contacts per second at both peek and walk speeds", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const right = root.getObjectByName("Foot_R")!, left = root.getObjectByName("Foot_L")!;
  const point = new Vector3();
  for (const hz of [30, 60, 120]) for (const speed of [-1.125, -.9, .9, 1.125]) {
    animation.reset();
    const contacts: number[] = [];
    let narrowest = Infinity;
    for (let frame = 0; frame < 5 * hz; frame++) {
      root.position.x = speed * frame / hz;
      animation.update(root.position, 0, 1 / hz, true);
      if (frame < hz) continue;
      if (animation.stepped) contacts.push(frame);
      const span = right.getWorldPosition(point).x - left.getWorldPosition(point).x;
      narrowest = Math.min(narrowest, span);
    }
    assert.ok(narrowest > .265, `${hz} Hz, ${speed} m/s, feet gathered to ${narrowest} m`);
    assert.ok(contacts.length >= 11, "lost a footfall");
    const cadence = 60 * hz * (contacts.length - 1) / (contacts.at(-1)! - contacts[0]!);
    assert.ok(cadence >= 170 && cadence <= 190, `${hz} Hz, ${speed} m/s, ${cadence} steps/min`);
  }
});

test("the free boot steps past the loaded ankle before a forward push turns into a retreat", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const foot = (side: string) => root.getObjectByName("Foot_" + side)!.getWorldPosition(new Vector3());
  // This phase originally brought both boots together beneath the belt.
  for (let i = 0; i <= 78; i++) {
    root.position.z += Math.max(-2.1, (i / 60 - 1.296) * 14) / 60;
    animation.update(root.position, 0, 1 / 60, true);
  }
  assert.ok(foot("L").z - foot("R").z > .10, "lost the fore-aft stagger at the push");
  assert.ok(foot("R").x - foot("L").x > .23, "ankles crossed during the plant");
});

test("reversing on a raised heel transfers weight without snapping the knee straight", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const foot = root.getObjectByName("Foot_L")!, knee = foot.parent!;
  for (const hz of [30, 60, 120]) {
    animation.reset();
    root.position.setScalar(0);
    let previous = 0;
    for (let i = 0; i < 1.37 * hz; i++) {
      const speed = Math.max(-3.15, Math.min(3.15, (i / hz - 1.296) * 14));
      root.position.z += speed / hz;
      animation.update(root.position, 0, 1 / hz, true);
      const bend = knee.position.angleTo(foot.position.clone().applyQuaternion(knee.quaternion));
      if (i / hz > 1.23) {
        const rate = Math.abs(bend - previous) * hz;
        assert.ok(rate < 12, `${hz} Hz, frame ${i}, knee snapped at ${rate} rad/s`);
      }
      previous = bend;
    }
  }
});

test("a fast turn steps around a planted boot without winding up the ankle", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  for (const hz of [30, 60, 120]) for (const sign of [-1, 1]) {
    animation.reset();
    let peak = 0;
    for (let i = 0; i <= hz * 1.5; i++) {
      const yaw = sign * Math.min(Math.PI, 245 * Math.PI / 180 * i / hz);
      root.rotation.y = Math.PI / 2 + yaw;
      animation.update(root.position, yaw, 1 / hz, true);
      for (const { tip, rest } of joints.slice(0, 2)) {
        const local = new Euler().setFromQuaternion(rest.clone().invert().multiply(tip.quaternion));
        peak = Math.max(peak, Math.abs(local.z));
      }
    }
    assert.ok(peak < .48, `${hz} Hz, turn ${sign}, ankle twist ${peak} rad`);
  }
});

test("braking into a retreat keeps the pelvis above the supporting leg across frame rates", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const pelvis = root.getObjectByName("Pelvis")!;
  const point = new Vector3();
  for (const hz of [30, 60, 120]) {
    for (const turnTime of [.3, .5, .7, .9]) {
      animation.reset();
      root.position.set(0, 0, 0);
      let previous = 0;
      for (let i = 0; i < (turnTime + 1) * hz; i++) {
        // Slight lateral travel through zero forward speed used to mask
        // the reversal, pulling the hip down to 0.81 m on the old plant.
        const speed = Math.max(-2.1, Math.min(3.15, (i / hz - turnTime) * 14));
        root.position.z += speed / hz;
        root.position.x += .045 / hz;
        animation.update(root.position, 0, 1 / hz, true);
        const height = pelvis.getWorldPosition(point).y;
        const frame = `${hz} Hz, turn at ${turnTime} s, frame ${i}`;
        assert.ok(height > .93, `${frame}, collapsed to ${height} m`);
        if (i) assert.ok(Math.abs(height - previous) * hz < 1.5, `${frame}, abrupt hip recovery`);
        previous = height;
      }
    }
  }
});

test("a lateral walk stays compact without crossing the ankle lanes", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const right = root.getObjectByName("Foot_R")!, left = root.getObjectByName("Foot_L")!;
  const point = new Vector3();
  for (const hz of [30, 60, 120]) {
    for (const side of [-1, 1]) {
      animation.reset();
      let narrowest = Infinity, widest = 0;
      for (let i = 0; i < hz * 3; i++) {
        root.position.set(side * 1.1 * i / hz, 0, 0);
        animation.update(root.position, 0, 1 / hz, true);
        const width = right.getWorldPosition(point).x - left.getWorldPosition(point).x;
        narrowest = Math.min(narrowest, width);
        widest = Math.max(widest, width);
      }
      const message = `${hz} Hz, side ${side}, ankle range ${narrowest} to ${widest} m`;
      assert.ok(widest < .71 && widest > .5, message);
      assert.ok(narrowest > .19, message);
    }
  }
});

test("a diagonal advance leaves space for the trailing boot on both sides", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const right = root.getObjectByName("Foot_R")!, left = root.getObjectByName("Foot_L")!;
  const point = new Vector3();
  for (const hz of [30, 60, 120]) {
    for (const side of [-1, 1]) {
      animation.reset();
      for (let i = 0; i < hz * 3; i++) {
        const distance = Math.SQRT2 * i / hz;
        root.position.set(side * distance, 0, -distance);
        animation.update(root.position, 0, 1 / hz, true);
        if (i < hz) continue;
        const width = right.getWorldPosition(point).x - left.getWorldPosition(point).x;
        assert.ok(width > .16, `${hz} Hz, side ${side}, frame ${i}, ankle spacing ${width} m`);
      }
    }
  }
});

test("a kit swap retains both skins, both release morphs and the full rifle budget", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const outfit = new SquadUniform(root, "Hawk");
  const rifle = root.getObjectByName("Raider_Rifle");
  assert.ok(rifle instanceof Mesh && rifle.material instanceof MeshStandardMaterial);
  const weapon = new SquadRifle(rifle, root.getObjectByName("MuzzleSocket")!);
  const bodies = ["Raider_High", "Raider_Low"].map(name => {
    const mesh = root.getObjectByName(name) as SkinnedMesh;
    return { mesh, donor: mesh.geometry, budget: name === "Raider_High" ? 28000 : 8000 };
  });
  for (const squad of ["british", "brazilian", "raiders"] as const) {
    outfit.setSquad(squad);
    weapon.setSquad(squad);
    for (const { mesh, donor, budget } of bodies) {
      const g = mesh.geometry;
      if (squad === "raiders") {
        assert.equal(g, donor);
        continue;
      }
      const points = g.getAttribute("position");
      const first: number = g.userData.donorCount;
      assert.ok(first > 0 && first < donor.getAttribute("position").count);
      assert.equal(new Set(g.index!.array).size, points.count, "unused cloth still affects contacts");
      assert.ok(points.count > first);
      // The fitted toe can change above the welt, but the installed
      // contact solver uses the donor sole at both detail levels.
      const sole = (geometry: typeof donor) => {
        const positions = geometry.getAttribute("position");
        const patch: number[] = [];
        for (let i = 0; i < positions.count; ++i) {
          if (positions.getY(i) <= .043) patch.push(positions.getX(i), positions.getY(i), positions.getZ(i));
        }
        return patch;
      };
      assert.deepEqual(sole(g), sole(donor));
      for (let i = 0; i < first; ++i) {
        assert.ok(points.getY(i) <= .222 || points.getY(i) > 1, "donor trousers extend above the boot");
      }
      assert.ok((g.index!.count + rifle.geometry.index!.count) / 3 <= budget);
      assert.equal(g.morphAttributes.position!.length, 2);
      for (const [j, morph] of g.morphAttributes.position!.entries()) {
        assert.deepEqual([...morph.array].filter(x => x !== 0),
          [...donor.morphAttributes.position![j]!.array].filter(x => x !== 0), "lost a finger delta");
        assert.equal(morph.count, points.count);
        assert.ok(morph.array.subarray(first * 3).every(v => v === 0));
      }
      const weights = g.getAttribute("skinWeight");
      for (let i = first; i < points.count; i++) {
        assert.ok(points.getY(i) <= 1.8 && points.getY(i) > 0);
        let total = 0;
        for (let slot = 0; slot < 4; slot++) {
          const weight = weights.getComponent(i, slot);
          assert.ok(weight >= 0 && weight <= 1);
          if (weight) assert.ok(mesh.skeleton.bones[g.getAttribute("skinIndex").getComponent(i, slot)]);
          total += weight;
        }
        assert.ok(Math.abs(total - 1) < .00001);
      }
      const sameKit = mesh.geometry;
      outfit.setSquad(squad);
      assert.equal(mesh.geometry, sameKit);
    }
  }
});

test("different patrol carries arrive on target together with identical feet and both wrists on the rifle", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const outfit = new SquadUniform(root, "Hawk");
  const barrel = root.getObjectByName("MuzzleSocket")!;
  const grips = joints.slice(2).map(({ tip }) => barrel.worldToLocal(tip.getWorldPosition(new Vector3())));
  for (const hz of [30, 60, 120]) for (const distance of [6, 15]) {
    const carried: number[] = [], aimed: Vector3[] = [], contacts: number[][] = [];
    for (const squad of ["british", "raiders", "brazilian"] as const) {
      outfit.setSquad(squad);
      animation.setSquad(squad);
      animation.reset();
      root.position.set(0, 0, 0);
      const steps: number[] = [];
      const previous = new Vector3();
      for (let i = -hz; i <= hz; i++) {
        const speed = MathUtils.clamp(2.9 - Math.max(0, i / hz) * 14, -2, 2.9);
        root.position.z -= speed / hz;
        animation.update(root.position, 0, 1 / hz, true, undefined, distance,
          { engaged: i >= 0, distance, aimPitch: 0, aimYaw: 0 });
        if (animation.stepped) steps.push(i);
        const muzzle = barrel.getWorldPosition(new Vector3());
        if (i === -1) carried.push(muzzle.y);
        if (i === hz / 5) aimed.push(muzzle);
        if (i >= 0 && i < hz / 5) assert.ok(muzzle.distanceTo(previous) * hz < 9, `${squad} muzzle snapped at ${i}/${hz}`);
        previous.copy(muzzle);
        joints.slice(2).forEach(({ tip }, j) => {
          const grip = barrel.worldToLocal(tip.getWorldPosition(new Vector3()));
          assert.ok(grips[j]!.distanceTo(grip) < .001, `${squad} grip missed at ${i}/${hz}`);
        });
      }
      contacts.push(steps);
    }
    assert.ok(carried[0]! > carried[1]! + .06 && carried[1]! > carried[2]! + .025, String(carried));
    assert.ok(aimed.every(v => v.distanceTo(aimed[0]!) < .001));
    assert.deepEqual(contacts[0], contacts[1]);
    assert.deepEqual(contacts[0], contacts[2]);
  }
});

test("the fitted carrier resists a pivot while the scout's slung roll trails and settles", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const pack = root.getObjectByName("Pack")!;
  const head = root.getObjectByName("Head")!;
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  for (const hz of [30, 60, 120]) {
    const follow: number[] = [], checks: number[] = [];
    for (const squad of ["british", "raiders", "brazilian"] as const) {
      animation.setSquad(squad);
      animation.reset();
      const neutral = new Quaternion(), idle = new Quaternion();
      let deflection = 0, scan = 0;
      for (let i = -3*hz; i <= 2*hz; ++i) {
        const time = i/hz;
        const yaw = 1.2*MathUtils.smoothstep(time,0,.6);
        root.rotation.y = Math.PI/2+yaw;
        animation.update(root.position,yaw,1/hz,true,undefined,6,
          { engaged: time>=.65, distance:6, aimPitch:0, aimYaw:0 });
        if (i === -2*hz) idle.copy(head.quaternion);
        if (i >= -2*hz && i < 0) scan = Math.max(scan,head.quaternion.angleTo(idle));
        if (!i) neutral.copy(pack.quaternion);
        if (time>.15 && time<.6) deflection = Math.max(deflection,pack.quaternion.angleTo(neutral));
        if (time === 2) {
          const ray = new Ray(muzzle.getWorldPosition(new Vector3()),
            new Vector3(1,0,0).applyQuaternion(muzzle.getWorldQuaternion(new Quaternion())));
          assert.ok(ray.distanceToPoint(new Vector3(-6*Math.sin(yaw),1.5,-6*Math.cos(yaw))) < .06);
        }
      }
      follow.push(deflection);
      checks.push(scan);
    }
    assert.ok(follow[0]! < follow[1]! && follow[1]! < follow[2]!, String(follow));
    assert.ok(checks[0]! < checks[1]! && checks[1]! < checks[2]!, String(checks));
  }
});

function watchSoles(root: Group, joints: Awaited<ReturnType<typeof loadRig>>["joints"]) {
  // Measure the rigid sole independently of the solver's contact flags.
  const boots = joints.slice(0, 2).map(({ tip }) => {
    const points: Vector3[] = [];
    for (const tier of ["High", "Low"]) {
      const mesh = root.getObjectByName("Raider_" + tier) as SkinnedMesh;
      const bone = mesh.skeleton.bones.findIndex(b => b === tip);
      const positions = mesh.geometry.getAttribute("position");
      const indices = mesh.geometry.getAttribute("skinIndex"), weights = mesh.geometry.getAttribute("skinWeight");
      for (let i = 0; i < positions.count; i++) {
        for (let j = 0; j < 4; j++) {
          if (indices.getComponent(i, j) !== bone || weights.getComponent(i, j) <= .999) continue;
          points.push(new Vector3().fromBufferAttribute(positions, i)
            .applyMatrix4(mesh.bindMatrix).applyMatrix4(mesh.skeleton.boneInverses[bone]!));
        }
      }
    }
    assert.ok(points.length);
    return { tip, points, previous: tip.matrixWorld.clone(), planted: false };
  });
  const up = new Vector3(0, 1, 0), local = new Vector3(), current = new Vector3(), last = new Vector3();
  return (first: boolean, label: string) => {
    let slip = 0;
    for (const boot of boots) {
      const { tip, points } = boot;
      const toe = local.copy(up).applyQuaternion(tip.quaternion);
      const ankle = MathUtils.radToDeg(Math.asin(-toe.y));
      assert.ok(ankle > -45 && ankle < 30, label + " " + tip.name + " ankle bend " + ankle);
      local.copy(up).applyQuaternion(tip.getWorldQuaternion(new Quaternion()).invert());
      const pivot = points.reduce((a, b) => a.dot(local) < b.dot(local) ? a : b);
      current.copy(pivot).applyMatrix4(tip.matrixWorld);
      assert.ok(current.y > -.0001, label + " buried " + tip.name);
      const planted = current.y < .0001;
      if (!first && planted && boot.planted) {
        last.copy(pivot).applyMatrix4(boot.previous);
        slip = Math.max(slip, Math.hypot(last.x - current.x, last.z - current.z));
      }
      boot.planted = planted;
      boot.previous.copy(tip.matrixWorld);
    }
    return slip;
  };
}

test("both glove meshes meet the installed magazine and return to the original fore-end", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const gun = root.getObjectByName("Raider_Rifle");
  assert.ok(gun instanceof Mesh && gun.material instanceof MeshStandardMaterial);
  const rifle = new SquadRifle(gun, muzzle), kit = new SquadUniform(root, "Hawk");
  const wrist = () => muzzle.worldToLocal(root.getObjectByName("Hand_L")!.getWorldPosition(new Vector3()));
  const foreEnd = wrist(), point = new Vector3(), nearest = new Vector3();
  for (const squad of ["raiders", "british", "brazilian"] as const) {
    animation.reset();
    animation.setSquad(squad);
    kit.setSquad(squad);
    rifle.setSquad(squad);
    const pose = { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 };
    const tick = (i: number) => animation.update(root.position, 0, 1/60, true, undefined, 4,
      { ...pose, reloadPhase: Math.max(0, i / 120) });
    for (let i = -30; i <= 60; i++) tick(i);
    assert.ok(wrist().y < -.45, squad + " missed the draw toward the vest");
    for (let i = 61; i <= 79; i++) tick(i);
    root.updateMatrixWorld(true);
    // The two magazines have different curves. Check actual surface
    // contact at the base, independently of the authored wrist target.
    const inverse = muzzle.matrixWorld.clone().invert();
    const mount = inverse.clone().multiply(gun.matrixWorld);
    const { index, attributes } = gun.geometry;
    const vertex = (i: number) => new Vector3().fromBufferAttribute(attributes.position!, index?.getX(i) ?? i).applyMatrix4(mount);
    const base: Triangle[] = [];
    for (let i = 0; i < (index?.count ?? attributes.position!.count); i += 3) {
      const tri = new Triangle(vertex(i), vertex(i+1), vertex(i+2));
      tri.getMidpoint(point);
      if (point.y < -.16 && point.x > -.58 && point.x < -.38) base.push(tri);
    }
    for (const tier of ["High", "Low"]) {
      const mesh = root.getObjectByName("Raider_" + tier) as SkinnedMesh;
      mesh.skeleton.update();
      const { skinIndex, skinWeight } = mesh.geometry.attributes;
      const hand = mesh.skeleton.bones.findIndex(b => b.name === "Hand_L");
      let gap = Infinity;
      for (let i = 0; i < skinIndex!.count; i++) {
        if (skinIndex!.getX(i) !== hand || skinWeight!.getX(i) < .75) continue;
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
        if (Math.abs(point.z) > .025) continue;
        for (const tri of base) gap = Math.min(gap, tri.closestPointToPoint(point, nearest).distanceTo(point));
      }
      assert.ok(gap < .005, squad + " " + tier + " glove gap " + gap);
    }
    for (let i = 80; i <= 120; i++) tick(i);
    assert.ok(wrist().distanceTo(foreEnd) < .001);
  }
});

test("the palm clears the magazine well before casting out and returns straight from below", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const muzzle = root.getObjectByName("MuzzleSocket")!, hand = root.getObjectByName("Hand_L")!;
  const anchor = new Vector3(), current = new Vector3(), previous = new Vector3();
  for (const squad of ["raiders", "british", "brazilian"] as const) {
    animation.reset();
    animation.setSquad(squad);
    root.position.setScalar(0);
    const base = squad === "british" ? new Vector3(-.512, -.21, 0) : new Vector3(-.45, -.20, 0);
    for (let i = 0; i <= 130; i++) {
      root.position.z -= squad === "raiders" ? 0 : .026;
      animation.update(root.position, 0, .01, true, undefined, 5, {
        engaged: squad !== "brazilian", distance: 5, aimYaw: .18, aimPitch: -.14, reloadPhase: i / 200,
      });
      if (i < 60) continue;
      // Track a point rigidly attached to the glove, including any
      // rotation or wrist correction from the moving actor.
      if (i === 60) hand.worldToLocal(muzzle.localToWorld(anchor.copy(base)));
      muzzle.worldToLocal(hand.localToWorld(current.copy(anchor))).sub(base);
      if (i <= 72 || i >= 122) {
        assert.ok(Math.hypot(current.x, current.z) < .001, squad + " sideways drag on frame " + i);
      }
      if (i === 72 || i === 122) assert.ok(current.y < -.05 && current.y > -.06, squad + " clearance");
      if (i === 76) {
        assert.ok(current.x > previous.x && current.z < previous.z && current.y < previous.y,
          squad + " did not release forward, out and down");
      }
      if (i === 100) assert.ok(current.z < -.12 && current.y < -.10, squad + " missed the spare");
      if (i >= 122) assert.ok(current.y > previous.y, squad + " reversed during insertion");
      if (i === 130) assert.ok(current.length() < .005, squad + " did not seat");
      previous.copy(current);
    }
  }
});

test("reloading preserves the live trigger grip, stride, planted soles and footfalls", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const watch = watchSoles(root, joints);
  const muzzle = root.getObjectByName("MuzzleSocket")!;
  const grip = () => muzzle.worldToLocal(root.getObjectByName("Hand_R")!.getWorldPosition(new Vector3()));
  const trigger = grip(), last = new Vector3(), active = new Vector3();
  const hand = root.getObjectByName("Hand_L")!;
  for (const [squad, hz, seconds, speed] of [
    ["raiders", 30, 2.8, 0], ["british", 60, 2, 1.1], ["brazilian", 120, 1.6, 3],
  ] as const) {
    animation.setSquad(squad);
    const run = (reload: boolean) => {
      animation.reset();
      const contacts: number[] = [];
      for (let i = -hz; i <= seconds * hz; i++) {
        root.position.z = -speed * i / hz;
        const phase = i / (seconds * hz);
        animation.update(root.position, 0, 1 / hz, true, undefined, 5, {
          distance: 5, engaged: true, aimPitch: .16, aimYaw: .22, reloadPhase: reload && i >= 0 ? phase : undefined,
        });
        if (i < 0) continue;
        if (animation.stepped) contacts.push(i);
        assert.ok(watch(i === 0, squad) < .0001, squad + " sliding boot");
        assert.ok(grip().distanceTo(trigger) < .001, squad + " trigger slipped");
        hand.getWorldPosition(active);
        if (i) assert.ok(active.distanceTo(last) * hz < 6, squad + " jumping wrist");
        last.copy(active);
      }
      return { contacts, phase: animation.motion.phase, muzzle: muzzle.getWorldPosition(new Vector3()) };
    };
    const reference = run(false), reloaded = run(true);
    assert.deepEqual(reloaded.contacts, reference.contacts);
    assert.equal(reloaded.phase, reference.phase);
    assert.ok(reloaded.muzzle.distanceTo(reference.muzzle) < .001, squad + " lost aim on return");
  }
});

test("an interrupted reload hands off to the radio or the fall without a pose reset", async t => {
  const { root, animation } = await loadRig();
  t.after(() => animation.dispose());
  const pos = (name: string) => root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const muzzle = root.getObjectByName("MuzzleSocket")!, hand = root.getObjectByName("Hand_L")!;
  const rest = muzzle.worldToLocal(pos(hand.name));
  const pose = { engaged: true, distance: 5, aimYaw: 0, aimPitch: 0 };
  for (const end of ["cancel", "radio", "death"]) {
    animation.reset();
    for (let i = 0; i <= 60; i++) animation.update(root.position, 0, 1/60, true, undefined, 5,
      { ...pose, reloadPhase: i / 120 });
    const previous = pos(hand.name), wrist = hand.quaternion.clone();
    assert.ok(muzzle.worldToLocal(previous.clone()).distanceTo(rest) > .3);
    if (end === "death") {
      animation.die(1, 0, false);
      assert.ok(previous.distanceTo(pos(hand.name)) < .0001);
    }
    for (let i = 1; i <= 30; i++) {
      if (end === "death") animation.updateFall(i / 60);
      else animation.update(root.position, 0, 1/60, true, undefined, 5, {
        ...pose, radioPhase: end === "radio" ? i / 75 : 0,
      });
      const next = pos(hand.name);
      assert.ok(next.distanceTo(previous) < .14 && wrist.angleTo(hand.quaternion) < .25, end + " snap on frame " + i);
      previous.copy(next);
      wrist.copy(hand.quaternion);
    }
    if (end === "radio") assert.ok(pos(hand.name).distanceTo(pos("Head")) < .31);
    if (end === "death") {
      animation.updateFall(1.25);
      assert.ok(pos(muzzle.name).y < .12);
    }
    if (end !== "cancel") animation.reset();
    assert.ok(muzzle.worldToLocal(pos(hand.name)).distanceTo(rest) < .001);
  }
});

test("a curved run loads the outside hip while the head stays level and the soles roll through a stop", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const sample = watchSoles(root, joints);
  const pose = { engaged: true, distance: 6, aimPitch: 0, aimYaw: 0 };
  const up = new Vector3(0, 1, 0), rotation = new Quaternion();
  const turns = ["Spine", "Head", "Pelvis"].map(name => {
    const node = root.getObjectByName(name)!;
    const bind = node.getWorldQuaternion(new Quaternion()).invert();
    return (yaw: number) => {
      node.getWorldQuaternion(rotation).multiply(bind);
      const v = new Vector3(0, 1, 0).applyQuaternion(rotation).applyAxisAngle(up, -yaw);
      return Math.atan2(v.x, v.y);
    };
  });
  const [spine, head, pelvis] = turns;
  for (const hz of [30, 60, 120]) for (const side of [-1, 0, 1]) {
    animation.reset();
    root.position.setScalar(0);
    let waist = 0, gaze = 0, hips = 0;
    for (let i = 0; i < hz * 3; i++) {
      const time = i / hz, yaw = side * time * 1.72;
      const speed = side ? 3 : Math.max(0, Math.min(3.75, (time - .25) * 10, (2 - time) * 14));
      root.rotation.y = Math.PI / 2 + yaw;
      root.position.x -= speed * Math.sin(yaw) / hz;
      root.position.z -= speed * Math.cos(yaw) / hz;
      animation.update(root.position, yaw, 1 / hz, true, undefined, 5, pose);
      const label = `${hz} Hz, side ${side}, frame ${i}`;
      assert.ok(sample(i === 0, label) < .0001, label + " slipping sole");
      if (i < hz || !side) continue;
      waist -= side * spine!(yaw) / (2 * hz);
      gaze -= side * head!(yaw) / (2 * hz);
      hips += side * pelvis!(yaw) / (2 * hz);
    }
    if (!side) continue;
    assert.ok(waist > .07 && waist < .13 && hips > .008, "outside hip must counter the bank");
    assert.ok(Math.abs(gaze) < waist * .45, "head follows too much of the bank");
  }
});

test("forward gaits roll without slipping, snapping a hinge or hitching across the solved loop", async t => {
  const { root, animation, joints, spineBind } = await loadRig();
  t.after(() => animation.dispose());
  const sample = watchSoles(root, joints);
  const pose = { engaged: false, distance: 6, aimPitch: 0, aimYaw: 0 };
  const bones = joints.flatMap(({ tip, joint }) => [joint.parent!, joint, tip]);
  const spine = root.getObjectByName("Spine")!, head = root.getObjectByName("Head")!;
  const rest = spineBind.invert();
  const angle = new Euler();
  for (const [speed, stride, pitch] of [[1.1, 1.35, 1], [3, 2, 9], [3.75, 2.25, 15]] as const) {
    for (const hz of [30, 60, 120]) {
      animation.reset();
      const count = Math.round(hz * stride / speed);
      const dt = stride / speed / count;
      const label = speed + " m/s near " + hz + " Hz";
      const previous = bones.map(b => b.quaternion.clone());
      const start = bones.map(b => b.quaternion.clone());
      let contacts = 0, peak = 0, slip = 0, lean = 0, gait = 0, headTravel = 0;
      const gaze = new Quaternion();
      for (let frame = -4 * count; frame <= count; frame++) {
        root.position.z = -frame * speed * dt;
        animation.update(root.position, 0, dt, true, undefined, 4, pose);
        if (frame < 0) continue;
        if (frame === 0) {
          head.getWorldQuaternion(gaze);
          gait = animation.motion.phase;
        } else {
          if (animation.stepped) contacts++;
          const delta = spine.getWorldQuaternion(new Quaternion()).multiply(rest);
          lean -= angle.setFromQuaternion(delta, "YXZ").x;
          headTravel = Math.max(headTravel, gaze.angleTo(head.getWorldQuaternion(new Quaternion())));
        }
        slip = Math.max(slip, sample(frame === 0, label));
        for (const [i, bone] of bones.entries()) {
          if (frame) peak = Math.max(peak, previous[i]!.angleTo(bone.quaternion) / dt);
          else start[i]!.copy(bone.quaternion);
          previous[i]!.copy(bone.quaternion);
          if (frame === count) assert.ok(start[i]!.angleTo(bone.quaternion) < .05, label + " seam at " + bone.name);
        }
      }
      assert.ok(Math.abs(Math.sin(Math.PI * (animation.motion.phase - gait))) < 1e-6, label + " stride");
      assert.equal(contacts, 2, label);
      assert.ok(slip < .0001, label + " sole drift " + slip);
      assert.ok(peak < 17, label + " joint speed " + peak + " rad/s");
      assert.ok(headTravel < .11, label + " head movement " + headTravel);
      assert.ok(Math.abs(MathUtils.radToDeg(lean / count) - pitch) < 1, label + " waist lean " + MathUtils.radToDeg(lean / count));
    }
  }
});

test("carry, radio, firing and reload keep elbow, knee and wrist angles within the fitted limits", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const axis = new Vector3(), delta = new Quaternion();
  for (const squad of ["raiders", "british", "brazilian"] as const) {
    animation.setSquad(squad);
    animation.reset();
    root.position.setScalar(0);
    for (let i = 0; i <= 792; i++) {
      const elapsed = i / 120;
      const engaged = elapsed >= 2.5;
      const radioPhase = MathUtils.clamp((elapsed - 2.5) / 1.25, 0, 1);
      if (elapsed > 4 && elapsed <= 5 && i % 12 === 0) animation.shoot();
      root.position.z -= (elapsed < 1 ? 1.1 : elapsed < 2.5 ? 3.75 : 0) / 120;
      animation.update(root.position, 0, 1 / 120, true, undefined, 5, {
        engaged, radioPhase, distance: 5, aimPitch: .29 * Math.sin(elapsed * 4), aimYaw: .48 * Math.cos(elapsed * 3),
        reloadPhase: elapsed > 5 ? (elapsed - 5) / 1.6 : undefined,
      });
      for (const { tip, joint, rest } of joints) {
        const leg = tip.name.startsWith("Foot");
        const flex = MathUtils.radToDeg(joint.position.angleTo(axis.copy(tip.position).applyQuaternion(joint.quaternion)));
        assert.ok(flex > 0 && flex <= (leg ? 140 : 145) + .001, squad + " " + joint.name + " flexion " + flex);
        if (leg) continue;
        delta.copy(rest).invert().multiply(tip.quaternion);
        const swing = MathUtils.radToDeg(tip.quaternion.angleTo(rest)) * Math.sign(delta.w);
        axis.set(delta.x, delta.y, delta.z).setLength(swing);
        assert.ok(axis.z >= -20.001 && axis.z <= 30.001, squad + " " + tip.name + " deviation " + axis.z);
        assert.ok(Math.abs(axis.x) <= 60.001, squad + " " + tip.name + " flexion " + axis.x);
      }
    }
  }
});

test("aiming through a lateral reversal and backing out of a stop do not pop the elbow or knee", async t => {
  const { root, animation, joints } = await loadRig();
  t.after(() => animation.dispose());
  const previous = joints.map(({ joint }) => joint.quaternion.clone());
  // These trajectories put a single near-stationary sample in a sidestep
  // and release an extended knee on the mixed walk and run contact.
  for (const hz of [30, 60, 120]) for (const move of ["strafe", "retreat", "investigate", "cut"]) {
    animation.reset("Dune");
    root.position.setScalar(0);
    for (let i = 0; i <= hz * 3; i++) {
      const s = i / hz;
      if (move === "cut") {
        // A changing diagonal drives the outside knee close to full
        // extension without slowing the root to a stop.
        root.position.x += 1.9 * Math.sin(3.2 * s) / hz;
        root.position.z -= 3.75 * Math.cos(3.2 * s) / hz;
      } else if (move === "strafe") root.position.x += 2.25 * Math.sin(2.4 * s) / hz;
      else {
        const speed = move === "investigate" ? 2.6 : s < 1.75
          ? MathUtils.clamp((1.3 - s) * 14, 0, 3.75)
          : Math.max(-2.1, (1.75 - s) * 14);
        root.position.z -= speed / hz;
      }
      animation.update(root.position, 0, 1 / hz, true, undefined, 5,
        { engaged: s > 1.25, distance: 6, aimPitch: 0, aimYaw: 0 });
      for (const [j, { joint }] of joints.entries()) {
        const rate = previous[j]!.angleTo(joint.quaternion) * hz;
        if (i > hz / 3) assert.ok(rate < 17, `${move} at ${hz} Hz, ${joint.name} at ${i} reached ${rate} rad/s`);
        previous[j]!.copy(joint.quaternion);
      }
    }
  }
});

test("two actual magazines clear the well, follow the glove and fall independently of a moving rifle", async t => {
  const { root, animation } = await loadRig();
  const hand = root.getObjectByName("Hand_L")!, muzzle = root.getObjectByName("MuzzleSocket")!;
  const gun = root.getObjectByName("Raider_Rifle");
  assert.ok(gun instanceof Mesh && gun.material instanceof MeshStandardMaterial);
  const rifle = new SquadRifle(gun, muzzle);
  t.after(() => { animation.dispose(); rifle.dispose(); });
  for (const [squad, hz, seconds, speed] of [
    ["raiders", 30, 1.6, 0], ["british", 60, 2, 1.75], ["brazilian", 120, 2.8, 3],
  ] as const) {
    animation.reset();
    animation.setSquad(squad);
    rifle.setSquad(squad);
    const source: BufferGeometry = gun.geometry;
    const count = (squad === "british" ? 136 : 306) * 3;
    const grip: Vector3[] = [];
    const world = new Vector3(), previous = new Vector3();
    let air = 0, both = 0, withdrawing = 0, inserting = 0;
    for (let i = -hz / 2; i <= seconds * hz; i++) {
      const phase = Math.max(0, i / (seconds * hz));
      root.position.z = -speed * i / hz;
      animation.update(root.position, 0, 1/hz, true, undefined, phase < .47 ? 3 : 18, {
        engaged: true, distance: 5, aimYaw: .15, aimPitch: .1, reloadPhase: phase,
      });
      rifle.reload(phase, animation.magazineDraw, 1/hz, root.position);
      if (phase <= .31 || phase >= .95) {
        assert.equal(gun.geometry, source);
        continue;
      }
      assert.equal(gun.userData.magazineOut, phase < .65, squad + " well state on frame " + i);
      if (phase >= .65) continue;
      const { index, attributes, drawRange }: BufferGeometry = gun.geometry;
      const end = index!.count - count;
      const held = phase < .38 || (phase >= .51 && phase <= .61);
      const vertex = (j: number, v: Vector3) => v.fromBufferAttribute(attributes.position!, index!.getX(j)).applyMatrix4(gun.matrixWorld);
      if (held) {
        const inverse = hand.matrixWorld.clone().invert();
        for (let j = 0; j < count; j += 9) {
          const v = vertex((phase < .38 ? 0 : end) + j, world).applyMatrix4(inverse);
          if (!grip[j]) grip[j] = v.clone();
          assert.ok(grip[j]!.distanceTo(v) < .0002, squad + " magazine slipped in the glove");
        }
        if (phase < .38) withdrawing++;
        else inserting++;
      }
      if (phase >= .47 && phase <= .53) {
        assert.equal(drawRange.start, 0);
        assert.equal(drawRange.count, index!.count);
        const local = muzzle.matrixWorld.clone().invert();
        for (let j = count; j < end; j++) {
          const p = vertex(j, world).applyMatrix4(local);
          assert.ok(p.y > -.115 || p.x < -.60 || p.x > -.36, "magazine still welded to receiver");
        }
        assert.ok(vertex(0, previous).distanceTo(vertex(end, world)) > .14, "identical magazine poses");
        both++;
      }
      if (phase >= .395 && phase <= .465) {
        vertex(0, world);
        if (air) assert.ok(world.y < previous.y, squad + " spent magazine moved back up in free flight");
        previous.copy(world);
        air++;
      }
    }
    assert.ok(withdrawing >= 2 && inserting >= 3 && both >= 2 && air >= 3, squad + " missed swap");
    assert.ok(!gun.userData.magazineOut);
  }
});
