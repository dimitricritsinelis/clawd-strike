import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PerspectiveCamera, Scene } from "three";
import { createLineOfSightScratch, hasLineOfSight } from "./enemyLineOfSight";
import { parseAnchorsSpec, parseBlockoutSpec } from "../map/spec/parseMapSpec";
import { WorldColliders, type WorldColliderKind } from "../sim/collision/WorldColliders";
import { EnemyManager } from "./EnemyManager";
import { setEnemyVisualModelStreamingEnabled } from "./EnemyVisual";
import { findTacticalPath, type TacticalGraph } from "./TacticalGraph";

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
