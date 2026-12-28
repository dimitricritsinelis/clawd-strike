import assert from "node:assert/strict";
import test from "node:test";
import { Vector3 } from "three";
import { Game } from "../game/Game";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { DESKTOP_HUMAN_GAMEPLAY_TUNING as tuning } from "../tuning/gameplayTuning";
import { EnemyController } from "./EnemyController";
import { EnemyProjectiles } from "./EnemyProjectiles";

function range(cover = false, positions: [number, number][] = [[0, -5]]) {
  const world = new WorldColliders([
    { id: "floor", kind: "floor_slab", min: { x: -10, y: -1, z: -10 }, max: { x: 10, y: 0, z: 10 } },
    { id: "wall", kind: "wall", min: { x: -2, y: 0, z: cover ? -2 : 6 }, max: { x: 2, y: 3, z: cover ? -1 : 7 } },
  ], { x: -10, y: -10, w: 20, h: 20 });
  const events: string[] = [];
  const game = new Game({
    controlMode: "human", gameplayTuning: tuning, mapId: "bazaar-map", seedOverride: 7,
    deferInputBindings: true, mountEl: {} as HTMLElement, createEnvironmentMap: () => null,
    onWeaponShot: () => assert.fail("enemy shots must never fire the player weapon"),
  });
  game["worldColliders"] = world;
  game["playerController"].setWorld(world);
  game.debugSetPlayerPose({ x: 0, y: 0, z: 0 }, 0);
  const manager = game["enemyManager"]!;
  const shooters = positions.map(([x, z], i) => new EnemyController(String(i), String(i), x, z, i + 1));
  let fire = false;
  // Hold the firing decision and spread constant. Exercise the real shot ray,
  // player collision, damage, kill callback and intermission.
  for (const shooter of shooters) {
    shooter.step = (_dt, _directive, targets, world, bodies, onShot) => {
      shooter["firingThisFrame"] = fire && shooter["tryFireAt"](targets[0]!, world, bodies, targets, onShot, 0);
    };
  }
  let fallS = 0;
  Object.assign(manager, {
    controllers: shooters, worldCollidersRef: world,
    visuals: shooters.map(() => ({
      update() {}, updateFx() {}, consumeFootstep: () => false, triggerShotFx() {},
      triggerHitReaction() { assert.fail("a shield block must never hit a shooter"); },
      startDeathFade() {}, updateDeathFade(dt: number) { fallS += dt; },
    })),
  });
  const bearings: number[] = [];
  game.setPlayerHitCallback((bearing, kind) => {
    events.push(kind);
    bearings.push(bearing);
  });
  game.setEnemyKillCallback((_name, headshot) => events.push(headshot ? "headshot" : "kill"));
  const shoot = () => { fire = true; game.update(.01); fire = false; };
  const tick = (n: number) => { for (let i = 0; i < n; i++) game.update(.1); };
  return { game, manager, shooters, events, bearings, shoot, tick, rounds: manager.projectiles.active, fallTime: () => fallS };
}

test("normal hitscan still spends Iron Skin immediately, Bullet Time waits for swept contact", () => {
  const { game, events, shoot, tick, rounds } = range();
  game.setOvershield(100);
  shoot();
  assert.equal(game.getOvershield(), 100 - tuning.enemy.combat.damagePerHit);
  game.setBulletTime(true);
  shoot();
  tick(4);
  assert.ok(Math.abs(rounds[0]!.position.z + 1) < 1e-8);
  game.update(0);
  assert.ok(Math.abs(rounds[0]!.position.z + 1) < 1e-8);
  assert.deepEqual(events, ["shield"]);
  tick(1);
  assert.deepEqual(events, ["shield", "shield"]);
  assert.equal(game.getOvershield(), 100 - 2 * tuning.enemy.combat.damagePerHit);
  assert.equal(rounds.length, 0);
});

test("God Mode blocks simultaneous hits on all four sides before Iron Skin without hurting the shooters", () => {
  for (const slow of [false, true]) {
    const { game, manager, shooters, events, bearings, shoot, tick, rounds } =
      range(false, [[0, -5], [5, 0], [0, 5], [-5, 0]]);
    game.setOvershield(50);
    game.setBulletTime(slow);
    game.setInvulnerable(true);
    const hp = game.getPlayerHealth();
    shoot();
    if (slow) {
      assert.equal(rounds.length, 4);
      assert.deepEqual(events, []);
      tick(5);
    }
    assert.deepEqual(events, ["god", "god", "god", "god"]);
    assert.equal(manager.getPlayerHealthDelta(), 0);
    assert.equal(game["shakeXVel"], 0);
    assert.equal(game["shakeYVel"], 0);
    assert.equal(rounds.length, 0);
    for (const [i, bearing] of bearings.entries()) {
      const diff = bearing - i * Math.PI / 2;
      assert.ok(Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))) < 1e-8);
    }
    game.setInvulnerable(false);
    tick(8);
    assert.equal(events.length, 4);
    assert.equal(game.getOvershield(), 50);
    assert.equal(game.getPlayerHealth(), hp);
    assert.ok(shooters.every(enemy => enemy.getHealth() === 100));
    shoot();
    if (slow) tick(5);
    assert.deepEqual(events.slice(4), ["shield", "shield", "break", "damage"]);
    assert.equal(game.getOvershield(), 0);
    assert.equal(game.getPlayerHealth(), hp - (4 * tuning.enemy.combat.damagePerHit - 50));
  }
});

test("wave completion clears pending rounds and advances the last fall at the correct speed", () => {
  for (const slow of [false, true]) {
    const { game, shooters, events, shoot, tick, rounds, fallTime } = range();
    game.setBulletTime(true);
    shoot();
    assert.equal(rounds.length, 1);
    game.setBulletTime(slow);
    shooters[0]!.applyDamage(100);
    tick(1);
    assert.deepEqual(events, ["kill"]);
    assert.equal(rounds.length, 0);
    const before = fallTime();
    game.updateWaveTransition(.1);
    assert.ok(Math.abs(fallTime() - before - (slow ? .025 : .1)) < 1e-8);
  }
});

test("a dodge, crouch or solid cover prevents both damage and shield impact", () => {
  for (const mode of ["strafe", "crouch", "cover"]) {
    const { game, events, shoot, tick, rounds } = range(mode === "cover");
    game.setBulletTime(true);
    game.setInvulnerable(true);
    shoot();
    if (mode === "strafe") game.debugSetPlayerPose({ x: 1, y: 0, z: 0 }, 0);
    if (mode === "crouch") game["playerController"].getCurrentHeight = () => 1.25;
    tick(12);
    assert.equal(rounds.length, 0);
    assert.deepEqual(events, []);
  }
});

test("expiry accelerates existing rounds and checks immunity at contact only", () => {
  const { game, events, shoot, tick, rounds } = range();
  game.setBulletTime(true);
  game.setInvulnerable(true);
  shoot();
  game.setInvulnerable(false);
  game.setBulletTime(false);
  tick(1);
  assert.ok(Math.abs(rounds[0]!.position.z + 1) < 1e-8);
  tick(1);
  assert.deepEqual(events, ["damage"]);
  game.setBulletTime(true);
  shoot();
  game.setInvulnerable(true);
  tick(5);
  game.setInvulnerable(false);
  tick(5);
  assert.deepEqual(events, ["damage", "god"]);
  assert.equal(rounds.length, 0);
});

test("a player crossing a miss between frames intercepts it only before solid cover", () => {
  let contacts = 0;
  const pool = new EnemyProjectiles(tuning, () => contacts++);
  const origin = new Vector3(0, 1, -.5), direction = new Vector3(0, 0, 1);
  const box = (x: number) => ({ minX: x - .3, maxX: x + .3, minY: 0, maxY: 1.8, minZ: -.3, maxZ: .3 });
  pool.launch({ origin, direction, rangeM: 8 });
  pool.launch({ origin, direction, rangeM: .1 });
  pool.update(.1, box(-.5), box(.5), true);
  assert.equal(contacts, 1);
  assert.equal(pool.active.length, 0);
});

test("solid cover stops hitscan before it reaches God Mode", () => {
  const { game, events, shoot, rounds } = range(true);
  game.setInvulnerable(true);
  shoot();
  assert.deepEqual(events, []);
  assert.equal(rounds.length, 0);
});
