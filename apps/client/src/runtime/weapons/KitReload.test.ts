import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AnimationMixer, Box3, Group, LoopOnce, Quaternion, SkinnedMesh, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WEAPONS } from "../combat/CombatKit";
import { Ak47Motion } from "./Ak47Motion";
import { makePrimary } from "./KitModels";
import { KitReload, loadShoulder } from "./KitReload";
import { ViewModelArm } from "./ViewModelArm";

async function loadRig() {
  const bytes = readFileSync(new URL("../../../public/assets/models/weapons/ak47-next/ak47.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const mixer = new AnimationMixer(scene);
  const clip = animations.find(a => a.name === "Reload")!;
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  action.clampWhenFinished = action.paused = true;
  return { scene, mixer, action, animations };
}

test("the firing shoulder takes the load across the exchange and meets idle smoothly at both clip ends", () => {
  const rest = new Quaternion();
  for (const id of ["ak47", "m4", "smg"] as const) {
    const m = WEAPONS[id].reload;
    for (const empty of [false, true]) {
      const sample = (time: number) => {
        const root = new Group();
        loadShoulder(root, id, time, empty, 16 / 9);
        return root;
      };
      for (const t of [0, m.end, .0001, m.end - .0001]) {
        const pose = sample(t);
        assert.ok(pose.position.length() < 1e-7 && pose.quaternion.angleTo(rest) < 1e-6, id);
      }
      assert.ok(sample(m.drop).position.z > .008 && sample(m.latch).position.z < -.003, id);
      let last = sample(0);
      for (let f = 1; f <= m.end * 240; f++) {
        const pose = sample(f / 240);
        assert.ok(pose.position.length() < .027 && pose.quaternion.angleTo(rest) < .09, id);
        assert.ok(pose.position.distanceTo(last.position) * 240 < .36, id);
        assert.ok(pose.quaternion.angleTo(last.quaternion) * 240 < 1.8, id);
        last = pose;
      }
    }
  }
});

test("the fitted arms keep the clip's hand frames, limit wrist deviation and return smoothly across all kits", async () => {
  const degree = Math.PI / 180;
  const rest = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 };
  for (const id of ["ak47", "m4", "smg"] as const) {
    const { scene, mixer, action } = await loadRig();
    const kit = id === "ak47" ? null : new KitReload(id, scene, makePrimary(id));
    const arms = [true, false].map(support => {
      const hand = scene.getObjectByName(support ? "SupportHand" : "GripHand")!;
      const elbow = hand.parent!.parent!;
      const shoulder = elbow.parent!.parent!;
      return { support, hand, elbow, shoulder, rig: new ViewModelArm(scene, support), start: new Vector3(),
        joints: [shoulder, elbow, hand.parent!, hand].map(bone => ({ bone, previous: new Quaternion() })) };
    });
    for (const empty of id === "m4" ? [false, true] : [true]) {
      for (let frame = 0; frame <= Math.round(WEAPONS[id].reload.end * 120); frame++) {
        const seconds = frame / 120;
        for (const { rig } of arms) rig.restore();
        action.time = kit?.handTime(seconds, empty) ?? seconds;
        mixer.update(0);
        kit?.update(seconds, empty);
        for (const { support, rig, hand, shoulder, elbow, joints, start } of arms) {
          const position = hand.getWorldPosition(new Vector3());
          const rotation = hand.getWorldQuaternion(new Quaternion()).normalize();
          rig.apply(rest);
          const label = id + " " + hand.name + " at " + seconds;
          assert.ok(hand.getWorldPosition(new Vector3()).distanceTo(position) < .000001, label + " slipped");
          assert.ok(hand.getWorldQuaternion(new Quaternion()).normalize().angleTo(rotation) < .00001, label + " turned");
          const shoulderPoint = shoulder.getWorldPosition(new Vector3());
          if (!frame) start.copy(shoulderPoint);
          assert.ok(shoulderPoint.distanceTo(start) < .04, label + " pulled shoulder away from torso");
          const joint = elbow.getWorldPosition(new Vector3());
          const flex = joint.clone().sub(shoulderPoint).angleTo(position.sub(joint)) / degree;
          assert.ok(flex > 10 && flex <= 130, label + " elbow " + flex);
          const q = hand.quaternion;
          const angle = new Vector3(q.x, q.y, q.z).setLength(2 * Math.acos(q.w) / degree);
          const radial = support ? angle.z : -angle.z;
          assert.ok(Math.abs(angle.x) <= 40.001 && Math.abs(angle.y) < .001, label + " wrist flexion or twist");
          assert.ok(radial >= -30.001 && radial <= 20.001, label + " deviation " + radial);
          for (const { bone, previous } of joints) {
            const current = bone.getWorldQuaternion(new Quaternion()).normalize();
            if (frame) assert.ok(current.angleTo(previous) < 10 * degree, label + " snap in " + bone.name);
            previous.copy(current);
          }
        }
      }
    }
    kit?.dispose();
  }
});

test("the compact's near pull follows the exposed carrier through the fire clip and returns to the channel", async () => {
  const { scene, mixer, animations } = await loadRig();
  const parts = makePrimary("smg");
  const kit = new KitReload("smg", scene, parts);
  const fire = mixer.clipAction(animations.find(a => a.name === "Fire")!).setLoop(LoopOnce, 1).play();
  fire.paused = fire.clampWhenFinished = true;
  const point = new Vector3();
  const position = parts.bolt.geometry.getAttribute("position");
  const tip = Array.from({ length: position.count }, (_, i) => i).find(i => position.getZ(i) < -.048);
  assert.notEqual(tip, undefined);
  let travel = 0;
  for (let frame = 0; frame <= 12; frame++) {
    fire.time = frame / 120;
    mixer.update(0);
    kit.update(0, false);
    parts.bolt.localToWorld(point.fromBufferAttribute(position, tip!));
    assert.ok(point.x > -.188 && point.x < -.051, "pull stays on its guide");
    if (!frame) travel = point.x;
    if (frame === 3) assert.ok(travel - point.x > .05);
    if (frame === 12) assert.ok(Math.abs(travel - point.x) < .00001);
  }
  kit.dispose();
});

test("the elbow yields under recoil without pulling the grip loose or accumulating motion during pause", async () => {
  const { scene, mixer } = await loadRig();
  mixer.update(0);
  const arm = new ViewModelArm(scene, true);
  const motion = new Ak47Motion();
  const sample = () => {
    arm.restore();
    mixer.update(0);
    arm.apply(motion.armPose);
    const point = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new Vector3());
    return { elbow: point("L_forearm"), wrist: point("SupportHand"), thumb: point("GripContact_thumb") };
  };
  const idle = sample();
  for (let frame = 0; frame < 20; frame++) motion.update(.1, 0, true, 0, 0);
  assert.notEqual(motion.pose.y, 0);
  assert.deepEqual(sample(), idle, "breathing moves the stock with the shoulder");
  motion.shot();
  motion.update(1 / 30, 0, true, 0, 0);
  const fired = sample();
  assert.ok(fired.elbow.distanceTo(idle.elbow) > .005);
  assert.ok(fired.wrist.distanceTo(idle.wrist) < .000001 && fired.thumb.distanceTo(idle.thumb) < .000001);
  assert.deepEqual(sample(), fired);
  motion.reset();
  assert.deepEqual(sample(), idle);
});

for (const id of ["m4", "smg"] as const) {
  test(id + " follows the shared release, vertical seat and ready marks at 30, 60 and 120 Hz", async () => {
    const { scene, mixer, action } = await loadRig();
    const parts = makePrimary(id);
    const pose = new KitReload(id, scene, parts);
    const marks = WEAPONS[id].reload;
    const rig = scene.getObjectByName("AK47_Rig")!;
    const wrist = scene.getObjectByName("SupportHand")!;
    const glove = scene.getObjectByName("L_GloveAndForearm");
    assert.ok(glove instanceof SkinnedMesh);
    const sample = (seconds: number, empty = true) => {
      action.time = pose.handTime(seconds, empty);
      mixer.update(0);
      pose.update(seconds, empty);
      scene.updateMatrixWorld(true);
      return wrist.getWorldPosition(new Vector3());
    };
    const idle = sample(0);
    const seated = parts.mag.matrixWorld.clone();
    if (id === "smg") {
      assert.equal(parts.release, null);
      const local = rig.matrixWorld.clone().invert().multiply(glove.matrixWorld);
      const wristLocal = idle.clone().applyMatrix4(rig.matrixWorld.clone().invert());
      assert.ok(wristLocal.x < -.01, "support wrist stays behind the shroud centre");
      const well = new Box3(new Vector3(-.110, .011, -.018), new Vector3(-.049, .049, .018));
      const heel = new Vector3();
      for (let i = 0; i < glove.geometry.getAttribute("position").count; i++) {
        glove.getVertexPosition(i, heel).applyMatrix4(local);
        assert.ok(!well.containsPoint(heel), "tucked glove must clear the well");
      }
    }
    for (const fps of [30, 60, 120]) {
      for (const empty of [false, true]) {
        let previous = idle;
        for (let frame = 0; frame <= Math.round(marks.end * fps); frame++) {
          const seconds = Math.min(frame / fps, marks.end);
          const point = sample(seconds, empty);
          assert.ok(point.distanceTo(previous) * fps < 5, `${id} wrist snap at ${seconds}`);
          previous = point;
          if (seconds <= marks.release || seconds >= marks.latch) {
            assert.ok(parts.mag.position.length() < 1e-6);
          }
          if (seconds >= marks.hook && seconds <= marks.latch) {
            assert.equal(parts.mag.quaternion.w, 1);
            assert.ok(Math.abs(parts.mag.position.z) < 1e-6);
          }
        }
        assert.ok(sample(marks.end, empty).distanceTo(idle) < 1e-5);
        assert.ok(parts.mag.matrixWorld.equals(seated));
      }
    }
    sample(marks.drop);
    assert.ok(!parts.mag.visible);
    // Probe the actual skinned pads against the magazine body in its
    // straightened frame. Exclude the raised ribs and baseplate here.
    for (const t of [marks.newMagazineInView, marks.hook, marks.latch]) {
      sample(t);
      const local = parts.mag.matrixWorld.clone().invert().multiply(glove.matrixWorld);
      const skin = glove.geometry.getAttribute("skinIndex");
      const point = new Vector3();
      let thumb = -Infinity, finger = -Infinity, deepest = 0;
      for (let i = 0; i < skin.count; i++) {
        glove.getVertexPosition(i, point).applyMatrix4(local);
        const x = id === "m4" ? point.x + .030 + .225 * point.y : point.x + .080;
        const inside = Math.min((id === "m4" ? .027 : .0185) - Math.abs(x), .012 - Math.abs(point.z),
          .052 - point.y, point.y + (id === "m4" ? .123 : .141));
        const name = glove.skeleton.bones[skin.getX(i)]!.name;
        if (name === "L_thumb03") thumb = Math.max(thumb, inside);
        if (name === "L_f_index02") finger = Math.max(finger, inside);
        deepest = Math.max(deepest, inside);
      }
      assert.ok(thumb > -.001 && finger > -.001, `lost contact at ${t}`);
      assert.ok(deepest < .0016, `glove crosses the magazine by ${deepest} at ${t}`);
    }
    sample(marks.newMagazineInView);
    assert.ok(parts.mag.visible && parts.topRound.visible);
    assert.ok(parts.mag.position.y < -.1);
    sample(marks.hook);
    assert.ok(parts.mag.position.y < -.05);
    sample(marks.latch);
    assert.equal(parts.bolt.position.x < 0, id === "m4");

    if (id === "m4") {
      // The thumb pad, not just its joint, must reach the near face of the catch.
      const stop = new Box3(new Vector3(-.0725, .0675, -.027), new Vector3(-.0575, .0805, -.023));
      const gap = (empty: boolean) => {
        sample(marks.readyEmpty, empty);
        const inverse = rig.matrixWorld.clone().invert().multiply(glove.matrixWorld);
        const point = new Vector3();
        let distance = Infinity;
        for (let i = 0; i < glove.geometry.getAttribute("position").count; i++) {
          glove.getVertexPosition(i, point).applyMatrix4(inverse);
          distance = Math.min(distance, stop.distanceToPoint(point));
        }
        return distance;
      };
      assert.ok(gap(true) < .001, "the empty reload taps the release");
      assert.equal(parts.bolt.position.x, 0);
      assert.ok(gap(false) > .035, "the partial reload goes straight home");
      const paddle = parts.release;
      assert.ok(paddle);
      const face = new Box3(new Vector3(-.006, .010, -.0055), new Vector3(.006, .020, -.0055));
      const skin = glove.geometry.getAttribute("skinIndex");
      const pad = Array.from({ length: skin.count }, (_, i) => i)
        .filter(i => glove.skeleton.bones[skin.getX(i)]!.name === "L_thumb03");
      const vertex = new Vector3();
      for (const speed of [1, 1.35]) for (const fps of [30, 60, 120]) {
        const step = speed / fps;
        let frames = 0;
        for (let i = Math.floor((marks.readyEmpty - .048) / step); i * step <= marks.readyEmpty + .048; i++) {
          const t = i * step;
          if (t < marks.readyEmpty - .048) continue;
          sample(t);
          const local = paddle.matrixWorld.clone().invert().multiply(glove.matrixWorld);
          let distance = Infinity;
          for (const index of pad) {
            glove.getVertexPosition(index, vertex).applyMatrix4(local);
            distance = Math.min(distance, face.distanceToPoint(vertex));
            if (Math.abs(vertex.x) < .006 && Math.abs(vertex.y - .015) < .005) {
              assert.ok(vertex.z < -.004, "thumb must not pass through the release");
            }
          }
          assert.ok(distance < .001, `thumb lost the paddle at ${t} s (${fps} Hz, ${speed}x)`);
          assert.equal(parts.bolt.position.x < 0, t < marks.readyEmpty);
          frames++;
        }
        assert.ok(frames >= 2, "sample the catch even at the lowest accelerated frame rate");
      }
      // In the camera mount, world Z is the horizontal direction. The
      // thumb used to sweep sideways by almost a hand width in one frame.
      const tip = scene.getObjectByName("L_thumb03")!;
      sample(marks.readyEmpty);
      let previous = tip.getWorldPosition(vertex).z;
      for (let frame = 1; frame <= 14; frame++) {
        sample(marks.readyEmpty + frame / 60);
        const current = tip.getWorldPosition(vertex).z;
        assert.ok(Math.abs(current - previous) < .030, "thumb flick during release follow-through");
        previous = current;
      }
      sample(marks.readyEmpty - .04);
      assert.ok(paddle.rotation.x < -.20);
      const held = parts.bolt.position.x;
      sample(marks.readyEmpty - .019);
      assert.ok(parts.bolt.position.x > held && parts.bolt.position.x < 0, "carrier closes through the press");
      sample(marks.readyEmpty);
      assert.equal(Math.abs(paddle.rotation.x), 0);
      sample(marks.readyEmpty - .04, false);
      assert.equal(paddle.rotation.x, 0);
    }
    pose.dispose();
    assert.equal(parts.receiver.parent, null);
    assert.equal(parts.mag.parent, null);
    assert.equal(rig.position.length(), 0);
    assert.equal(scene.getObjectByName("L_Armature")!.position.length(), 0);
  });
}
