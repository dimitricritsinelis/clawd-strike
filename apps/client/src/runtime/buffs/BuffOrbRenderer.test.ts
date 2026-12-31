import assert from "node:assert/strict";
import test from "node:test";
import { Color, InstancedBufferGeometry, Mesh, PerspectiveCamera, Scene } from "three";
import { BuffOrb } from "./BuffOrb";
import { BuffOrbRenderer, orbCenterY } from "./BuffOrbRenderer";
import { BUFF_DEFINITIONS, BUFF_TYPES, ORB_BOB_AMPLITUDE_M, ORB_BOB_FREQUENCY_HZ } from "./BuffTypes";

test("pickup transfer starts on the rising, hovering or sinking core without changing the collision center", () => {
  const orb = new BuffOrb({ x: 1, y: 2, z: 3 }, BUFF_DEFINITIONS.vampire, 3);
  const start = orb.getPosition();
  const bob = () => Math.sin(orb.getAge() * 2 * Math.PI * ORB_BOB_FREQUENCY_HZ + orb.bobPhase) * ORB_BOB_AMPLITUDE_M / 3;
  assert.ok(Math.abs(orbCenterY(orb) - 2.14) < 1e-6);
  orb.update(1);
  assert.ok(Math.abs(orbCenterY(orb) - start.y - bob()) < 1e-6);
  orb.update(1.825);
  assert.ok(Math.abs(orbCenterY(orb) - start.y - bob() + .1) < 1e-6);
  assert.deepEqual(orb.getPosition(), start);
});

test("all twelve powers share a depth pass, light and storm with distinct cores and matching HUD accents", () => {
  const scene = new Scene();
  const renderer = new BuffOrbRenderer(scene);
  const layers = [...scene.children];
  const orbs = BUFF_TYPES.map(type => new BuffOrb({ x: 0, y: 0, z: 0 }, BUFF_DEFINITIONS[type]));
  for (const orb of orbs) renderer.spawn(orb);

  assert.equal(layers.length, 4);
  assert.deepEqual(layers.filter(m => m.visible).map(m => m.name), [
    "buff-orb-occlusion", "buff-orb-pool", "buff-orb-storm",
  ]);
  const mask = layers[0];
  assert.ok(mask instanceof Mesh && mask.material.depthWrite && !mask.material.colorWrite);
  assert.ok(mask.renderOrder < layers[2]!.renderOrder);
  assert.equal(new Set(orbs.map(o => o.definition.orbEmissive)).size, BUFF_TYPES.length);
  assert.equal(scene.children.length, layers.length);
  let triangles = 0;
  for (const layer of layers) {
    assert.ok(layer instanceof Mesh && layer.geometry instanceof InstancedBufferGeometry);
    assert.equal(layer.geometry.instanceCount, orbs.length);
    triangles += (layer.geometry.index?.count ?? layer.geometry.getAttribute("position").count) / 3;
    const bright = layer.geometry.getAttribute("iColor");
    const deep = layer.geometry.getAttribute("iDeep");
    for (const { renderSlot, definition } of orbs) {
      const [r, g, b] = definition.vignetteColor.split(", ").map(Number);
      assert.equal(definition.orbColor, (r! << 16) | (g! << 8) | b!);
      assert.equal(new Color().fromBufferAttribute(bright, renderSlot).getHex(), definition.orbColor);
      assert.equal(new Color().fromBufferAttribute(deep, renderSlot).getHex(), definition.orbEmissive);
      assert.equal(deep.getW(renderSlot), BUFF_TYPES.indexOf(definition.type));
    }
  }
  // Two 16-sided discs, ground light and fourteen pickup trails. The old frames used 1,172.
  assert.ok(triangles <= 62, `${triangles} triangles per pickup`);
  renderer.dispose();
});

test("growth, pickup and reuse preserve the right color without adding draw calls", () => {
  const scene = new Scene();
  const renderer = new BuffOrbRenderer(scene, 1);
  const make = (type: typeof BUFF_TYPES[number]) => new BuffOrb({ x: 2, y: 0, z: 3 }, BUFF_DEFINITIONS[type]);
  const first = make("berserker");
  const second = make("vampire");
  const next = make("rapid_fire");
  renderer.spawn(first);
  renderer.spawn(second);
  assert.equal(scene.children.length, 4);
  const layer = scene.children[0];
  assert.ok(layer instanceof Mesh && layer.geometry instanceof InstancedBufferGeometry);
  const color = (slot: number) => new Color().fromBufferAttribute(layer.geometry.getAttribute("iColor"), slot).getHex();
  const current = (slot: number) => BUFF_TYPES[layer.geometry.getAttribute("iDeep").getW(slot)];
  const slot = first.renderSlot;
  assert.equal(color(slot), BUFF_DEFINITIONS.berserker.orbColor);
  assert.equal(current(slot), "berserker");
  renderer.collect(first);
  assert.equal(first.renderSlot, -1);
  renderer.update(0.25);
  assert.equal(color(slot), BUFF_DEFINITIONS.berserker.orbColor);
  assert.equal(scene.children.filter(m => m.visible).length, 4);
  renderer.update(0.5);
  renderer.spawn(next);
  assert.equal(next.renderSlot, slot);
  assert.equal(color(slot), BUFF_DEFINITIONS.rapid_fire.orbColor);
  assert.equal(current(slot), "rapid_fire");
  assert.equal(color(second.renderSlot), BUFF_DEFINITIONS.vampire.orbColor);
  assert.equal(current(second.renderSlot), "vampire");
  assert.equal(scene.children.filter(m => m.visible).length, 3);
  renderer.remove(second);
  renderer.collect(next);
  renderer.update(0.25);
  assert.deepEqual(scene.children.filter(m => m.visible).map(m => m.name), [
    "buff-orb-pool", "buff-orb-storm", "buff-orb-sparks",
  ]);
  renderer.update(0.5);
  assert.ok(scene.children.every(layer => !layer.visible));
  renderer.dispose();
  assert.equal(scene.children.length, 0);
});

test("a charged cache uses a distinct pattern and restores ordinary One Tap on slot reuse", () => {
  const scene = new Scene();
  const renderer = new BuffOrbRenderer(scene, 1);
  const charged = new BuffOrb({ x: 0, y: 0, z: 0 }, BUFF_DEFINITIONS.one_tap, 8, false, true);
  const ordinary = new BuffOrb({ x: 0, y: 0, z: 0 }, BUFF_DEFINITIONS.one_tap);
  const storm = scene.getObjectByName("buff-orb-storm");
  assert.ok(storm instanceof Mesh && storm.geometry instanceof InstancedBufferGeometry);
  const pattern = storm.geometry.getAttribute("iDeep");
  renderer.spawn(charged);
  assert.equal(pattern.getW(charged.renderSlot), BUFF_TYPES.length);
  renderer.remove(charged);
  renderer.spawn(ordinary);
  assert.equal(pattern.getW(ordinary.renderSlot), BUFF_TYPES.indexOf("one_tap"));
  assert.equal(renderer.getCapacity(), 1);
  assert.equal(scene.children.length, 4);
  renderer.dispose();
});

test("warmup compiles all layers, then pause freezes pickup trails and retry clears them", () => {
  const scene = new Scene();
  const renderer = new BuffOrbRenderer(scene);
  const visible = () => scene.children.filter(mesh => mesh.visible).length;
  const end = renderer.warmup(new PerspectiveCamera());
  assert.equal(visible(), 4);
  end();
  assert.equal(visible(), 0);
  const orb = new BuffOrb({ x: 0, y: 0, z: 2 }, BUFF_DEFINITIONS.chain_lightning);
  renderer.spawn(orb);
  renderer.collect(orb);
  renderer.update(.5);
  for (let i = 0; i < 120; i++) renderer.update(0);
  assert.equal(visible(), 3);
  renderer.clear();
  assert.equal(visible(), 0);
  renderer.spawn(orb);
  assert.equal(visible(), 2);
  renderer.remove(orb);
  assert.equal(visible(), 0);
  renderer.dispose();
});
