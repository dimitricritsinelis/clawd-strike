import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Scene, Vector3 } from "three";
import { EnemyController } from "../enemies/EnemyController";
import { EnemyManager, resolveVisualHitReaction } from "../enemies/EnemyManager";
import { WorldColliders, type RuntimeColliderAabb } from "../sim/collision/WorldColliders";
import { Ak47FireController, type Ak47ShotEvent } from "../weapons/Ak47FireController";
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
  const shoot = ({ aimbot, ...buffs }: Partial<ShotBuffs> & { aimbot?: boolean }, round = shot) => {
    const target = new Vector3();
    const aimLocked = !!aimbot && manager.findAimbotTarget(camera, target);
    if (aimLocked) camera.lookAt(target);
    const direction = camera.getWorldDirection(new Vector3());
    return manager.resolvePlayerShot(camera, direction, { ...round, direction, aimLocked }, {
      oneTap: false, explosive: false, lightning: false, ...buffs,
    })!;
  };
  return { enemies, shoot, health: () => enemies.map(enemy => enemy.getHealth()), camera, manager };
}

test("Aimbot selects the nearest visible head to the crosshair, skipping covered and offscreen targets", () => {
  const { shoot, health } = encounter([[0,-10], [3,-6], [2,-8], [0,5], [12,-3]], [
    { id: "wall", kind: "wall", min: { x: -.6, y: 0, z: -5 }, max: { x: .6, y: 3, z: -4 } },
  ]);
  const result = shoot({ aimbot: true });
  assert.equal(result.hits[0]?.isHeadshot, true);
  assert.deepEqual(result.aimPoint, result.hits[0]!.worldPos);
  assert.equal(result.aimPoint?.z, -7.7);
  assert.ok(Math.abs(result.aimPoint.x - 7.7 * 2 / 8) < 1e-9);
  assert.deepEqual(health(), [100,100,0,100,100]);
  assert.equal(shoot({ aimbot: true }).kills, 1);
  const blocked = shoot({ aimbot: true });
  assert.equal(blocked.hits.length, 0);
  assert.equal(blocked.aimPoint, undefined);
  assert.deepEqual(health(), [100,0,0,100,100]);
});

test("a closer raider blocks an otherwise centered head until the next round", () => {
  const { shoot, health } = encounter([[0, -9], [.25, -4]]);
  assert.equal(shoot({ aimbot: true }).hits[0]?.enemyId, "1");
  assert.deepEqual(health(), [100, 0]);
  assert.equal(shoot({ aimbot: true }).hits[0]?.enemyId, "0");
  assert.deepEqual(health(), [0, 0]);
});

test("close shots from below hit the head face only if the center is also visible", () => {
  assert.equal(encounter([[0,-1]]).shoot({ aimbot: true }).hits[0]?.isHeadshot, true);
  const { shoot, health, camera, manager } = encounter([[0,-1]], [
    { id: "cover", kind: "wall", min: { x: -.5, y: 0, z: -.52 }, max: { x: .5, y: 1.48, z: -.5 } },
  ]);
  assert.equal(manager.findAimbotTarget(camera, new Vector3()), false);
  const blocked = shoot({ aimbot: true }, { ...shot, hit: true, travelDistance: .5 });
  assert.equal(blocked.aimPoint, undefined);
  assert.deepEqual(health(), [100]);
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

test("only a grounded target supplies the blast height and the impact point stays on the ray", () => {
  const { camera, enemies, shoot } = encounter([[0, -5]]);
  camera.position.y = .25;
  enemies[0]!["grounded"] = true;
  const grounded = shoot({ explosive: true });
  assert.equal(grounded.blastHeight, .25);
  assert.equal(grounded.explosion?.y, .25);
  enemies[0]!["grounded"] = false;
  const airborne = shoot({ explosive: true });
  assert.equal(airborne.blastHeight, undefined);
  assert.deepEqual(airborne.explosion, grounded.explosion);
});

test("a surface impact splashes on the exposed side and cannot earn headshots", () => {
  // Fire into all four faces. A reversed normal embeds the splash origin in the wall.
  for (const [x, z] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
    const center = new Vector3(x * 5.25, 1.5, z * 5.25);
    const extent = new Vector3(x ? .25 : 2, 1.5, z ? .25 : 2);
    const { camera, manager, health } = encounter([[4 * x + z, 4 * z + x], [6 * x + z, 6 * z + x]], [
      { id: "wall", kind: "wall", min: center.clone().sub(extent), max: center.clone().add(extent) },
    ]);
    const rounds: Ak47ShotEvent[] = [];
    new Ak47FireController({ seed: 7 }).update({
      deltaSeconds: 1 / 60, fireHeld: true, grounded: true, speedMps: 0,
      origin: camera.position, forward: new Vector3(x, 0, z), world: manager["worldCollidersRef"]!,
    }, round => rounds.push(round));
    const round = rounds[0]!;
    const result = manager.resolvePlayerShot(camera, new Vector3().copy(round.direction), round, {
      explosive: true, oneTap: true, lightning: false,
    })!;
    assert.equal(result.directHit, false);
    assert.equal(result.hits[0]?.isHeadshot, false);
    assert.deepEqual(health(), [60, 100]);
  }
});

test("a lone raider takes one combined shock per bullet, with the original hit reaction", () => {
  const { shoot, health, enemies } = encounter([[0,-5]]);
  for (const kills of [0, 1]) {
    const result = shoot({ lightning: true });
    assert.equal(result.kills, kills);
    assert.deepEqual(result.hits.map(hit => hit.damage), [50]);
    assert.deepEqual(health(), [kills ? 0 : 50]);
    assert.deepEqual(result.shock, { x: 0, y: 1.08, z: -5 });
    assert.deepEqual(result.arcs, []);
    assert.deepEqual(enemies[0]!.consumeHitReaction(), {
      headshot: false, killed: Boolean(kills),
      impact: { hitX: 0, hitY: 1.2, hitZ: -4.7, dirX: 0, dirY: 0, dirZ: -1 },
    });
  }
  const miss = shoot({ lightning: true });
  assert.equal(miss.shock, undefined);
  assert.equal(miss.kills, 0);
});

test("already lethal body shots, including One Tap, still shock without adding overkill damage", () => {
  for (const oneTap of [false, true]) {
    const { shoot, enemies } = encounter([[0,-5]]);
    enemies[0]!.applyDamage(75);
    const result = shoot({ lightning: true, oneTap });
    assert.ok(result.shock);
    assert.deepEqual(result.hits.map(hit => hit.damage), [oneTap ? 100 : 25]);
    assert.equal(result.hits[0]?.isHeadshot, false);
    assert.equal(result.kills, 1);
  }
});

test("shocks propagate up to 14 m once per death in reverse roster order and only after a kill", () => {
  const { shoot, health, enemies } = encounter([[28,-5], [14,-5], [0,-5], [-5,-5], [28.1,-5]], [
    { id: "wall", kind: "wall", min: {x:-3,y:0,z:-6}, max: {x:-2,y:3,z:-4} },
  ]);
  enemies[1]!.applyDamage(40);
  assert.equal(shoot({ lightning: true }).hits.length, 1);
  const result = shoot({ lightning: true });
  assert.deepEqual(result.arcs.map(arc => [arc.from.x, arc.to.x]), [[0,14], [14,28]]);
  assert.deepEqual(result.hits.map(hit => hit.damage), [50,60,60]);
  assert.deepEqual(health(), [40,0,0,100,100]);
  assert.equal(result.kills, 2);
  assert.equal(result.hits.some(h => h.isHeadshot), false);
});

test("a single Aimbot round combines splash and chain damage with only one headshot", () => {
  const { shoot, health, enemies } = encounter([[0,-6], [3,-6], [9,-6]]);
  const result = shoot({ aimbot: true, lightning: true, explosive: true });
  assert.ok(result.shock);
  assert.deepEqual(health(), [0,0,0]);
  assert.deepEqual(result.hits.map(hit => hit.damage), [100,100,120]);
  assert.equal(result.arcs.length, 3);
  assert.deepEqual(enemies.map(e => e.wasLastHitHeadshot()), [true,false,false]);
  assert.equal(result.kills, 3);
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

test("One Tap uses the fired ray, skips dead targets and stops at the first solid face", () => {
  const { camera, manager, enemies, health } = encounter([
    [4.5,-6], [0,-4], [3,-4], [6.23,-8.31], [1.5,-2], [6.75,-9],
  ], [{ id: "thin", kind: "wall", min: { x:5, y:0, z:-8.01 }, max: { x:7, y:3, z:-8 } }]);
  enemies[4]!.applyDamage(100);
  const rounds: Ak47ShotEvent[] = [];
  new Ak47FireController({ seed: 42 }).update({
    deltaSeconds: 1 / 60, fireHeld: true, grounded: true, speedMps: 0,
    origin: camera.position, forward: new Vector3(.6, 0, -.8), world: manager["worldCollidersRef"]!,
  }, round => rounds.push(round));
  const round = rounds[0]!;
  assert.equal(round.colliderId, "thin");
  const direction = new Vector3().copy(round.direction);
  const fire = () => manager.resolvePlayerShot(camera, direction, round, {
    oneTap: true, lightning: false, explosive: false,
  })!;
  const result = fire();
  assert.deepEqual(health(), [0,100,0,100,0,100]);
  assert.deepEqual(result.hits.map(h => h.enemyId), ["2","0"]);
  assert.equal(result.kills, 2);
  assert.deepEqual(result.rail, result.hits.map(h => h.worldPos));
  for (const { enemyId, worldPos } of result.hits) {
    const enemy = enemies[Number(enemyId)]!;
    const reaction = resolveVisualHitReaction(enemy.consumeHitReaction(), enemy.getPosition(), camera.position);
    assert.equal(reaction?.oneTap, true);
    assert.equal(reaction.dirX, direction.x);
    assert.equal(reaction.dirZ, direction.z);
    assert.equal(reaction.hitZ, worldPos.z);
  }
  assert.equal(fire().hits.length, 0, "a catch-up round cannot hit the same bodies twice");
});

test("One Tap pierces the full live roster on an open line and pays at most one headshot", () => {
  const { camera, shoot, enemies } = encounter(Array.from({ length: 10 }, (_, i) => [0, -15 + i]));
  camera.position.y = 1.66;
  const result = shoot({ oneTap: true });
  assert.equal(result.kills, 10);
  assert.equal(result.rail?.length, 10);
  assert.deepEqual(result.hits.filter(h => h.isHeadshot).map(h => h.enemyId), ["9"]);
  assert.deepEqual(enemies.filter(e => e.wasLastHitHeadshot()).map(e => e.id), ["9"]);
});

test("a locked rail detonates once at entry and chains from each pierced enemy after both direct kills", () => {
  const { camera, shoot, enemies, health } = encounter([[0,-21],[0,-4],[2,-4],[2,-21],[-2,-21]], [
    { id: "wall", kind: "wall", min: { x:-1.5, y:0, z:-22 }, max: { x:-1, y:3, z:-20 } },
  ]);
  camera.position.y = 1.674;
  const result = shoot({ aimbot: true, oneTap: true, explosive: true, lightning: true });
  assert.deepEqual(health(), [0,0,0,40,100]);
  assert.equal(result.kills, 3);
  assert.deepEqual(result.hits.map(h => [h.enemyId, h.damage]), [["1",100],["0",100],["2",100],["3",60]]);
  assert.deepEqual(enemies.map(e => e.wasLastHitHeadshot()), [false,true,false,false,false]);
  assert.deepEqual(result.rail, result.hits.slice(0, 2).map(h => h.worldPos));
  assert.deepEqual(result.aimPoint, result.hits[0]!.worldPos);
  assert.deepEqual(result.explosion, result.aimPoint);
  assert.deepEqual(result.arcs.map(arc => arc.from.z), [-4, -21]);
  assert.equal(enemies[2]!.consumeHitReaction()?.impact, null, "collateral kills have no rail impulse");
});

test("without a buff, only the first target on the ray takes ordinary damage", () => {
  const { shoot, health, enemies } = encounter([[0,-5],[0,-7],[1,-5]]);
  const result = shoot({});
  assert.equal(result.aimPoint, undefined);
  assert.equal(result.shock, undefined);
  assert.equal(result.explosion, undefined);
  assert.equal(result.hits.length, 1);
  assert.deepEqual(health(), [75,100,100]);
  assert.deepEqual(enemies[0]!.consumeHitReaction()?.impact, {
    hitX: 0, hitY: 1.2, hitZ: -4.7, dirX: 0, dirY: 0, dirZ: -1,
  });
});

for (const [weapon, body] of [["ak47", 25], ["m4", 22], ["smg", 18]] as const) {
  test(weapon + " body damage, Chain Lightning and locked headshots use the firing gun", () => {
    const round = { ...shot, weapon };
    const bodyTest = encounter([[0, -8]]);
    assert.equal(bodyTest.shoot({}, round).hits[0]?.damage, body);
    assert.equal(bodyTest.shoot({ lightning: true }, round).hits[0]?.damage, body + 25);
    const head = encounter([[0, -8]]).shoot({ aimbot: true }, round);
    assert.equal(head.hits[0]?.isHeadshot, true);
    assert.equal(head.hits[0]?.damage, 100);
    assert.equal(head.kills, 1);
  });
}
