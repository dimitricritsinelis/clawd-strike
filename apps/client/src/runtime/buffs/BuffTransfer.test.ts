import assert from "node:assert/strict";
import test from "node:test";
import { Mesh, PerspectiveCamera, Scene, Vector3, type ShaderMaterial, type Vector4 } from "three";
import { BuffManager } from "./BuffManager";
import { BuffOrb } from "./BuffOrb";
import { BuffTransfer } from "./BuffTransfer";
import { BUFF_DEFINITIONS } from "./BuffTypes";
import type { WeaponViewModel } from "../weapons/Ak47AnimatedViewModel";

test("real pickups and refreshes report the collected orb, never wave carry or debug grants", () => {
  const manager = new BuffManager(new Scene());
  const seen: (BuffOrb | undefined)[] = [];
  manager.setOnBuffActivated((_type, _context, orb) => seen.push(orb));
  const orb = () => new BuffOrb({ x: 1, y: 0, z: 2 }, BUFF_DEFINITIONS.god_mode);
  const walk = orb(), shot = orb();
  manager["addOrb"](walk);
  manager.update(.016, { x: 1, y: 0, z: 2 });
  manager["addOrb"](shot);
  manager.collectOrbAtIndex(0);
  manager.reapplyActiveBuffEffects();
  manager.debugActivateBuff("rapid_fire");
  assert.deepEqual(seen, [walk, shot, undefined, undefined]);
  manager.dispose();
});

test("the third Berserker kill sends one bonus on the pickup clock, including across a pause", () => {
  const camera = new PerspectiveCamera(70, 1.5, .1, 100);
  const model = { viewModelCamera: camera, viewModelScene: new Scene() };
  const reduced = { matches: false };
  const fx = new BuffTransfer(model as WeaponViewModel, reduced as MediaQueryList);
  const manager = new BuffManager(new Scene());
  const mesh = model.viewModelScene.children[0] as Mesh;
  const events = (mesh.material as ShaderMaterial).uniforms.uEvents!.value as Vector4[];
  const position = { x: 1, y: 0, z: -8 };
  let granted = 0;
  manager.setOnBuffActivated((type, _context, orb) => {
    if (orb?.berserkerBonus) {
      granted++;
      fx.start(type, orb);
    }
  });
  manager.debugActivateBuff("berserker");
  for (let i = 0; i < 6; i++) manager.onEnemyDeath(i, position);
  manager.update(.01, camera.position);
  assert.equal(granted, 1);
  const bonus = events[0]!;
  assert.equal(bonus.w, -1);
  fx.start("rapid_fire", new BuffOrb(position, BUFF_DEFINITIONS.rapid_fire));
  fx.start("berserker", null);
  fx.update(.16, camera);
  assert.ok(bonus.x > 0);
  assert.equal(bonus.z, events[1]!.z);
  assert.ok(bonus.z < events[2]!.z);
  const held = bonus.clone();
  fx.update(0, camera);
  assert.deepEqual(bonus, held);
  fx.update(.17, camera);
  assert.ok(bonus.z < 1 && events[2]!.z > 1);
  fx.update(.14, camera);
  assert.equal(mesh.visible, false);
  reduced.matches = true;
  manager.update(15, camera.position);
  assert.equal(manager.debugActivateBuff("berserker"), "activated");
  for (let i = 0; i < 3; i++) manager.onEnemyDeath(i, position);
  manager.update(.01, camera.position);
  assert.equal(granted, 2, "reduced motion keeps the reward");
  assert.equal(mesh.visible, false);
  manager.dispose();
  fx.dispose();
});

test("pickup trails detach from a turning camera, follow a moving hand, pause, and clear on reset", () => {
  const camera = new PerspectiveCamera(75, 16/9, .01, 100);
  const hand = new Vector3(.3, -.45, 0);
  const model = {
    viewModelCamera: camera, viewModelScene: new Scene(),
    projectBuffPoint: (_anchor, out) => { out.copy(hand); return true; },
  } satisfies Partial<WeaponViewModel>;
  const reduced = { matches: false };
  const fx = new BuffTransfer(model as WeaponViewModel, reduced as MediaQueryList);
  const mesh = model.viewModelScene.children[0] as Mesh;
  const uniforms = (mesh.material as ShaderMaterial).uniforms;
  const events = uniforms.uEvents!.value as Vector4[];
  const event = events[0]!;
  const orb = new BuffOrb({ x: 0, y: -1, z: -3 }, BUFF_DEFINITIONS.vampire);
  orb.update(.9);
  fx.start("vampire", orb);
  fx.update(.05, camera);
  const x = event.x;
  camera.rotation.y = .15;
  fx.update(.12, camera);
  assert.notEqual(event.x, x);
  const attached = event.clone();
  camera.rotation.y = .32;
  fx.update(0, camera);
  assert.deepEqual(event, attached);
  hand.x = .5;
  fx.update(.04, camera);
  assert.equal(event.x, attached.x);
  assert.deepEqual(uniforms.uThumb!.value, hand);
  fx.update(.3, camera);
  assert.equal(mesh.visible, false);
  fx.start("vampire", null);
  assert.equal(mesh.visible, true);
  assert.equal(events[1]!.w, 1);
  fx.clear();
  assert.equal(mesh.visible, false);
  reduced.matches = true;
  fx.start("vampire", orb);
  assert.equal(mesh.visible, false);
  fx.dispose();
  assert.equal(model.viewModelScene.children.length, 0);
});
