import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Group, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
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
  return { root, animation: new RaiderAnimation(scene, animations) };
}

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
