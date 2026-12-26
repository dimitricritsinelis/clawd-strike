import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Scene, Vector3 } from "three";
import { EnemyController } from "../enemies/EnemyController";
import { EnemyManager } from "../enemies/EnemyManager";
import { WorldColliders, type RuntimeColliderAabb } from "../sim/collision/WorldColliders";
import type { Ak47ShotEvent } from "../weapons/Ak47FireController";
import type { ShotBuffs } from "./playerShot";

const straight = new Vector3(0, 0, -1);
const shot: Ak47ShotEvent = {
  direction: straight, travelDistance: 200, hit: false,
  isFirstShot: true, lateS: 0, shotsThisFrame: 1, patternYawDeg: 0, burstIndex: 0,
};

function encounter(positions: [number, number][], walls: RuntimeColliderAabb[] = []) {
  const camera = new PerspectiveCamera(70, 1.5, .1, 200);
  camera.position.y = 1.2;
  const manager = new EnemyManager(new Scene());
  const enemies = positions.map(([x,z], i) => new EnemyController(String(i), String(i), x, z, i + 1));
  manager["controllers"] = enemies;
  manager["worldCollidersRef"] = new WorldColliders(walls, { x: -50, y: -50, w: 100, h: 100 });
  const shoot = (buffs: Partial<ShotBuffs>, round = shot) => manager.resolvePlayerShot(camera, straight, round, {
    oneTap: false, aimbot: false, explosive: false, lightning: false, ...buffs,
  })!;
  return { enemies, shoot, health: () => enemies.map(enemy => enemy.getHealth()) };
}

test("Aimbot selects the nearest visible head to the crosshair per bullet, ignoring cover and offscreen candidates", () => {
  const { shoot, health } = encounter([[0,-10], [3,-6], [2,-8], [0,5], [12,-3]], [
    { id: "wall", kind: "wall", min: { x: -.6, y: 0, z: -5 }, max: { x: .6, y: 3, z: -4 } },
  ]);
  const wallShot = { ...shot, hit: true, travelDistance: 4 };
  const result = shoot({ aimbot: true }, wallShot);
  assert.equal(result.hits[0]?.isHeadshot, true);
  assert.deepEqual(result.aimPoint, result.hits[0]!.worldPos);
  assert.equal(result.aimPoint?.x, 2);
  assert.deepEqual(health(), [100,100,0,100,100]);
  assert.equal(shoot({ aimbot: true }, wallShot).kills, 1);
  const blocked = shoot({ aimbot: true }, wallShot);
  assert.equal(blocked.hits.length, 0);
  assert.equal(blocked.aimPoint, undefined);
  assert.deepEqual(health(), [100,0,0,100,100]);
});

test("explosions spare the direct target a second hit and respect cover, distance and open sky", () => {
  const { shoot, health } = encounter([[0,-5], [2,-5], [-2,-5], [5,-5]], [
    { id: "wall", kind: "wall", min: { x: -1.2, y: 0, z: -6 }, max: { x: -1, y: 3, z: -4 } },
  ]);
  const result = shoot({ explosive: true });
  assert.equal(result.hits.length, 2);
  assert.deepEqual(health(), [75,60,100,100]);
  const miss = encounter([[1,-5]]);
  assert.equal(miss.shoot({ explosive: true }).explosion, undefined);
  assert.deepEqual(miss.health(), [100]);
});

test("a surface impact splashes on the exposed side and cannot earn headshots", () => {
  const { shoot, health } = encounter([[1,-4], [1,-6]], [
    { id: "wall", kind: "wall", min: { x: -2, y: 0, z: -5.5 }, max: { x: 2, y: 3, z: -5 } },
  ]);
  const result = shoot({ explosive: true, oneTap: true }, {
    ...shot, hit: true, travelDistance: 5, hitPoint: {x:0,y:1.2,z:-5}, hitNormal: {x:0,y:0,z:1},
  });
  assert.equal(result.directHit, false);
  assert.equal(result.hits[0]?.isHeadshot, false);
  assert.deepEqual(health(), [60,100]);
});

test("shocks propagate once per death in reverse roster order and only after a kill", () => {
  const { shoot, health, enemies } = encounter([[12,-5], [6,-5], [0,-5], [-5,-5]], [
    { id: "wall", kind: "wall", min: {x:-3,y:0,z:-6}, max: {x:-2,y:3,z:-4} },
  ]);
  enemies[1]!.applyDamage(40);
  assert.equal(shoot({ lightning: true }).hits.length, 1);
  const result = shoot({ lightning: true, oneTap: true });
  assert.deepEqual(result.arcs.map(arc => arc.from.x), [0,6]);
  assert.deepEqual(health(), [40,0,0,100]);
  assert.equal(result.kills, 2);
  assert.equal(result.hits.some(h => h.isHeadshot), false);
});

test("a single Aimbot round combines splash and chain damage with only one headshot", () => {
  const { shoot, health, enemies } = encounter([[0,-6], [3,-6], [9,-6]]);
  const result = shoot({ aimbot: true, lightning: true, explosive: true });
  assert.deepEqual(health(), [0,0,40]);
  assert.deepEqual(result.hits.map(hit => hit.damage), [100,100,60]);
  assert.equal(result.arcs.length, 2);
  assert.deepEqual(enemies.map(e => e.wasLastHitHeadshot()), [true,false,false]);
  assert.equal(result.kills, 2);
});

test("shooting the ground near enemies splashes each once and leaves distant enemies safe", () => {
  const { shoot, health } = encounter([[1,-5],[-1,-5],[6,-5]], [
    { id: "floor", kind: "floor_slab", min: { x:-10, y:-1, z:-10 }, max: { x:10, y:0, z:10 } },
  ]);
  const result = shoot({ explosive: true }, {
    ...shot, hit: true, travelDistance: 5.14, hitPoint: { x:0, y:0, z:-5 }, hitNormal: { x:0, y:1, z:0 },
  });
  assert.equal(result.hits.length, 2);
  assert.deepEqual(health(), [60,60,100]);
});

test("without a buff, only the first target on the ray takes ordinary damage", () => {
  const { shoot, health, enemies } = encounter([[0,-5],[0,-7],[1,-5]]);
  const result = shoot({});
  assert.equal(result.aimPoint, undefined);
  assert.equal(result.explosion, undefined);
  assert.equal(result.hits.length, 1);
  assert.deepEqual(health(), [75,100,100]);
  assert.deepEqual(enemies[0]!.consumeHitReaction()?.impact, {
    hitX: 0, hitY: 1.2, hitZ: -4.7, dirX: 0, dirY: 0, dirZ: -1,
  });
});
