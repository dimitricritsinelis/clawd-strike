import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Scene, Vector3 } from "three";
import { WorldColliders, type RuntimeColliderAabb } from "../sim/collision/WorldColliders";
import {
  DESKTOP_AGENT_GAMEPLAY_TUNING as assault, DESKTOP_HUMAN_GAMEPLAY_TUNING, MOBILE_HUMAN_GAMEPLAY_TUNING,
  type GameplayTuning,
} from "../tuning/gameplayTuning";
import { EnemyController, resolveEnemyTierProfile, type EnemyDirective, type EnemyTarget } from "./EnemyController";
import { EnemyManager } from "./EnemyManager";
import { assaultBurstSpacing } from "./AssaultTactics";

test("only fresh bursts change tempo after the opening and on overtime rotations", () => {
  assert.equal(assaultBurstSpacing(19.99), 1);
  for (const round of [20, 40, 100, 120, 160]) {
    assert.equal(assaultBurstSpacing(round), 1.5);
    assert.equal(assaultBurstSpacing(round + 2), 1);
    assert.equal(assaultBurstSpacing(round + 15.99), 1);
    assert.equal(assaultBurstSpacing(round + 16), .8);
    assert.equal(assaultBurstSpacing(round + 19.99), .8);
  }
});

const target: EnemyTarget = {
  id: "player", team: "player", health: 100, aimHeightM: 1.7, position: { x: 0, y: 0, z: -10 },
};
const court = (...cover: RuntimeColliderAabb[]) => new WorldColliders([
  { id: "floor", kind: "floor_slab", min: { x: -30, y: -1, z: -30 }, max: { x: 30, y: 0, z: 30 } },
  ...cover,
], { x: -30, y: -30, w: 60, h: 60 });
const open = court();

// One exposed defender in a straight lane so its travel, rather than a
// difference between patrol routes, is the only reason a fixed ray misses.
function duel(seed: number, tier = 5, world = open) {
  const bot = new EnemyController("duelist", "guard", 0, 0, seed, 0, assault);
  const order: EnemyDirective = {
    role: "rifler", state: "OVERWATCH", tier, tierProfile: resolveEnemyTierProfile(tier, assault),
    assignedNodeId: null, targetNodeId: null, movePoint: null, holdPoint: null, focusPoint: null,
    peekOffsetM: 0, allowFire: false, aggressive: false, hasDirectSight: true,
    directiveAgeS: 0, debugReason: "open lane",
  };
  const step = (dt = 1/60, player = target) => bot.step(dt, order, [player], world, [], null, undefined, undefined, true);
  return { bot, order, step };
}

test("only seeded Agent fights past the opening engage new tactics, including seed zero", () => {
  const run = (tuning: GameplayTuning, seed: number | null, elapsed: number, kills: number) => {
    const manager = new EnemyManager(new Scene(), tuning, true);
    if (seed !== null) manager.setAgentSeed(seed);
    const bot = new EnemyController("duelist", "guard", 0, 0, 4, 0, tuning);
    Object.assign(manager, { controllers: [bot], worldCollidersRef: open, waveNumber: 5, waveElapsedS: elapsed, assaultKills: kills });
    let low = 0;
    for (let i = 0; i < 90; i++) {
      manager.update(1/60, target.position, 100, open);
      low = Math.max(low, bot.getCrouchProgress());
    }
    return low;
  };
  assert.equal(run(assault, 0, 17, 44), 0, "a streak cannot skip the easy opening");
  assert.equal(run(assault, 0, 20, 0), 0, "stage one stays unchanged");
  assert.equal(run(assault, 0, 20, 10), 1);
  for (const tuning of [DESKTOP_HUMAN_GAMEPLAY_TUNING, MOBILE_HUMAN_GAMEPLAY_TUNING]) {
    assert.equal(run(tuning, 0, 110, 44), 0);
  }
  assert.equal(run(assault, null, 110, 44), 0, "manual practice does not opt in");
});

test("a lowered head is visible to a real hit, clear of a standing ray and behind low cover", () => {
  const { bot, order, step } = duel(4);
  order.allowFire = true;
  let firedLow = false;
  for (let i = 0; i < 55; i++) {
    step();
    const ray = bot.firedShot();
    if (ray && bot.getCrouchProgress() === 1) {
      firedLow = true;
      assert.equal(ray.origin.y, bot.getPosition().y + bot.getEyeHeightM());
    }
  }
  assert.ok(firedLow);
  assert.equal(bot.getCrouchProgress(), 1);
  const { x, y } = bot.getPosition();
  const wall = court({ id: "cover", kind: "wall", min: { x: -5, y: 0, z: -1 }, max: { x: 5, y: 1.38, z: -.8 } });
  assert.equal(bot.canSeeTarget(target, wall, []), false);
  assert.equal(bot.canSeeTarget(target, open, []), true);
  const manager = new EnemyManager(new Scene(), assault, true);
  manager.setAgentSeed(0);
  Object.assign(manager, { controllers: [bot], worldCollidersRef: open });
  const camera = new PerspectiveCamera(70, 1.5, .1, 200);
  camera.position.set(x, y + 1.67, 10);
  assert.equal(manager.findAimbotTarget(camera, new Vector3()), false);
  const direction = new Vector3(0, 0, -1);
  const shoot = () => manager.resolvePlayerShot(camera, direction, {
    direction, travelDistance: 20, hit: false, isFirstShot: true, lateS: 0, shotsThisFrame: 1, patternYawDeg: 0, burstIndex: 0,
  }, { oneTap: false, explosive: false, lightning: false })!;
  assert.equal(shoot().hits.length, 0);
  camera.position.y = y + 1.27;
  assert.equal(shoot().hits[0]?.isHeadshot, true);
  assert.equal(bot.isDead(), true);
  bot.reset(0, 0, 4);
  assert.equal(bot.getCrouchProgress(), 0);
  assert.equal(bot.getHeightM(), 1.8);
  assert.equal(bot.canSeeTarget(target, wall, []), true);
});

test("jumps have a visible load, a ballistic arc, hittable legs and a soft landing", () => {
  for (const dt of [1/30, 1/60, 1/120, assault.buffs.enemyTimeScale/60]) {
    const { bot, step } = duel(3);
    const manager = new EnemyManager(new Scene(), assault, true);
    manager["controllers"] = [bot];
    const ray = (height: number) => manager.checkRaycastHit(
      new Vector3(bot.getPosition().x, height, 5), new Vector3(0, 0, -1), 10);
    let peak = 0, air = 0, load = 0, recover = 0, landed = false;
    for (let i = 0; i < 1.5 / dt; i++) {
      step(dt);
      const { minY, maxY } = bot.getAabb();
      if (!bot.isGrounded()) {
        assert.ok(!landed);
        air += dt;
        peak = Math.max(peak, minY);
        assert.ok(bot.getJumpProgress() > 0);
        assert.ok(Math.abs(maxY - minY - 1.8) < 1e-9);
        if (minY > .56) {
          assert.equal(ray(.5).hit, false);
          assert.equal(ray(.88).hit, true);
          assert.equal(ray(minY + 1.68).hit, true);
        }
      } else if (!air) load = Math.max(load, bot.getCrouchProgress());
      else {
        landed = true;
        recover = Math.max(recover, bot.getCrouchProgress());
      }
    }
    assert.ok(load > .2 && recover > .3);
    assert.ok(peak > .58 && peak < .63);
    assert.ok(air > .45 && air <= .5);
    assert.ok(landed && bot.getPosition().y < .001 && bot.getJumpProgress() === 0);
  }
  const roof = court({ id: "roof", kind: "wall", min: { x: -5, y: 2, z: -5 }, max: { x: 5, y: 3, z: 5 } });
  for (const { bot, step } of [duel(3, 2), duel(3, 5, roof)]) {
    for (let i = 0; i < 90; i++) { step(); assert.ok(bot.isGrounded()); }
  }
});

test("a partner advances diagonally, a feint reverses under acceleration, and unseen moves reveal nothing", () => {
  const pressure = duel(1);
  for (let i = 0; i < 72; i++) pressure.step();
  const p = pressure.bot.getPosition();
  assert.ok(p.z < -2 && Math.abs(p.x) > 1.6);
  const feint = duel(2);
  let left = 0, right = 0, vx = 0;
  for (let i = 0; i < 75; i++) {
    const before = feint.bot.getPosition().x;
    feint.step();
    const x = feint.bot.getPosition().x;
    assert.ok(Math.abs((x - before) * 60 - vx) <= 14 / 60 + 1e-8);
    vx = (x - before) * 60;
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  assert.ok(left < -.5 && right > .4);
  const lose = (x: number) => {
    const { bot, step, order } = duel(1);
    for (let i = 0; i < 24; i++) step();
    order.hasDirectSight = false;
    const hidden = { ...target, position: { x, y: 0, z: 10 } };
    return Array.from({ length: 160 }, () => {
      step(1/60, hidden);
      return { ...bot.getPosition(), yaw: bot.getYaw(), stance: bot.getCrouchProgress() };
    });
  };
  assert.deepEqual(lose(-20), lose(20));
});

test("a landed hit prompts a delayed duck and a second hit cannot restart the reaction", () => {
  const change = (hits: number[]) => {
    const { bot, step } = duel(13);
    let first = Infinity, low = 0;
    for (let i = 0; i < 50; i++) {
      if (hits.includes(i)) bot.applyDamage(25);
      step();
      if (bot.getCrouchProgress() > 0) first = Math.min(first, i);
      low = Math.max(low, bot.getCrouchProgress());
    }
    return { first, low };
  };
  assert.equal(change([]).low, 0);
  const reaction = change([6]);
  assert.ok((reaction.first - 6) / 60 >= .16 && reaction.low === 1);
  assert.deepEqual(change([6, 11]), reaction);
});
