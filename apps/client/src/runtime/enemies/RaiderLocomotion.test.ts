import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Euler, Group, Quaternion, Ray, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { RaiderAnimation } from "./RaiderAnimation";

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
  return { root, animation: new RaiderAnimation(scene, animations), joints };
}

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
