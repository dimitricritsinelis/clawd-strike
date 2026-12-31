import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PerspectiveCamera, Scene } from "three";
import { createLineOfSightScratch, hasLineOfSight } from "./enemyLineOfSight";
import { parseAnchorsSpec, parseBlockoutSpec } from "../map/spec/parseMapSpec";
import { WorldColliders, type WorldColliderKind } from "../sim/collision/WorldColliders";
import { DESKTOP_AGENT_GAMEPLAY_TUNING } from "../tuning/gameplayTuning";
import { EnemyManager } from "./EnemyManager";
import { setEnemyVisualModelStreamingEnabled } from "./EnemyVisual";
import { findTacticalPath, findZoneForPoint, type TacticalGraph } from "./TacticalGraph";
import { PLAYER_EYE_HEIGHT_M } from "../sim/PlayerController";
import { OVERTIME_SECONDS, SPRINT_SECONDS } from "../../../../shared/agentRanked";

// Use the installed layout, capsule movement and real perception. Only
// nameplate/muzzle drawing and the visual model loader need stand-ins.
const noop = () => {};
const context = { beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop, stroke: noop,
  measureText: (name: string) => ({ width: name.length * 30 }), strokeText: noop,
  fill: noop, fillText: noop, fillRect: noop,
  createRadialGradient: () => ({ addColorStop: noop }) };
Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => context }) } });
setEnemyVisualModelStreamingEnabled(false);

const source = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
const map = parseBlockoutSpec(source);
const anchors = parseAnchorsSpec(source);
type XYZ = [number, number, number];
const bounds = ([x,y,z]: XYZ) => ({ x, y, z });
const { colliders }: { colliders: { id: string; kind: WorldColliderKind; min: XYZ; max: XYZ }[] } =
  JSON.parse(readFileSync(new URL("../map/world/mapColliders.snapshot.json", import.meta.url), "utf8"));
const world = new WorldColliders(colliders.map(c => ({ ...c, min: bounds(c.min), max: bounds(c.max) })),
  map.playable_boundary, map.traversalSurfaces);
const start = { x: 28, y: 0, z: 7 };

function wave() {
  const manager = new EnemyManager(new Scene());
  manager.setTacticalContext(map, anchors);
  manager.spawn(world, { mode: "initial", playerPos: start, playerSpawnId: "A" });
  return manager;
}

function advance(manager: EnemyManager, seconds: number, pos = start) {
  for (let frame = 0; frame < Math.round(seconds * 30); frame++) manager.update(1/30, pos, 100, world);
  return manager.getDebugSnapshot();
}

test("reinforcements enter after kills three, six and nine, with ten pooled slots and one callback per life", () => {
  const manager = wave();
  const pool = [...manager["visuals"]];
  const prepared = manager["preparedSpawns"];
  for (const total of [10, 10, 12, 12, 14, 14, 14, 16, 16]) {
    const names: string[] = [], indices: number[] = [];
    manager.setKillCallback((name, _headshot, _pos, index) => { names.push(name); indices.push(index); });
    assert.equal(manager.getDebugSnapshot().aliveCount, 10);
    assert.equal(manager.getRemainingCount(), total);
    for (let kill = 1; kill <= total; kill++) {
      const target = manager.getDebugSnapshot().enemies[0]!;
      manager.applyDamageToEnemy(target.id, 999, true);
      assert.equal(manager.getRemainingCount(), total - kill);
      assert.equal(manager.allDead(), kill === total);
      const snapshot = advance(manager, .1);
      const activated = Math.min(total - 10, 2 * Math.floor(kill / 3));
      assert.equal(snapshot.aliveCount, 10 + activated - kill);
      assert.equal(snapshot.remainingCount, total - kill);
      assert.equal(names.length, kill);
      assert.equal(manager.getWaveCountdownS() !== null, kill === total);
    }
    assert.equal(new Set(names).size, total);
    assert.deepEqual(indices.sort((a,b) => a-b), Array.from({ length: total }, (_, i) => i));
    assert.ok(pool.every((visual, i) => visual === manager["visuals"][i]));
    assert.equal(manager["preparedSpawns"], prepared);
    assert.ok(manager.skipWaveCountdown());
    assert.ok(manager.updateWaveTransition(0));
  }
});

test("a Bullet Time wipe releases both pairs immediately, hidden, separated and with fresh identities", () => {
  const manager = wave();
  while (manager.getWaveNumber() < 5) manager.spawn(world, { mode: "respawn", playerPos: start });
  const graph = manager["tacticalGraph"]!;
  const before = manager["controllers"].map(c => c.name);
  const reported: string[] = [];
  manager.setKillCallback(name => reported.push(name));
  advance(manager, .1);
  manager.reportPlayerGunshot(manager["controllers"][0]!.getPosition());
  for (const bot of manager["controllers"]) manager["publicTargetIds"].set(bot, "old");
  // The admitted shooter dies before starting its burst.
  manager["attackTokenHolders"].add(manager["controllers"][0]!.id);
  manager["nextAttackTokenGrantAtS"] = null;
  assert.equal(manager.eliminateAllForDebug(), 10);
  assert.equal(manager.allDead(), false);
  assert.equal(manager.skipWaveCountdown(), false);
  assert.equal(manager.updateWaveTransition(5), false);
  const player = graph.nodeById.get("zone:INDIGO_YARD")!;
  manager.update(1/60, player, 100, world, undefined, undefined, true);
  const snap = manager.getDebugSnapshot();
  assert.equal(snap.aliveCount, 4);
  assert.equal(snap.remainingCount, 4);
  assert.equal(manager["closingWave"], false);
  assert.equal(manager["attackTokenHolders"].size, 0);
  assert.ok(manager["nextAttackTokenGrantAtS"]! > manager.getWaveElapsedS());
  assert.equal(manager.getWaveCountdownS(), null);
  assert.deepEqual(reported, before);
  assert.equal(new Set([...before, ...snap.enemies.map(e => e.name)]).size, 14);
  for (const bot of snap.enemies) {
    const slot = manager["controllers"].findIndex(c => c.id === bot.id);
    const controller = manager["controllers"][slot]!;
    assert.equal(manager["publicTargetIds"].has(controller), false);
    assert.equal(manager["localKnowledgeByEnemyId"].has(bot.id), false);
    assert.equal(manager["pendingSharedReports"].some(r => r.targetEnemyId === bot.id), false);
    assert.equal(manager["directiveMemoryByEnemyId"].has(bot.id), false);
    assert.equal(manager["attackTokenHolders"].has(bot.id), false);
    assert.equal(controller.isFiring(), false);
    assert.equal(bot.directSight, false);
    assert.ok(bot.spawnValidation?.valid);
    const p = bot.position;
    assert.equal(p.y, world.traversalSurfaces.sample(p.x, p.z)?.elevationM ?? 0);
    assert.notEqual(findZoneForPoint(graph, p.x, p.z, p.y)?.id, player.zoneId);
    assert.ok(Math.hypot(p.x - player.x, p.z - player.z) >= 18);
    for (const other of snap.enemies) {
      if (bot !== other) assert.ok(Math.hypot(p.x - other.position.x, p.z - other.position.z) >= 4);
    }
    for (const h of [.1, 1, 1.6, 1.8]) {
      assert.equal(hasLineOfSight(player, PLAYER_EYE_HEIGHT_M, p, h, world, [], createLineOfSightScratch()), false);
    }
  }
  const walking = advance(manager, 1, player);
  for (const { id, position } of walking.enemies) {
    const spawn = snap.enemies.find(bot => bot.id === id)!.position;
    const travel = Math.hypot(position.x - spawn.x, position.z - spawn.z);
    assert.ok(travel > .1 && travel < 6, `${id} travelled ${travel} m`);
  }
  const closest = walking.enemies[0]!;
  const approach = { ...closest.position, z: closest.position.z - .8 };
  manager.update(1/60, approach, 100, world);
  const firstContact = manager.getDebugSnapshot().enemies.find(e => e.id === closest.id)!;
  assert.ok(firstContact.directSight && firstContact.reactionRemainingS > 0);
  assert.equal(firstContact.mag, closest.mag);
  manager.applyDamageToEnemy(snap.enemies[0]!.id, 999);
  advance(manager, .1, player);
  assert.equal(manager["closingWave"], true);
  assert.equal(manager.eliminateAllForDebug(), 3);
  advance(manager, .1, player);
  assert.equal(reported.length, 14);
  assert.equal(manager.allDead(), true);
});

test("all three pairs can enter safely from every Bazaar room after a late-wave wipe", () => {
  const manager = wave();
  const graph = manager["tacticalGraph"]!;
  while (manager.getWaveNumber() < 7) manager.spawn(world, { mode: "respawn", playerPos: start });
  for (const [room, id] of graph.zoneCenterNodeIds) {
    const player = graph.nodeById.get(id)!;
    manager.spawn(world, { mode: "respawn", playerPos: player });
    manager.eliminateAllForDebug();
    manager.update(1/60, player, 100, world);
    const { enemies } = manager.getDebugSnapshot();
    assert.equal(enemies.length, 6, room);
    assert.equal(new Set(enemies.map(bot => bot.name)).size, 6);
    assert.equal(manager["closingWave"], false);
    for (const { position, spawnValidation } of enemies) {
      assert.ok(spawnValidation?.valid && spawnValidation.actualZoneId !== room, room);
      assert.ok(Math.hypot(position.x - player.x, position.z - player.z) >= 18, room);
      assert.equal(hasLineOfSight(player, PLAYER_EYE_HEIGHT_M, position, 1.6, world, [], createLineOfSightScratch()), false, room);
      for (const { position: other } of enemies) {
        if (position !== other) assert.ok(Math.hypot(position.x - other.x, position.z - other.z) >= 4, room);
      }
    }
  }
});

test("visible falls keep their impact in Bullet Time without holding reinforcements for the full fade", () => {
  const manager = wave();
  while (manager.getWaveNumber() < 3) manager.spawn(world, { mode: "respawn", playerPos: start });
  const player = { x: 28, y: 0, z: 16 };
  for (const [i, bot] of manager["controllers"].slice(0, 3).entries()) {
    // One hidden slot is available immediately. The pair must wait for
    // a second one without waiting for both visible bodies to fade.
    if (i === 0) bot.reset(40, 26, 7);
    else bot.reset(28, 19 + i, 7);
    bot.applyDamage(999);
  }
  const tick = () => manager.update(1/60, player, 100, world, undefined, undefined, true);
  tick();
  assert.equal(manager.getDebugSnapshot().aliveCount, 7);
  assert.equal(manager.getRemainingCount(), 9);
  for (let i = 0; i < 45; i++) tick();
  assert.equal(manager.getDebugSnapshot().aliveCount, 9);
  assert.equal(manager.getRemainingCount(), 9);
});

test("the same raider's name becomes brighter as it moves out of cover", () => {
  const manager = wave();
  const camera = new PerspectiveCamera(70, 16 / 9, .1, 100);
  camera.position.set(28, 1.6, 16);
  const enemy = manager["controllers"][0]!;
  const visual = manager["visuals"][0]!;
  for (const other of manager["controllers"].slice(1)) manager.applyDamageToEnemy(other.id, 100);
  const opacity = (x: number, z: number) => {
    enemy.reset(x, z, 3);
    visual.update(x, 0, z, 0, true);
    camera.lookAt(x, 1.6, z);
    manager.layoutNameplates(camera, 630);
    assert.equal(visual.nameSprite.nameVisible, true);
    return visual.nameSprite.material.opacity;
  };
  const behind = opacity(40, 26);
  assert.ok(behind > 0 && behind < 1);
  assert.equal(opacity(28, 21), 1);
  assert.equal(opacity(40, 26), behind);
});

function soundFixture(managed: boolean) {
  const manager = new EnemyManager(new Scene(), DESKTOP_AGENT_GAMEPLAY_TUNING);
  manager.setTacticalContext(map, anchors);
  if (managed) manager.setAgentSeed(1);
  manager.spawn(world, { mode: "initial", playerPos: start, playerSpawnId: "A" });
  const cues: string[] = [];
  const bearings: number[] = [];
  manager.onEnemySound = (kind, bearing) => {
    assert.ok(Number.isFinite(bearing));
    cues.push(kind);
    bearings.push(bearing);
  };
  const mover = manager["controllers"][0]!;
  for (const controller of manager["controllers"]) {
    controller.step = noop;
    controller.isFiring = () => false;
  }
  for (const visual of manager["visuals"]) visual.consumeFootstep = () => false;
  return { manager, mover, visual: manager["visuals"][0]!, cues, bearings };
}

test("nearby footsteps and shots are discrete and rate limited even with no sound device", () => {
  const { manager, mover, visual, cues } = soundFixture(true);
  const player = { x: 28, y: 0, z: 16 };
  visual.consumeFootstep = () => true;
  mover.reset(40, 26, 3); // Within range, beyond a solid wall.
  advance(manager, .2, player);
  assert.deepEqual(cues, []);
  mover.reset(28, 21, 3);
  advance(manager, .25, player);
  assert.deepEqual(cues, ["footstep"]);
  mover.isFiring = () => true;
  advance(manager, .2, player);
  assert.deepEqual(cues, ["footstep", "gunshot"]);
  mover.isFiring = () => false;
  visual.consumeFootstep = () => false;
  advance(manager, 1, player);
  assert.deepEqual(cues, ["footstep", "gunshot"]);
});

test("managed sound bearings respect the Fountain Court wall even at close range, but pass through its doorway", () => {
  const player = { x: 16, y: 0, z: 37 };
  const hidden = { x: 14, y: 0, z: 34 };
  const open = { x: 14, y: 0, z: 39 };
  const clear = (pos: typeof player) => hasLineOfSight(pos, 1.5, player, PLAYER_EYE_HEIGHT_M, world, [], createLineOfSightScratch());
  assert.equal(clear(hidden), false);
  assert.equal(clear(open), true);
  for (const managed of [true, false]) {
    const { manager, mover, visual, cues, bearings } = soundFixture(managed);
    // No audio device is attached. Keep the legacy practice behavior separate.
    mover.reset(hidden.x, hidden.z, 3);
    visual.consumeFootstep = () => true;
    advance(manager, .2, player);
    visual.consumeFootstep = () => false;
    mover.isFiring = () => true;
    advance(manager, .1, player);
    assert.deepEqual(cues, managed ? [] : ["footstep", "gunshot"]);
    if (!managed) continue;
    // Blocked contacts must not consume the directional hint cooldown.
    mover.reset(open.x, open.z, 3);
    advance(manager, 1 / 30, player);
    assert.deepEqual(cues, ["gunshot"]);
    mover.isFiring = () => false;
    visual.consumeFootstep = () => true;
    advance(manager, .4, player);
    assert.deepEqual(cues, ["gunshot", "footstep"]);
    assert.deepEqual(bearings, [-3 * Math.PI / 4, -3 * Math.PI / 4]);
  }
});

test("managed bearings have separate footstep and gunfire ranges, even down an open lane", () => {
  const { manager, mover, visual, cues } = soundFixture(true);
  const player = { x: 27, y: 0, z: 7 };
  assert.ok(hasLineOfSight({ ...player, z: 72 }, 1.5, player, PLAYER_EYE_HEIGHT_M, world, [], createLineOfSightScratch()));
  visual.consumeFootstep = () => true;
  mover.reset(27, 27, 3);
  advance(manager, .2, player);
  assert.deepEqual(cues, []);
  mover.isFiring = () => true;
  mover.reset(27, 72, 3);
  advance(manager, .2, player);
  assert.deepEqual(cues, []);
  mover.reset(27, 58, 3);
  advance(manager, .2, player);
  assert.deepEqual(cues, ["gunshot"]);
});

test("ranked agent names and radio markers require both public sight and current cover clearance", () => {
  const manager = new EnemyManager(new Scene(), DESKTOP_AGENT_GAMEPLAY_TUNING);
  manager.setTacticalContext(map, anchors);
  manager.spawn(world, { mode: "initial", playerPos: start, playerSpawnId: "A" });
  const camera = new PerspectiveCamera(70, 16 / 9, .1, 100);
  camera.position.set(28, 1.6, 16);
  const enemy = manager["controllers"][0]!;
  const visual = manager["visuals"][0]!;
  for (const other of manager["controllers"].slice(1)) manager.applyDamageToEnemy(other.id, 100);
  const move = (x: number, z: number) => {
    enemy.reset(x, z, 3);
    visual.update(x, 0, z, 0, true);
    camera.lookAt(x, 1.6, z);
  };
  const shown = () => {
    manager.layoutNameplates(camera, 630);
    return visual.nameSprite.visible;
  };
  move(40, 26);
  assert.equal(shown(), true, "unranked practice keeps its dim marker");
  manager.setAgentSeed(0);
  move(28, 21);
  manager["assaultCall"] = { caller: enemy, endS: 1, zoneId: "FOUNTAIN_COURT" };
  assert.equal(shown(), false, "no marker until a public sighting");
  assert.equal(manager.getVisibleTargets(camera, true)[0]?.callingBackup, true);
  assert.equal(shown(), true);
  move(40, 26);
  assert.equal(shown(), false, "new cover hides the marker between observations");
  assert.deepEqual(manager.getVisibleTargets(camera, true), []);
  move(28, 21);
  assert.equal(shown(), false, "old sight is discarded");
  assert.equal(manager.getVisibleTargets(camera, true).length, 1);
  assert.equal(shown(), true);
  manager.setAgentSeed(1);
  assert.equal(shown(), false, "a new run never inherits the previous sight");
});

test("the west arch gives the reachable raider the name even behind a nearer covered raider", () => {
  const manager = wave();
  const camera = new PerspectiveCamera(70, 16 / 9, .1, 100);
  camera.position.set(24, 1.6, 38.5);
  camera.lookAt(12, 1.6, 35.6);
  const [near, far, ...others] = manager["controllers"];
  for (const other of others) other.applyDamage(999);
  near!.reset(14, 35.25, 1);
  far!.reset(12, 35.6, 2);
  const first = manager["visuals"][0]!;
  const second = manager["visuals"][1]!;
  first.nameSprite.rename("Cardinal");
  second.nameSprite.rename("Marshall");
  first.update(14, 0, 35.25, 0, true);
  second.update(12, 0, 35.6, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.ok(first.nameSprite.depth < second.nameSprite.depth);
  assert.ok(first.nameSprite.visible && !first.nameSprite.exposed && !first.nameSprite.nameVisible);
  assert.ok(second.nameSprite.exposed && second.nameSprite.nameVisible);
  const full = second.nameSprite.material.map;
  manager.layoutNameplates(camera, 630, () => true);
  assert.ok(!second.nameSprite.nameVisible && second.nameSprite.exposed);
  assert.notEqual(second.nameSprite.material.map, full);
  manager.layoutNameplates(camera, 630);
  assert.equal(second.nameSprite.material.map, full);
});

test("overlapping names through cover keep distinct Vs, and the nearest name wins", () => {
  const manager = wave();
  const camera = new PerspectiveCamera(70, 16 / 9, 0.1, 100);
  camera.position.set(28, 1.6, 16);
  camera.lookAt(40, 1.6, 26);
  const target = { x: 40, y: 1.6, z: 26 };
  assert.equal(hasLineOfSight(camera.position, 0, target, 0, world, [], createLineOfSightScratch()), false);
  const visuals = manager["visuals"];
  for (const visual of visuals.slice(2)) visual.setRenderVisible(false);
  const far = visuals[0]!;
  const near = visuals[1]!;
  far.update(target.x, 0, target.z, 0, true);
  near.update(28, 0, 8, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.equal(far.nameSprite.material.depthTest, false);
  assert.equal(far.nameSprite.nameVisible, true);
  const fullTexture = far.nameSprite.material.map;
  assert.equal(near.nameSprite.visible, false);

  near.update(34, 0, 21, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.equal(near.nameSprite.nameVisible, true);
  assert.equal(far.nameSprite.visible, true);
  assert.equal(far.nameSprite.nameVisible, false);
  assert.notEqual(far.nameSprite.material.map, fullTexture);
  assert.notEqual(far.nameSprite.center.x, 0.5);
  manager.applyDamageToEnemy(manager["controllers"][1]!.id, 100);
  manager.layoutNameplates(camera, 630);
  assert.equal(near.nameSprite.visible, false);
  assert.equal(far.nameSprite.nameVisible, true);
  assert.equal(far.nameSprite.material.map, fullTexture);
  assert.equal(far.nameSprite.center.x, 0.5);
  manager.setNameplatesVisible(false);
  manager.layoutNameplates(camera, 630);
  assert.equal(far.nameSprite.visible, false);
});

test("a passing damage number temporarily replaces only the overlapping name with its red V", () => {
  const manager = wave();
  const camera = new PerspectiveCamera(70, 16 / 9, .1, 100);
  const [left, right, ...others] = manager["visuals"];
  for (const other of others) other.setRenderVisible(false);
  left!.update(-2, 0, -10, 0, true);
  right!.update(2, 0, -10, 0, true);
  manager.layoutNameplates(camera, 630, x => x < 560);
  assert.ok(left!.nameSprite.visible && !left!.nameSprite.nameVisible);
  assert.ok(right!.nameSprite.nameVisible);
  manager.layoutNameplates(camera, 630, () => false);
  assert.ok(left!.nameSprite.nameVisible && right!.nameSprite.nameVisible);
});

test("a doorway full of aligned raiders keeps separate markers without moving clear ones", () => {
  const manager = wave();
  const camera = new PerspectiveCamera(70, 16 / 9, 0.1, 100);
  camera.position.set(0, 1.58, 0);
  const visuals = manager["visuals"];
  const labels = visuals.map(v => v.nameSprite);
  for (const [i, visual] of visuals.entries()) visual.update(0, 0, -12 - i, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.equal(labels.filter(l => l.nameVisible).length, 1);
  assert.ok(labels[0]!.nameVisible);
  assert.ok(labels.every(l => l.visible && !l.material.depthTest));
  // Measure the rendered lateral offset for each marker in CSS pixels.
  const offsets = labels.map(l => (0.5 - l.center.x) * l.scale.x * 315 * camera.projectionMatrix.elements[5] / l.depth);
  offsets.sort((a, b) => a - b);
  for (let i = 1; i < offsets.length; i++) assert.ok(offsets[i]! - offsets[i - 1]! >= 12);

  // Still too close for text, but the two red Vs now fit on their own.
  const cachedMarker = labels[1]!.material.map;
  for (const v of visuals.slice(2)) v.setRenderVisible(false);
  const side = Math.sign(labels[1]!.center.x - 0.5);
  visuals[1]!.update(0.02 * side, 0, -13, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.equal(Math.sign(labels[1]!.center.x - 0.5), side, "subpixel head sway should not swap sides");
  visuals[1]!.update(0.6, 0, -13, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.ok(labels[1]!.visible && !labels[1]!.nameVisible);
  assert.equal(labels[1]!.center.x, 0.5);
  assert.equal(labels[1]!.material.map, cachedMarker);
  assert.ok(labels.slice(2).every(l => !l.visible));
  visuals[1]!.update(3, 0, -13, 0, true);
  manager.layoutNameplates(camera, 630);
  assert.ok(labels[0]!.nameVisible && labels[1]!.nameVisible);
});

test("both starts send two scouts through opposite mid arches and patrol the outer courts without intel", () => {
  for (const side of ["A", "B"] as const) {
    const manager = new EnemyManager(new Scene());
    manager.setTacticalContext(map, anchors);
    const pos = { ...start, z: side === "A" ? 7 : 85 };
    manager.spawn(world, { mode: "initial", playerPos: pos, playerSpawnId: side });
    manager.suppressPlayerIntelForDebug(20_000);
    const first = advance(manager, .1, pos);
    const scouts = first.enemies.filter(e => e.debugReason === "opening patrol");
    assert.deepEqual(scouts.map(e => e.targetNodeId).sort(),
      ["edge:FOUNTAIN_COURT->LINK_EAST_MID", "edge:FOUNTAIN_COURT->LINK_WEST_MID"]);
    const arrivals = new Map<string, number>();
    const rooms = new Set<string>();
    const graph = manager["tacticalGraph"]!;
    let pairedApproach = false;
    for (let tick = 1; tick <= 170; tick++) {
      const snapshot = advance(manager, .1, pos);
      const runners = snapshot.enemies.filter(e => e.debugReason === "opening patrol" && e.state === "ROTATE");
      pairedApproach ||= runners.some(a => runners.some(b => {
        const d = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
        return d >= 1 && d < manager["gameplayTuning"].buffs.splashRadiusM
          && a.targetNodeId !== b.targetNodeId && a.movePoint?.x === b.movePoint?.x && a.movePoint?.z === b.movePoint?.z;
      }));
      for (const enemy of snapshot.enemies) {
        const { x, z } = enemy.position;
        const zone = findZoneForPoint(graph, x, z)?.id;
        if (zone) rooms.add(zone);
        if (zone !== "FOUNTAIN_COURT" || arrivals.has(enemy.id)) continue;
        const scout = scouts.find(s => s.id === enemy.id);
        if (!scout) continue;
        const east = scout.targetNodeId!.endsWith("EAST_MID");
        assert.ok(east ? x > 35 && z > 39 && z < 44 : x < 21 && z > 36 && z < 41);
        arrivals.set(enemy.id, snapshot.waveElapsedS);
      }
    }
    const [firstS, secondS] = [...arrivals.values()];
    assert.ok(firstS && secondS && secondS - firstS > 1 && secondS < 10, JSON.stringify([...arrivals]));
    assert.ok(pairedApproach, "two different patrols should share an approach within splash range at " + side);
    for (const room of ["PALM_COURT", "INDIGO_YARD", "LOOM_HALL"]) assert.ok(rooms.has(room), side + room);
    assert.equal(manager.getDebugSnapshot().lastSeenPlayer, null);
  }
});

test("later waves launch two scouts even when mid is far from the adaptive starts", () => {
  const manager = wave();
  for (const pos of [start, { x: 28, y: 0, z: 40 }, { x: 66, y: 0, z: 26 }, { x: -4, y: 0, z: 62 }]) {
    manager.spawn(world, { mode: "respawn", playerPos: pos });
    manager.suppressPlayerIntelForDebug(1_000);
    const initial = manager.getDebugSnapshot();
    const scouts = advance(manager, .4, pos).enemies.filter(e => e.debugReason === "opening patrol");
    assert.equal(scouts.length, 2);
    for (const scout of scouts) {
      const from = initial.enemies.find(e => e.id === scout.id)!.position;
      assert.ok(Math.hypot(scout.position.x - from.x, scout.position.z - from.z) > .2);
    }
  }
});

test("ten enemies reserve distinct search destinations including both flanks after nine seconds", () => {
  const manager = wave();
  manager.suppressPlayerIntelForDebug(30_000);
  const before = advance(manager, 8.9);
  assert.equal(before.aliveCount, 10);
  assert.equal(before.searchPhase, "caution");
  assert.equal(before.squadTasks.length, 0);
  const after = advance(manager, 0.4);
  assert.equal(after.searchPhase, "probe");
  const destinations = new Set(after.squadTasks.map(t => t.zoneId));
  assert.equal(destinations.size, 10);
  const patrol = after.squadTasks.filter(t => t.reason === "outer patrol");
  assert.deepEqual(patrol.map(t => t.lane).sort(), ["east", "west"]);
  const later = advance(manager, 1);
  assert.ok(later.enemies.some(e => e.state === "ROTATE" && e.directiveAgeS >= 0.8));
  assert.equal(later.lastSeenPlayer, null);
  assert.equal(later.lastHeardPlayer, null);
});

test("only the final three start an immediate sweep and the next wave resets it", () => {
  const manager = wave();
  const bots = manager.getDebugSnapshot().enemies;
  for (const enemy of bots.slice(0, 6)) manager.applyDamageToEnemy(enemy.id, 100);
  assert.equal(advance(manager, 0.2).searchPhase, "caution");
  manager.applyDamageToEnemy(bots[6]!.id, 100);
  const three = advance(manager, 0.2);
  assert.equal(three.aliveCount, 3);
  assert.equal(three.searchPhase, "collapse");
  assert.equal(three.tier, 0);
  assert.equal(new Set(three.squadTasks.map(t => t.zoneId)).size, 3);
  assert.ok(three.enemies.every(e => !e.directSight && e.state === "ROTATE"));
  manager.spawn(world, { mode: "respawn", playerPos: start });
  const next = manager.getDebugSnapshot();
  assert.equal(next.searchPhase, "caution");
  assert.equal(next.squadTasks.length, 0);
  assert.equal(next.aliveCount, 10);
});

test("the last three finish searching a reported room without tracking a silent escape", () => {
  function afterGunshot(hidden: typeof start) {
    const manager = wave();
    const [listener, north, east, ...others] = manager["controllers"];
    for (const bot of others) bot.applyDamage(100);
    for (const bot of manager["controllers"]) bot.canSeeTarget = () => false;
    listener!.reset(28, 24, 1);
    north!.reset(28, 85, 2);
    east!.reset(47, 71, 3);
    advance(manager, 1/30);
    const shot = { x: 27.41, y: 0, z: 8.17 };
    manager.reportPlayerGunshot(shot);
    const reportedAt = manager.getWaveElapsedS();
    const beforeRadio = advance(manager, .2, hidden);
    assert.ok(beforeRadio.enemies.slice(1).every(e => e.targetNodeId !== "zone:SPAWN_A_COURTYARD"));
    const searching = advance(manager, 8.2, hidden);
    assert.equal(searching.lastHeardPlayer, null);
    assert.equal(searching.lastSeenPlayer, null);
    const tasks = searching.squadTasks.filter(t => t.reason === "last fight");
    assert.deepEqual(tasks.map(t => t.enemyId).sort(), [north!.id, east!.id].sort());
    assert.ok(tasks.every(t => t.zoneId === "SPAWN_A_COURTYARD" && t.untilS === reportedAt + 15));
    // The listener already reached the room and continued the normal sweep.
    assert.ok(searching.enemies.every(e => !e.directSight && e.mag === 30));
    assert.ok(searching.enemies.slice(1).every(e => e.targetNodeId === "zone:SPAWN_A_COURTYARD"
      && e.focusPoint?.z === e.movePoint?.z && e.focusPoint?.z !== shot.z));
    const expired = advance(manager, 7, hidden);
    assert.ok(expired.squadTasks.every(t => t.reason !== "last fight"));
    return searching.enemies.map(e => [e.targetNodeId, e.movePoint, e.focusPoint]);
  }
  assert.deepEqual(afterGunshot({ x: -5, y: 0, z: 63 }), afterGunshot({ x: 66, y: 0, z: 47 }));
});

test("a local footstep never gives the closing squad a longer combat search", () => {
  const manager = wave();
  const [listener, ...others] = manager["controllers"];
  for (const bot of others.slice(2)) bot.applyDamage(100);
  for (const bot of manager["controllers"]) bot.canSeeTarget = () => false;
  listener!.reset(28, 24, 1);
  advance(manager, .1);
  manager.reportPlayerFootstep(start, 6);
  assert.equal(advance(manager, .2).lastHeardPlayer?.source, "footstep");
  const expired = advance(manager, 3.2);
  assert.equal(expired.lastHeardPlayer, null);
  assert.ok(expired.squadTasks.every(t => t.reason !== "last fight"));
});

test("unheard reports leave no clue, steps stay local, and a gunshot takes time to relay", () => {
  const manager = wave();
  advance(manager, 0.1);
  manager.reportPlayerGunshot(start);
  manager.reportPlayerFootstep(start, 6);
  assert.equal(manager.getDebugSnapshot().lastHeardPlayer, null);
  const sound = { x: 6.5, y: 0, z: 69 };
  manager.reportPlayerFootstep(sound, 3, true);
  assert.equal(manager.getDebugSnapshot().lastHeardPlayer, null);
  manager.reportPlayerFootstep(sound, 6);
  const heard = manager.getDebugSnapshot().lastHeardPlayer;
  assert.ok(heard && !heard.precise && heard.source === "footstep");
  assert.notDeepEqual([heard.x, heard.z], [sound.x, sound.z]);
  assert.equal(manager["pendingSharedReports"].length, 0);
  manager.reportPlayerGunshot(sound);
  assert.ok(manager["pendingSharedReports"].length > 0);
  assert.equal(manager["sharedKnowledgeByEnemyId"].size, 0);
  advance(manager, 1.5);
  assert.ok(manager["sharedKnowledgeByEnemyId"].size > 0);
  for (const report of manager["sharedKnowledgeByEnemyId"].values()) {
    assert.ok(report.shared && !report.precise);
    assert.notDeepEqual([report.x,report.z],[sound.x,sound.z]);
  }
  advance(manager, 7);
  assert.equal(manager.getDebugSnapshot().lastHeardPlayer, null);
});

test("an unseen move into a spawn on a later wave never redirects the search", () => {
  function hidingAt(pos: typeof start) {
    const manager = wave();
    manager.spawn(world, { mode: "respawn", playerPos: start });
    manager.suppressPlayerIntelForDebug(25_000);
    const state = advance(manager, 11, pos);
    return [state.squadTasks, state.topSearchZones, state.enemies.map(e => [e.movePoint, e.focusPoint])];
  }
  assert.deepEqual(hidingAt(start), hidingAt({ x: -5, y: 0, z: 55 }));
});

test("a reported hold sends one flanker to an entrance without crossing the occupied room", () => {
  const manager = wave();
  const graph: TacticalGraph = manager["tacticalGraph"]!;
  const room = "INDIGO_YARD";
  const player = graph.nodeById.get("zone:" + room)!;
  const flankers = new Set<string>();
  let firstFlank = Infinity;
  for (let frame = 0; frame < 30 * 30; frame++) {
    if (frame % 30 === 0) manager.reportPlayerGunshot(player);
    manager.update(1/30, player, 100, world);
    if (frame % 5) continue;
    const { squadTasks } = manager.getDebugSnapshot();
    const inRoom = squadTasks.filter(t => t.zoneId === room);
    const flanking = inRoom.filter(t => t.kind === "flank");
    assert.ok(flanking.length <= 1 && inRoom.filter(t => t.advancing).length <= 1);
    for (const task of flanking) {
      firstFlank = Math.min(frame / 30, firstFlank);
      assert.ok(task.entryId);
      if (flankers.has(task.entryId)) continue;
      flankers.add(task.entryId);
      const path = findTacticalPath(graph, "zone:COVERED_SOUK", task.entryId, true);
      assert.equal(path.at(-1), task.entryId);
      assert.ok(path.slice(0,-1).every(id => graph.nodeById.get(id)!.zoneId !== room));
    }
  }
  assert.ok(firstFlank > 1 && firstFlank < 30, "expected a delayed coordinated response");
});

test("even a full hunt cannot refresh a lost sighting or follow a silent change of direction", () => {
  function hiddenMove(pos: typeof start) {
    const manager = wave();
    // Control only the sight sensors. Simulate the same real sighting, then
    // two different exits behind cover without sound or a second sighting.
    const [witness] = manager["controllers"];
    for (const controller of manager["controllers"]) controller.canSeeTarget = () => controller === witness;
    const sighting = { x: 47.61, y: 0, z: 39.42 };
    advance(manager, 0.1, sighting);
    assert.equal(manager.getDebugSnapshot().lastSeenPlayer?.x, sighting.x);
    for (const controller of manager["controllers"]) controller.canSeeTarget = () => false;
    advance(manager, 1.5, pos);
    const delayed = [...manager["sharedKnowledgeByEnemyId"].values()];
    assert.ok(delayed.length > 0 && delayed.every(report =>
      report.timeS <= 0.1 && !report.precise && report.x !== sighting.x));
    // Put the planner at maximum pressure, where it used to pull old
    // positions from the global blackboard for up to 58 seconds.
    manager["waveElapsedS"] = 56;
    const snap = advance(manager, 0.4, pos);
    assert.equal(snap.searchPhase, "pinch");
    assert.equal(snap.lastSeenPlayer, null);
    assert.equal(snap.lastHeardPlayer, null);
    assert.ok(snap.enemies.every(e => !e.directSight && e.debugReason !== "full hunt mode"));
    return snap.enemies.map(e => [e.id, e.targetNodeId, e.movePoint, e.focusPoint, e.mag]);
  }
  assert.deepEqual(hiddenMove({ x: 61, y: 0, z: 34 }), hiddenMove({ x: -8, y: 0, z: 43 }));
});

test("simultaneous deaths including the final kill each trigger one drop check in stable order", () => {
  const manager = wave();
  const reported: number[] = [];
  manager.setKillCallback((_name, _headshot, _pos, index) => reported.push(index));
  manager.applyDamageToEnemy(manager["controllers"][0]!.id, 100);
  advance(manager, 0.1);
  assert.deepEqual(reported, [0]);
  manager.eliminateAllForDebug();
  advance(manager, 0.2);
  assert.deepEqual(reported, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("respawns rotate names and retire old textures without changing raider IDs", () => {
  const manager = wave();
  const initial = manager.getDebugSnapshot().enemies;
  const labels = manager["visuals"].map(visual => visual.nameSprite);
  let disposed = 0;
  for (const label of labels) label.material.map!.addEventListener("dispose", () => disposed++);
  manager.spawn(world, { mode: "respawn", playerPos: start });
  const next = manager.getDebugSnapshot().enemies;
  assert.deepEqual(next.map(e => e.id), initial.map(e => e.id));
  assert.equal(new Set([...initial, ...next].map(e => e.name)).size, 20);
  assert.equal(disposed, 10);
  const feed: string[] = [];
  manager.setKillCallback(name => feed.push(name));
  manager.eliminateAllForDebug();
  advance(manager, .1);
  assert.deepEqual(feed.sort(), next.map(e => e.name).sort());
});

test("Bullet Time slows enemy movement and fire while wave time stays at normal speed", () => {
  function simulate(slow: boolean) {
    const manager = wave();
    const enemies = manager["controllers"];
    const spawn = enemies[0]!.getPosition();
    const player = { ...spawn, z: spawn.z - 1.5 };
    const initial = enemies.map(enemy => ({...enemy.getPosition()}));
    const distances = enemies.map(() => 0);
    for (let i = 0; i < 90; i++) {
      manager.update(1/30, player, 100, world, undefined, undefined, slow);
      for (const [index, enemy] of enemies.entries()) {
        const p = enemy.getPosition();
        const prev = initial[index]!;
        distances[index]! += Math.hypot(p.x - prev.x, p.z - prev.z);
        Object.assign(prev, p);
      }
    }
    assert.ok(Math.abs(manager.getWaveElapsedS() - 3) < .00001);
    return { distance: distances.reduce((a,b) => a+b), ammo: enemies[0]!.getMag() };
  }
  const normal = simulate(false);
  const slow = simulate(true);
  assert.ok(slow.distance > 0 && slow.distance < normal.distance * .65, JSON.stringify({normal, slow}));
  assert.ok(slow.ammo > normal.ammo, JSON.stringify({normal, slow}));
});

test("the visible reload tracks the real ammunition transfer through slow motion and cover changes", () => {
  const manager = wave();
  const guard = manager["controllers"][0]!;
  const visual = manager["visuals"][0]!;
  const update = visual.update.bind(visual);
  const samples: (number | undefined)[] = [];
  visual.update = (...args) => {
    samples.push(args[9]?.reloadPhase);
    update(...args);
  };
  guard.canSeeTarget = () => false;
  advance(manager, 1 / 30);
  assert.equal(samples.at(-1), undefined);
  Object.assign(guard, { reloading: true, mag: 5, reserve: 90 });
  let previous = 0;
  for (let step = 0; step < 180 && guard.isReloading(); step++) {
    guard.canSeeTarget = () => step > 26 && step < 48;
    manager.update(1 / 30, start, 100, world, undefined, undefined, step < 36);
    const phase = samples.at(-1);
    if (guard.isReloading()) {
      const seconds = manager["lastDirectiveByEnemyId"].get(guard.id)!.tierProfile.reloadTimeS;
      assert.ok(phase !== undefined && phase >= previous && phase <= 1);
      assert.ok(Math.abs(phase * seconds - guard.getReloadElapsedS()) < 1e-8);
      assert.equal(guard.getMag(), 5);
      previous = phase;
    }
  }
  assert.ok(previous > .95 && !guard.isReloading() && guard.getMag() > 5);
  assert.equal(samples.at(-1), undefined);
});

test("early defensive steps wait once for 400 ms, never fire and never delay a reload", () => {
  for (const waveNumber of [1, 2, 3]) {
    const manager = wave();
    while (manager.getWaveNumber() < waveNumber) manager.spawn(world, { mode: "respawn", playerPos: start });
    const guard = manager["controllers"][0]!;
    guard.reset(28, 10, 7);
    guard.canSeeTarget = () => true;
    // Isolate timing from cover selection and commit to one reachable point.
    manager["formation"].defensiveStep = () => ({ x: 30, z: 10 });
    advance(manager, 1/30);
    const initial = guard.getPosition().x;
    for (let frame = 0; frame < 12; frame++) {
      manager.applyDamageToEnemy(guard.id, 1);
      advance(manager, 1/30);
      assert.equal(guard.isFiring(), false);
      assert.equal(guard.getDebugSnapshot().state, "FALLBACK");
      if (waveNumber < 3) assert.ok(Math.abs(guard.getPosition().x - initial) < .02);
    }
    if (waveNumber === 3) assert.ok(guard.getPosition().x > initial + .8);
    advance(manager, .1);
    assert.ok(guard.getPosition().x > initial + .05);
    Object.assign(guard, { reloading: true });
    advance(manager, .2);
    assert.equal(guard.getDebugSnapshot().state, "RELOAD");
    assert.ok(guard.getReloadElapsedS() > .15);
  }
});

test("only a witness steps off a fallen teammate's line, without inventing player intel", () => {
  const manager = wave();
  manager.suppressPlayerIntelForDebug(5_000);
  const [ally, witness, other] = manager["controllers"];
  ally!.reset(28, 8, 1);
  witness!.reset(28, 10, 2);
  other!.reset(30, 10, 3);
  other!.canSeeTarget = () => false;
  advance(manager, .1);
  manager.applyDamageToEnemy(ally!.id, 100);
  const response = advance(manager, 1/30);
  const dodge = response.enemies.find(e => e.id === witness!.id)!;
  assert.equal(dodge.debugReason, "break from casualty");
  assert.ok(dodge.movePoint && Math.abs(dodge.movePoint.x - dodge.position.x) > 1);
  assert.notEqual(response.enemies.find(e => e.id === other!.id)!.debugReason, dodge.debugReason);
  assert.equal(response.lastSeenPlayer, null);
  assert.equal(response.lastHeardPlayer, null);
  const held = advance(manager, .3).enemies.find(e => e.id === witness!.id)!;
  assert.deepEqual(held.movePoint, dodge.movePoint);
  assert.ok(Math.abs(held.position.x - dodge.position.x) < .05);
  const moving = advance(manager, .3).enemies.find(e => e.id === witness!.id)!;
  assert.ok(Math.abs(moving.position.x - held.position.x) > .15);
  assert.notEqual(advance(manager, 1.2).enemies.find(e => e.id === witness!.id)!.debugReason, dodge.debugReason);
});

test("the last survivor abandons the squad route on the next tick and follows local clues", () => {
  const manager = wave();
  const [last, partner, ...others] = manager["controllers"];
  for (const other of others) manager.applyDamageToEnemy(other.id, 100);
  advance(manager, .2);
  const old = manager["squadTaskByEnemyId"].get(last!.id);
  assert.ok(old);
  manager["nextPlanAtSByEnemyId"].set(last!.id, 1);
  partner!.reset(28, 7, 1);
  manager.applyDamageToEnemy(partner!.id, 100);
  const p = last!.getPosition();
  manager.reportPlayerGunshot({ ...p, z: p.z - 5 });
  const state = advance(manager, 1/30);
  assert.equal(state.aliveCount, 1);
  assert.equal(state.squadTasks.length, 0);
  assert.equal(state.lastHeardPlayer?.source, "gunshot");
  assert.equal(state.enemies[0]!.focusPoint?.z, state.lastHeardPlayer?.z);
  assert.ok(!state.enemies[0]!.directSight);
});

test("a fresh clue behind the last raider cuts out a needless round trip on the same street", () => {
  const manager = wave();
  const [last, ...others] = manager["controllers"];
  for (const other of others) manager.applyDamageToEnemy(other.id, 100);
  const graph = manager["tacticalGraph"]!;
  const origin = graph.nodeById.get("zone:FOUNTAIN_COURT")!;
  const goal = graph.nodeById.get("zone:COVERED_SOUK")!;
  last!.reset(origin.x, origin.z, 1);
  const tick = () => manager.update(1/30, start, 0, world);
  manager.reportPlayerGunshot(goal);
  for (let i = 0; i < 21; i++) tick();
  const approaching = last!.getPosition().x;
  assert.ok(approaching > origin.x + 1 && approaching < goal.x - 2);
  manager.reportPlayerGunshot(origin);
  for (let i = 0; i < 6; i++) tick();
  assert.deepEqual(last!.getDebugSnapshot().movePoint, { x: origin.x, z: origin.z });
  // Let acceleration brake the outward stride before it reverses.
  for (let i = 0; i < 18; i++) tick();
  assert.ok(last!.getPosition().x < approaching, "turn before the far waypoint");
});

function assault(side: "A" | "B" = "A") {
  const manager = new EnemyManager(new Scene(), DESKTOP_AGENT_GAMEPLAY_TUNING);
  const player = { ...start, z: side === "A" ? 7 : 85 };
  manager.setTacticalContext(map, anchors);
  manager.spawn(world, { mode: "initial", playerPos: player, playerSpawnId: side });
  return { manager, player };
}

const spice = { x: 27, y: 0, z: 23 };

test("continuous Agent retries keep one visual pool, reset gameplay and release the pool on exit", () => {
  const scene = new Scene();
  const manager = new EnemyManager(scene, DESKTOP_AGENT_GAMEPLAY_TUNING);
  const spawn = () => {
    manager.setAgentSeed(738);
    manager.resetForRun(scene);
    manager.setTacticalContext(map, anchors);
    manager.spawn(world, { mode: "initial", playerPos: spice });
  };
  spawn();
  const pool = [...manager["visuals"]];
  const first = manager.getDebugSnapshot().enemies.map(bot => bot.position);
  assert.equal(pool.length, 10);
  const children = scene.children.length;
  for (let i = 0; i < 32; i++) {
    const previous = [...manager["controllers"]];
    manager.eliminateAllForDebug();
    spawn();
    assert.equal(scene.children.length, children);
    assert.equal(manager["visuals"].length, pool.length);
    assert(pool.every((v, j) => manager["visuals"][j] === v && v.getHitFlashAmount() === 0));
    assert(previous.every((controller, j) => controller !== manager["controllers"][j]));
    const next = manager.getDebugSnapshot();
    assert.equal(next.aliveCount, 10);
    assert.deepEqual(next.enemies.map(bot => bot.position), first);
  }
  manager.dispose(scene);
  assert.equal(manager["visuals"].length, 0);
  assert.equal(scene.children.length, 0);
});

function ranked(seed = 1, hunt: string | null = null) {
  const manager = new EnemyManager(new Scene(), DESKTOP_AGENT_GAMEPLAY_TUNING, true);
  manager.setTacticalContext(map, anchors);
  manager.setAgentSeed(seed);
  manager.setHuntZone(hunt);
  manager.spawn(world, { mode: "initial", playerPos: spice });
  return manager;
}

test("Spice Street starts with concealed Raiders, then gives the player a shot before return fire", () => {
  const scratch = createLineOfSightScratch();
  const exposed = (point: typeof spice) => hasLineOfSight(spice, PLAYER_EYE_HEIGHT_M, point, 1.45, world, [], scratch);
  for (const seed of [1, 17, 738, 65535]) {
    const manager = ranked(seed);
    const opening = manager.getDebugSnapshot();
    assert.equal(opening.lastSpawn?.playerZoneId, "SPICE_STREET");
    assert.equal(opening.aliveCount, 10);
    for (const bot of opening.enemies) {
      assert.ok(bot.spawnValidation?.valid);
      assert.ok(!exposed(bot.position));
      assert.ok(Math.hypot(bot.position.x - spice.x, bot.position.z - spice.z) >= 18);
    }
    const front = advance(manager, 1.2, spice);
    assert.ok(front.enemies.some(({ position: pos }) => pos.z - spice.z > Math.abs(pos.x - spice.x) && exposed(pos)));
    assert.ok(manager["controllers"].every(bot => bot.getMag() === DESKTOP_AGENT_GAMEPLAY_TUNING.enemy.combat.magazineCapacity));
  }
});

test("late-lane maneuvers, landings and shots match headless replay on the installed Bazaar floor", () => {
  const simulated = ranked(33);
  const rendered = new EnemyManager(new Scene(), DESKTOP_AGENT_GAMEPLAY_TUNING);
  rendered.setTacticalContext(map, anchors);
  rendered.setAgentSeed(33);
  rendered.spawn(world, { mode: "initial", playerPos: spice });
  for (const manager of [simulated, rendered]) {
    manager["waveElapsedS"] = 90;
    manager["assaultKills"] = 44;
  }
  let crouched = false, jumped = false, landed = false, fired = false;
  const airborne = new Set<string>();
  for (let i = 0; i < 600; i++) {
    simulated.update(1/60, spice, 100, world);
    rendered.update(1/60, spice, 100, world);
    for (const [slot, bot] of simulated["controllers"].entries()) {
      const live = rendered["controllers"][slot]!;
      assert.deepEqual(bot.getAabb(), live.getAabb());
      assert.equal(bot.isFiring(), live.isFiring());
      assert.equal(bot.getCrouchProgress(), live.getCrouchProgress());
      assert.equal(bot.getJumpProgress(), live.getJumpProgress());
      fired ||= bot.isFiring();
      crouched ||= bot.getCrouchProgress() === 1;
      if (bot.getJumpProgress() > 0) {
        airborne.add(bot.id);
        jumped = true;
      } else if (airborne.delete(bot.id)) {
        const { x, y, z } = bot.getPosition();
        assert.equal(y, world.traversalSurfaces.sample(x, z, y)?.elevationM);
        landed = true;
      }
    }
  }
  assert.ok(crouched && jumped && landed && fired, "crossing a lane cannot starve the squad's attack tokens");
});

test("a concealed reserve pair contests the advertised hunt without learning the player's location", () => {
  const manager = ranked(1, "INDIGO_YARD");
  manager.suppressPlayerIntelForDebug(20_000);
  manager.eliminateAllForDebug();
  const first = advance(manager, 1/30, spice);
  assert.equal(first.enemies.length, 2);
  const posts = new Set<string>();
  for (const enemy of first.enemies) {
    assert.equal(enemy.spawnValidation?.actualZoneId, "INDIGO_YARD");
    assert.ok(enemy.spawnValidation.valid);
    assert.ok(!hasLineOfSight(spice, PLAYER_EYE_HEIGHT_M, enemy.position, 1.55, world, [], createLineOfSightScratch()));
    const order = manager["openingOrders"].get(enemy.id)!;
    assert.equal(order.target.zoneId, "INDIGO_YARD");
    posts.add(order.target.id);
  }
  assert.equal(posts.size, 2);
  advance(manager, .6, spice);
  assert.equal([...manager["openingOrders"].values()].filter(order => order.hunt).length, 2);
  assert.equal(manager.getDebugSnapshot().lastSeenPlayer, null);
  assert.equal(manager.getDebugSnapshot().lastHeardPlayer, null);
  assert.equal(manager["sharedKnowledgeByEnemyId"].size, 0);
  manager.setHuntZone("TEA_TERRACE");
  assert.equal([...manager["openingOrders"].values()].filter(order => order.hunt).length, 0);
  advance(manager, .5, spice);
  const next = [...manager["openingOrders"].values()].filter(order => order.hunt);
  assert.equal(next.length, 2);
  assert.ok(next.every(order => order.target.zoneId === "TEA_TERRACE"));
});

test("a quiet rotation sends idle defenders on foot without requiring a casualty or awarding player intel", () => {
  const manager = ranked(1, "INDIGO_YARD");
  manager.suppressPlayerIntelForDebug(20_000);
  advance(manager, 12, spice);
  const before = manager.getDebugSnapshot().enemies.map(enemy => enemy.position);
  manager.setHuntZone("TEA_TERRACE");
  const orders = [...manager["openingOrders"].values()].filter(order => order.hunt);
  assert.equal(orders.length, 2);
  assert.ok(orders.every(order => order.target.zoneId === "TEA_TERRACE"));
  assert.deepEqual(manager.getDebugSnapshot().enemies.map(enemy => enemy.position), before);
  assert.equal(manager["sharedKnowledgeByEnemyId"].size, 0);
  assert.equal(manager.getDebugSnapshot().lastSeenPlayer, null);
});

test("only delivered reports spanning three reinforcement cycles redirect pairs from a held approach", () => {
  const manager = ranked(1, "INDIGO_YARD");
  manager.update(1 / 60, spice, 100, world);
  function report(time: number, spot = spice) {
    manager["waveElapsedS"] = time;
    manager.reportPlayerGunshot(spot);
    assert.ok(manager["pendingSharedReports"].length);
    const beforeDelivery = manager["heldApproach"];
    manager["waveElapsedS"] = time + 1.5;
    manager["flushSharedReports"]();
    return beforeDelivery;
  }
  for (const time of [1, 6, 11, 14]) {
    report(time);
    assert.equal(manager["heldApproach"], false);
  }
  assert.equal(report(16), false);
  assert.equal(manager["heldApproach"], true);
  const post = manager["reportedPosition"]!;
  assert.equal(post.precise, false);
  // Older duplicate radio copies cannot erase a confirmed position.
  manager["noteReportedPosition"]({ ...post, timeS: 15, x: post.x + 12 });
  assert.equal(manager["heldApproach"], true);
  manager["nextHuntPairS"] = manager["waveElapsedS"] + 4;
  manager.eliminateAllForDebug();
  const first = advance(manager, 1 / 30, spice);
  assert.equal(first.enemies.length, 2);
  for (const bot of first.enemies) assert.equal(manager["openingOrders"].get(bot.id)?.target.zoneId, "INDIGO_YARD");
  manager["waveElapsedS"] = 25;
  assert.equal(manager["heldApproach"], false);
  manager.resetKnowledgeForDebug();
  assert.equal(manager["reportedPosition"], null);
});

test("moving between radio reports or going quiet breaks the held-position history", () => {
  const manager = ranked(1, "SPICE_STREET");
  const clue = manager["createContactEstimate"](spice, "radio", 5, .6, "scout", false, true);
  for (const t of [0, 5, 10, 15, 20]) manager["noteReportedPosition"]({ ...clue, timeS: t });
  manager["waveElapsedS"] = 20;
  assert.equal(manager["heldApproach"], false, "the advertised hunt remains contested");
  manager.setHuntZone("CARAVAN_COURT");
  assert.equal(manager["heldApproach"], true);
  manager["waveElapsedS"] = 21;
  manager["noteReportedPosition"]({ ...clue, timeS: 21, x: clue.x + 7 });
  assert.equal(manager["heldApproach"], false);
  manager["waveElapsedS"] = 41;
  manager["noteReportedPosition"]({ ...clue, timeS: 41, x: clue.x + 7 });
  assert.equal(manager["heldApproach"], false);
  manager.suppressPlayerIntelForDebug(20_000);
  manager.reportPlayerGunshot(spice);
  assert.equal(manager["reportedPosition"], null);
});

test("an uninterrupted call still sends the next pair to its reported room during a hunt", () => {
  const manager = ranked(1, "LOOM_HALL");
  for (let frame = 0; frame < 180; frame++) manager.update(1/60, spice, 100, world);
  const slots = manager["controllers"].slice(-2);
  for (const bot of slots) manager.applyDamageToEnemy(bot.id, 999);
  manager.update(1/60, spice, 100, world);
  assert.equal(manager["assaultCall"]?.zoneId, "SPICE_STREET");
  for (let frame = 0; frame < 80; frame++) manager.update(1/60, spice, 100, world);
  manager.setHuntZone("INDIGO_YARD");
  for (const bot of slots) {
    assert.equal(manager["openingOrders"].get(bot.id)?.target.zoneId, "SPICE_STREET");
  }
});

test("ranked pressure escalates on sprint and overtime boundaries and resets for each new life", () => {
  const manager = ranked(738);
  manager["assaultKills"] = 44;
  function pressure(m: EnemyManager, at: number) {
    m["waveElapsedS"] = at;
    m["nextPlanAtSByEnemyId"].clear();
    m.update(1/60, spice, 100, world);
    const { tierProfile } = m["lastDirectiveByEnemyId"].get(m["controllers"][0]!.id)!;
    return { ...tierProfile, delay: m["framePressureProfile"]!.radioDelayScale };
  }
  const original = pressure(manager, 59 + 59 / 60);
  let prior = original;
  for (const at of [60, 90, SPRINT_SECONDS, SPRINT_SECONDS + OVERTIME_SECONDS, SPRINT_SECONDS + 2 * OVERTIME_SECONDS]) {
    const current = pressure(manager, at);
    assert.equal(current.tier, 5);
    assert.equal(current.visionRangeM, original.visionRangeM);
    assert.ok(current.reactionTimeS < prior.reactionTimeS && current.delay < prior.delay);
    assert.ok(current.maxTurnDegPerS > prior.maxTurnDegPerS && current.spreadDeg < prior.spreadDeg);
    prior = current;
  }
  manager.spawn(world, { mode: "initial", playerPos: spice });
  assert.equal(manager["pressureStep"], 0);
  const practice = assault().manager;
  assert.deepEqual(pressure(practice, SPRINT_SECONDS), original);
});

test("a rotating guard cannot occupy the ranked squad's only pending attack token", () => {
  const manager = ranked();
  manager.update(1/60, spice, 100, world);
  const [a, b] = manager["controllers"];
  const directive = manager["lastDirectiveByEnemyId"].get(a!.id)!;
  const intent = { ...directive, allowFire: true, tacticalAllowFire: true, hasDirectSight: true };
  const waiting = { controller: a!, directive: { ...intent, state: "ROTATE" as const } };
  const ready = { controller: b!, directive: { ...intent, state: "PRESSURE" as const } };
  manager["coordinateAttackTokens"]([waiting, ready], 5);
  assert.equal(waiting.directive.allowFire, false);
  assert.equal(ready.directive.allowFire, true);
});

test("two late flanks need repeated reports of the same room and take separate entrances", () => {
  const run = (repeat: boolean) => {
    const manager = ranked(33);
    manager["assaultKills"] = 44;
    manager["waveElapsedS"] = 91;
    for (const bot of manager["controllers"]) bot.canSeeTarget = () => false;
    let firstPinch = Infinity;
    for (let frame = 0; frame < 240; frame++) {
      if (frame === 0 || (repeat && frame % 15 === 0)) manager.reportPlayerGunshot(spice);
      manager.update(1/30, spice, 100, world);
      const doors = [...manager["squadTaskByEnemyId"].values()]
        .filter(t => t.zoneId === "SPICE_STREET" && t.entryId).map(t => t.entryId);
      assert.ok(doors.length <= 2);
      assert.equal(doors.length, new Set(doors).size);
      if (doors.length === 2) firstPinch = Math.min(firstPinch, frame / 30);
      assert.ok(manager["controllers"].every(bot => !bot.isFiring()));
    }
    return firstPinch;
  };
  assert.equal(run(false), Infinity);
  const delay = run(true);
  assert.ok(delay >= 2 && delay < 8);
});

test("assault stages hidden attackers at both starts, engages immediately and escalates by elapsed time", () => {
  for (const side of ["A", "B"] as const) {
    const { manager, player } = assault(side);
    assert.deepEqual(manager.getAssaultStatus(), { stage: 1, alive: 10, callRemainingS: 0 });
    const exposed = new Set<string>();
    const canShoot = (p: typeof start) => hasLineOfSight(player, PLAYER_EYE_HEIGHT_M, p, 1.45, world, [], createLineOfSightScratch());
    for (const bot of manager.getDebugSnapshot().enemies) {
      assert.ok(bot.spawnValidation?.valid);
      assert.ok(!canShoot(bot.position));
      assert.ok(Math.hypot(bot.position.x - player.x, bot.position.z - player.z) >= 18);
    }
    for (let i = 1; i <= 60; i++) {
      const snap = advance(manager, .1, player);
      if (i === 1) assert.equal(snap.enemies.filter(e => e.debugReason === "opening patrol").length, 6);
      for (const enemy of snap.enemies) if (canShoot(enemy.position)) exposed.add(enemy.id);
      if (i === 25) assert.ok(exposed.size >= 1, side);
    }
    assert.ok(exposed.size >= 4, side);
    assert.equal(manager["closingWave"], false);
    advance(manager, 24.1, player);
    assert.equal(manager.getAssaultStatus().stage, 2);
    assert.equal(manager.getDebugSnapshot().tier, 2);
    assert.equal(manager.getWaveCountdownS(), null);
  }
});

test("an Assault squad down to three with recent gunfire never enters the human wave search", () => {
  const { manager, player } = assault();
  advance(manager, 3.4);
  for (const bot of manager["controllers"].slice(3)) bot.applyDamage(100);
  manager.reportPlayerGunshot(player);
  advance(manager, 1/30);
  assert.equal(manager["closingWave"], false);
  assert.ok([...manager["directiveMemoryByEnemyId"].values()].every(plan => !plan.finishSearch));
});

test("a surviving witness coordinates a concealed pair via distinct entrances to the reported room", () => {
  const { manager } = assault();
  const events: string[] = [];
  manager.setAssaultCallCallback(e => events.push(e));
  advance(manager, 3.4);
  const slots = manager["controllers"].slice(-2);
  for (const bot of slots) {
    manager["publicTargetIds"].set(bot, "old-id");
    manager.applyDamageToEnemy(bot.id, 999);
  }
  advance(manager, 1/30);
  const call = manager["assaultCall"];
  assert.ok(call);
  assert.ok(call.caller.hasDirectSight());
  assert.equal(call.zoneId, "SPAWN_A_COURTYARD");
  assert.deepEqual(manager.getAssaultStatus(), { stage: 1, alive: 8, callRemainingS: 1.25 });
  const ammo = call.caller.getMag();
  const otherRoom = { x: 28, y: 0, z: 40 };
  advance(manager, 1.2, otherRoom);
  assert.deepEqual(events, ["started"]);
  assert.equal(call.caller.getMag(), ammo);
  advance(manager, 2/30, otherRoom);
  assert.deepEqual(events, ["started", "completed"]);
  assert.equal(manager.getRemainingCount(), 10);
  const targets = slots.map(c => manager["openingOrders"].get(c.id)!.target);
  assert.notEqual(targets[0]!.id, targets[1]!.id);
  for (const [index, bot] of slots.entries()) {
    assert.equal(targets[index]!.zoneId, "SPAWN_A_COURTYARD");
    assert.equal(manager["publicTargetIds"].has(bot), false);
    assert.equal(manager["localKnowledgeByEnemyId"].has(bot.id), false);
    assert.equal(bot.isFiring(), false);
    const pos = bot.getPosition();
    assert.ok(Math.hypot(pos.x - otherRoom.x, pos.z - otherRoom.z) >= 18);
    assert.equal(hasLineOfSight(otherRoom, PLAYER_EYE_HEIGHT_M, pos, 1.6, world, [], createLineOfSightScratch()), false);
  }
});

test("interrupting a transmission preserves arrivals, loses the coordinated order and resets on retry", () => {
  const { manager } = assault();
  const events: string[] = [];
  manager.setAssaultCallCallback(e => events.push(e));
  advance(manager, 3.4);
  const slots = manager["controllers"].slice(-2);
  for (const bot of slots) manager.applyDamageToEnemy(bot.id, 999);
  advance(manager, .3);
  const call = manager["assaultCall"];
  assert.ok(call);
  manager.applyDamageToEnemy(call.caller.id, 999);
  advance(manager, 1.4);
  assert.deepEqual(events, ["started", "interrupted"]);
  assert.equal(manager.getAssaultStatus().callRemainingS, 0);
  assert.equal(manager.getRemainingCount(), 9);
  for (const bot of slots) assert.equal(manager["openingOrders"].has(bot.id), false);
  manager.spawn(world, { mode: "initial", playerPos: start, playerSpawnId: "A" });
  assert.deepEqual(manager.getAssaultStatus(), { stage: 1, alive: 10, callRemainingS: 0 });
  assert.equal(manager["assaultKills"], 0);
  assert.equal(manager["assaultArrivals"], 0);
  assert.equal(manager["reserveIndexByEnemyId"].size, 0);
});

test("assault waves never freeze, even after squad wipes, and kill milestones escalate ahead of the clock", () => {
  const { manager } = assault();
  const callbacks: number[] = [];
  const calls: string[] = [];
  manager.setKillCallback((_n, _h, _p, i) => callbacks.push(i));
  manager.setAssaultCallCallback(event => calls.push(event));
  manager.suppressPlayerIntelForDebug(120_000);
  manager.setNewWaveCallback(() => assert.fail("No intermission during assault"));
  const pool = [...manager["visuals"]];
  for (let cycle = 1; cycle <= 13; cycle++) {
    assert.equal(manager.eliminateAllForDebug(), 10);
    assert.equal(manager.allDead(), false);
    assert.equal(manager.updateWaveTransition(3), false);
    const snap = advance(manager, 1/30);
    assert.equal(snap.aliveCount, 2);
    assert.equal(snap.remainingCount, 2);
    assert.equal(manager.getWaveCountdownS(), null);
    const after = advance(manager, 2.4);
    assert.equal(after.aliveCount, 10);
    assert.equal(new Set(after.enemies.map(b => b.name)).size, 10);
    assert.equal(after.tier, [0, 2, 3, 3, 4][cycle] ?? 5);
    assert.equal(manager["assaultArrivals"], cycle * 10);
    assert.deepEqual(calls, []);
    assert.ok(pool.every((visual, i) => manager["visuals"][i] === visual));
  }
  assert.deepEqual(callbacks.sort((a, b) => a - b), Array.from({ length: 130 }, (_, i) => i));
});

test("a rush of casualties keeps reinforcements moving between radio calls", () => {
  const { manager } = assault();
  const events: string[] = [];
  manager.setAssaultCallCallback(event => events.push(event));
  advance(manager, 3.4);
  for (const bot of manager["controllers"].slice(-2)) manager.applyDamageToEnemy(bot.id, 999);
  advance(manager, 1 / 30);
  const caller = manager["assaultCall"]!.caller;
  const other = manager["controllers"].find(bot => !bot.isDead() && bot !== caller)!;
  manager.applyDamageToEnemy(caller.id, 999);
  manager.applyDamageToEnemy(other.id, 999);
  advance(manager, 2);
  assert.deepEqual(events, ["started", "interrupted"]);
  assert.equal(manager.getRemainingCount(), 10);
  assert.equal(manager["assaultArrivals"], 4);
});
