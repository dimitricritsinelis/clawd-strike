import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Scene, Vector3 } from "three";
import { AGENT_HZ, AGENT_TICKS } from "../../../../shared/agentRanked";
import { AgentCourse, spiceStreetStart } from "../game/AgentCourse";
import { advanceCourse, applyCombatBuff, resolveCombatShot } from "../game/agentCombat";
import { Game, type WeaponShotPayload } from "../game/Game";
import { LocalRunStats } from "../game/LocalRunStats";
import { parseBlockoutSpec } from "../map/spec/parseMapSpec";
import { PlayerController } from "../sim/PlayerController";
import { intersectsAabb } from "../sim/collision/Aabb";
import { WorldColliders, type RuntimeColliderAabb } from "../sim/collision/WorldColliders";
import { getGameplayTuning } from "../tuning/gameplayTuning";
import { BuffManager } from "./BuffManager";

const hz = AGENT_HZ * AGENT_TICKS;
const tuning = getGameplayTuning("desktop-agent");
const map = parseBlockoutSpec(JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8")));
const colliders: RuntimeColliderAabb[] = JSON.parse(readFileSync(new URL("../../../../../server/agent/colliders.json", import.meta.url), "utf8"));
const world = new WorldColliders(colliders, map.playable_boundary, map.traversalSurfaces);
const start = spiceStreetStart(map);

function managed(seed = 2) {
  const buffs = new BuffManager(new Scene(), { tuning: tuning.buffs });
  buffs.setAgentSeed(seed);
  return buffs;
}

// Exercise the browser/replay hook in isolation, with the installed static world.
function fixture(seed = 2) {
  const game = new Game({
    simulationOnly: true, controlMode: "agent", mapId: map.mapId, seedOverride: null,
    gameplayTuning: tuning, createEnvironmentMap: () => null,
  });
  game.installColliders(map, null, colliders);
  game.course = new AgentCourse(map, seed);
  const stats = new LocalRunStats(tuning.identity);
  const buffs = managed(seed);
  buffs.setOnBuffActivated((type, context) => applyCombatBuff(game, tuning.buffs, type, context));
  buffs.setOnBuffExpired(type => applyCombatBuff(game, tuning.buffs, type, "expired"));
  function tick(count: number, pos: { x: number; y: number; z: number } = start) {
    for (let i = 0; i < count; ++i) {
      advanceCourse(game, buffs, stats);
      buffs.update(1 / hz, pos);
    }
  }
  return { game, buffs, stats, tick, offer: () => buffs.cacheOffer };
}

test("the course opens two eight-second offers with no coordinates, score, rerolls or free pickup", () => {
  const { buffs, stats, tick, offer } = fixture();
  tick(25 * hz - 1);
  assert.equal(offer(), null);
  tick(1);
  const first = offer();
  assert.deepEqual(first, { zone: "GARDEN_ARCH", label: "Garden Arch", remainingS: 8, shootS: 3, walkS: 6 });
  const orb = buffs.droppedPickups[0]!;
  assert.equal(orb.charged, true);
  buffs.update(0, orb.getPosition());
  assert.deepEqual(offer(), first);
  tick(.4 * hz);
  assert.equal(offer()?.remainingS, 7.6);
  tick(7.6 * hz - 1);
  assert.equal(offer()?.remainingS, .1);
  tick(1);
  assert.equal(offer(), null);
  assert.equal(buffs.droppedPickups.length, 0);
  tick(52 * hz);
  assert.equal(offer()?.zone, "LINK_NORTH_EAST");
  assert.equal(buffs.droppedPickups.length, 1);
  tick(35 * hz);
  assert.equal(offer(), null);
  assert.deepEqual(buffs.cacheOutcomes.map(o => [o.atS, o.choice, o.durationS]), [[33, "expired", 0], [93, "expired", 0]]);
  assert.deepEqual(buffs.getActiveBuffs(), []);
  assert.equal(stats.score, 0);
  const repeat = fixture();
  repeat.tick(120 * hz);
  for (let i = 0; i < 50; i++) assert.deepEqual(buffs.onEnemyDeath(i, start), repeat.buffs.onEnemyDeath(i, start));
  buffs.clearAllBuffs();
  buffs.resetWaveProgress();
  assert.deepEqual(buffs.cacheOutcomes, []);
  const control = managed();
  for (let i = 0; i < 50; i++) assert.deepEqual(buffs.onEnemyDeath(i, start), control.onEnemyDeath(i, start));
  const retry = fixture();
  retry.tick(25 * hz);
  assert.deepEqual(retry.buffs.droppedPickups[0]?.getPosition(), orb.getPosition());
});

test("the direct shot spends the cache after damage, without clipping through cover or refilling pierce", () => {
  const { game, buffs, tick, stats } = fixture();
  tick(25 * hz);
  const orb = buffs.droppedPickups[0]!;
  const center = new Vector3().copy(orb.getPosition());
  const shoot = (travelDistance: number) => {
    const shot: WeaponShotPayload = {
      direction: center.clone().sub(game.camera.position).normalize(), travelDistance,
      hit: true, isFirstShot: true, burstIndex: 0, shotsThisFrame: 1, lateS: 0, patternYawDeg: 0,
    };
    return resolveCombatShot(game, buffs, shot);
  };
  // The center is occluded from Spice Street even if we supply the full weapon range.
  game.camera.position.set(start.x, 1.7, start.z);
  assert.equal(shoot(120).orbHit.hit, false);
  game.camera.position.copy(center).add(new Vector3(0, 0, -4));
  assert.equal(shoot(3.3).orbHit.hit, false, "a surface just before the pickup stops the shot");
  const { orbHit, oneTap } = shoot(4);
  assert.equal(oneTap, false);
  assert.ok(orbHit.hit);
  assert.equal(buffs.collectOrbAtIndex(orbHit.orbIndex), "one_tap");
  assert.equal(buffs.collectOrbAtIndex(orbHit.orbIndex), null);
  assert.equal(buffs.cacheOffer, null);
  assert.equal(shoot(4).oneTap, true);
  assert.deepEqual(buffs.cacheOutcomes, [
    { zone: "GARDEN_ARCH", label: "Garden Arch", choice: "shoot", atS: 25, durationS: 3 },
  ]);
  buffs.update(2, orb.getPosition());
  assert.equal(buffs.debugActivateBuff("one_tap"), "ignored");
  buffs.debugActivateBuff("berserker");
  buffs.onEnemyDeath(1, start);
  buffs.onNewWave();
  assert.equal(buffs.getActiveBuffs()[0]?.remainingS, 1);
  tick(hz - 1);
  assert.equal(buffs.isBuffActive("one_tap"), true);
  tick(1);
  assert.equal(buffs.isBuffActive("one_tap"), false);
  assert.equal(stats.score, 0);
});

test("walking replaces regular pierce with six seconds exactly and leaves the hunt combo intact", () => {
  const { buffs, tick, stats } = fixture();
  tick(25 * hz);
  buffs.rewardHunt();
  buffs.debugActivateBuff("one_tap");
  const pos = buffs.droppedPickups[0]!.getPosition();
  tick(1, { ...pos, y: 0 });
  assert.equal(buffs.droppedPickups.length, 0);
  assert.equal(buffs.cacheOffer, null);
  assert.equal(buffs.cacheOutcomes[0]?.choice, "walk");
  assert.equal(buffs.cacheOutcomes[0]?.durationS, 6);
  assert.deepEqual(buffs.getActiveBuffs().map(b => [b.type, b.durationS]), [["rapid_fire", 5], ["one_tap", 6]]);
  assert.equal(buffs.getActiveBuffs().find(b => b.type === "one_tap")?.remainingS, 6);
  tick(5 * hz);
  assert.equal(buffs.isBuffActive("rapid_fire"), false);
  assert.equal(buffs.isBuffActive("one_tap"), true);
  assert.equal(buffs.debugActivateBuff("one_tap"), "ignored");
  tick(hz - 1);
  assert.equal(buffs.isBuffActive("one_tap"), true);
  tick(1);
  assert.equal(buffs.isBuffActive("one_tap"), false);
  assert.equal(stats.score, 0);
});

test("all cache variants are off the active hunt, clear of cover and reachable on foot within eight seconds", () => {
  // Representative positions and turns inside the installed routes, including the ramp.
  type Route = [[number, number], ...[number, number][]];
  const routes: Record<string, Route> = {
    BATH_COURT: [[-6, 38], [-8, 44]],
    PALM_COURT: [[-5, 63], [-8, 54]],
    INDIGO_YARD: [[66, 31], [66, 24.5]],
    LOOM_HALL: [[61, 67], [60, 53], [66, 53]],
    NORTH_COURT: [[47, 71], [43, 75]],
    TEA_TERRACE: [[15, 61], [13, 45], [13, 38.5]],
  };
  const visited = new Set<string>();
  for (const [circuit, opens] of [[2, 25], [0, 25], [5, 25], [1, 25], [2, 85], [1, 85]] as const) {
    for (let variant = 0; variant < 4; ++variant) {
      const seed = circuit + (variant << (opens === 25 ? 3 : 5)) + 128;
      const course = new AgentCourse(map, seed);
      const stats = new LocalRunStats(tuning.identity);
      const buffs = managed(seed);
      for (let i = 0; i < hz * opens; i++) course.advance(start, stats, false);
      buffs.advanceCaches(course);
      const orb = buffs.droppedPickups[0]!;
      const zone = course.navigation(orb.getPosition(), 0, 0).zone;
      assert.equal(zone, buffs.cacheOffer?.zone);
      assert.notEqual(zone, course.target.id);
      assert.ok(!world.colliders.some(c => intersectsAabb(c, orb.getAabb())), String(zone));
      assert.equal(world.traversalSurfaces.sample(orb.spawnX, orb.spawnZ)?.elevationM, 0);
      visited.add(course.target.id);
      const [[x, z], ...turns] = routes[course.target.id]!;
      const player = new PlayerController();
      player.setWorld(world);
      player.setSpawn(x, 0, z);
      assert.equal(course.hunt(player.getPosition(), 0).inside, true);
      turns.push([orb.spawnX, orb.spawnZ]);
      for (let i = 0; i < hz * 8 && buffs.cacheOffer; i++) {
        const pos = player.getPosition();
        const [tx, tz] = turns[0]!;
        if (turns.length > 1 && Math.hypot(tx - pos.x, tz - pos.z) < .25) turns.shift();
        player.step(1 / hz, { forward: 1, right: 0, crouchHeld: false, jumpPressed: false },
          Math.atan2(pos.x - tx, pos.z - tz));
        course.advance(pos, stats, false);
        buffs.advanceCaches(course);
        buffs.update(1 / hz, pos);
      }
      assert.equal(buffs.cacheOutcomes[0]?.choice, "walk", course.target.id + " " + variant);
    }
  }
  assert.deepEqual(visited, new Set(Object.keys(routes)));
});

test("managed armor expires or breaks without refills, immunity overlap or Berserker extensions", () => {
  const { game, buffs } = fixture();
  buffs.debugActivateBuff("health_boost");
  assert.equal(game.getOvershield(), tuning.buffs.shieldHealth);
  game.setOvershield(7);
  buffs.update(3, start);
  assert.equal(buffs.debugActivateBuff("god_mode"), "ignored");
  assert.equal(buffs.debugActivateBuff("health_boost"), "ignored");
  assert.equal(game.getOvershield(), 7);
  buffs.debugActivateBuff("berserker");
  buffs.onEnemyDeath(1, start);
  buffs.update(1, start);
  assert.equal(game.getOvershield(), 0);
  buffs.debugActivateBuff("god_mode");
  assert.equal(buffs.debugActivateBuff("health_boost"), "ignored");
  buffs.update(2, start);
  assert.equal(buffs.debugActivateBuff("god_mode"), "ignored");
  buffs.onEnemyDeath(2, start);
  buffs.update(1, start);
  assert.equal(buffs.isBuffActive("god_mode"), false);
  assert.equal(buffs.debugActivateBuff("health_boost"), "activated");
  buffs.consumeBuff("health_boost");
  assert.equal(game.getOvershield(), 0);
});

test("charged offers replace one ordinary roll without taking away the guaranteed opening or next life", () => {
  const { game, tick } = fixture();
  tick(25 * hz);
  const buffs = new BuffManager(new Scene(), { tuning: { ...tuning.buffs, dropChancePerKill: 1 } });
  buffs.setAgentSeed(2);
  buffs.advanceCaches(game.course!);
  assert.equal(buffs.onEnemyDeath(0, start).dropped, true);
  assert.equal(buffs.onEnemyDeath(1, start).dropped, false);
  assert.equal(buffs.onEnemyDeath(2, start).dropped, true);
  buffs.clearAllBuffs();
  buffs.resetWaveProgress();
  assert.equal(buffs.onEnemyDeath(0, start).dropped, true);
  assert.equal(buffs.onEnemyDeath(1, start).dropped, true);
});

test("an ordinary orb reached on foot gives one more second than the same orb shot at range", () => {
  const at = { ...start, x: start.x + 10 };
  function pickup(walk: boolean) {
    const buffs = managed();
    for (let i = 0; i < 3; i++) if (buffs.onEnemyDeath(i, at).dropped) break;
    buffs.update(.01, walk ? at : start);
    if (!walk) assert.ok(buffs.collectOrbAtIndex(0));
    return buffs.getActiveBuffs()[0]!;
  }
  const walked = pickup(true), shot = pickup(false);
  assert.equal(walked.type, shot.type);
  assert.equal(walked.durationS, shot.durationS + 1);
});

test("each defensive window excludes all other protection until it ends", () => {
  const defense = ["vampire", "bullet_time", "health_boost", "god_mode"] as const;
  for (const type of defense) {
    const buffs = managed();
    assert.equal(buffs.debugActivateBuff(type), "activated");
    for (const other of defense) assert.equal(buffs.debugActivateBuff(other), "ignored");
    assert.equal(buffs.getActiveBuffs().length, 1);
    buffs.update(4, start);
    assert.equal(buffs.getActiveBuffs().length, 0);
  }
});

test("a nearby cache cannot be consumed through cover or credited twice", () => {
  const { game, tick } = fixture();
  tick(25 * hz);
  let reachable = false;
  const buffs = new BuffManager(new Scene(), { tuning: tuning.buffs, canReach: () => reachable });
  buffs.setAgentSeed(2);
  buffs.advanceCaches(game.course!);
  const position = buffs.droppedPickups[0]!.getPosition();
  buffs.update(1 / hz, position);
  assert.equal(buffs.cacheOutcomes.length, 0);
  assert.equal(buffs.isBuffActive("one_tap"), false);
  reachable = true;
  buffs.update(1 / hz, position);
  buffs.update(1 / hz, position);
  assert.equal(buffs.cacheOutcomes.length, 1);
  assert.equal(buffs.cacheOutcomes[0]?.choice, "walk");
});

test("the managed extension cue follows a clock that actually moved", () => {
  const buffs = managed();
  buffs.debugActivateBuff("berserker");
  buffs.debugActivateBuff("vampire");
  buffs.update(.5, start);
  buffs.onEnemyDeath(0, start);
  assert.equal(buffs.extendedLastKill, false);
  buffs.debugActivateBuff("rapid_fire");
  buffs.onEnemyDeath(1, start);
  assert.equal(buffs.extendedLastKill, false);
  buffs.update(.5, start);
  buffs.onEnemyDeath(2, start);
  assert.equal(buffs.extendedLastKill, true);
});

test("managed Berserker sustains offense and movement, with one bonus and fixed defensive clocks", () => {
  const buffs = managed();
  for (const type of ["rapid_fire", "speed_boost", "bullet_time", "berserker"] as const) {
    buffs.debugActivateBuff(type);
  }
  buffs.update(2, start);
  for (let i = 0; i < 6; ++i) buffs.onEnemyDeath(i, start);
  assert.deepEqual(buffs.getActiveBuffs().map(b => b.remainingS), [5, 5, 1, 4]);
  let bonus = 0;
  buffs.setOnBuffActivated((_type, _context, orb) => { if (orb?.berserkerBonus) ++bonus; });
  buffs.update(1, start);
  assert.equal(bonus, 1);
  assert.equal(buffs.isBuffActive("bullet_time"), false);
  assert.equal(buffs.debugActivateBuff("berserker"), "ignored");
  buffs.update(3, start);
  assert.equal(buffs.isBuffActive("berserker"), false);
});

test("an ordinary seed alone never enables managed pickups or short windows", () => {
  const course = new AgentCourse(map, 2);
  const stats = new LocalRunStats(tuning.identity);
  for (let i = 0; i < 25 * hz; ++i) course.advance(start, stats, false);
  for (const profile of ["desktop-human", "mobile-human", "desktop-agent"] as const) {
    const profileBuffs = getGameplayTuning(profile).buffs;
    const buffs = new BuffManager(new Scene(), { seed: 2, tuning: profileBuffs });
    buffs.advanceCaches(course);
    buffs.rewardHunt();
    assert.equal(buffs.cacheOffer, null);
    assert.deepEqual(buffs.droppedPickups, []);
    assert.deepEqual(buffs.getActiveBuffs(), []);
    buffs.debugActivateBuff("health_boost");
    buffs.debugActivateBuff("one_tap");
    assert.equal(buffs.getActiveBuffs()[0]?.persistent, true);
    assert.equal(buffs.getActiveBuffs()[1]?.durationS, profileBuffs.standardDurationS);
  }
});
