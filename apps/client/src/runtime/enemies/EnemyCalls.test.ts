import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PerspectiveCamera, Scene } from "three";
import type { EnemyAk47ShotOptions } from "../audio/WeaponAudio";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { parseBlockoutSpec } from "../map/spec/parseMapSpec";
import { EnemyCalls, type EnemyCallKind } from "./EnemyCalls";
import { squadTake, type SquadCue } from "../audio/squadTakes";
import type { SquadId } from "../combat/CombatKit";
import { EnemyController } from "./EnemyController";
import { EnemyManager } from "./EnemyManager";

const idle = { sight: false, reloading: false, firing: false, hit: false, movement: null };

test("calls follow changes in sight, engagements and movement, not every plan or shot", () => {
  const calls = new EnemyCalls();
  const sight = { ...idle, sight: true };
  const shot = { ...sight, firing: true };
  assert.equal(calls.observe("a", 0, sight), "contact");
  assert.equal(calls.observe("a", .1, sight), null);
  assert.equal(calls.observe("a", .4, shot), "fire");
  assert.equal(calls.observe("a", .55, shot), null);
  assert.equal(calls.observe("a", .6, idle), null);
  assert.equal(calls.observe("a", .7, sight), null, "brief occlusion");
  assert.equal(calls.observe("a", 1.4, idle), "lost");
  assert.equal(calls.observe("a", 1.7, idle), null);
  assert.equal(calls.observe("a", 2, sight), "contact");
  assert.equal(calls.observe("a", 3, shot), "fire");
  assert.equal(calls.observe("a", 3.1, { ...sight, hit: true }), "pressure");
  for (const movement of ["flank", "push", "search"] as const) {
    assert.equal(calls.observe("b", 4, { ...idle, movement }), movement);
    assert.equal(calls.observe("b", 4, { ...idle, movement }), null);
  }
});

test("only the best current call plays, with separate squad and speaker cooldowns", () => {
  const calls = new EnemyCalls();
  calls.consider("search", { sourceId: "a", distanceM: 2 });
  calls.consider("contact", { sourceId: "b", distanceM: 4, occluded: true });
  calls.consider("contact", { sourceId: "c", distanceM: 8 });
  calls.consider("contact", { sourceId: "d", distanceM: 10 });
  assert.equal(calls.take(1)?.options.sourceId, "c");
  assert.equal(calls.canSpeak("fire", "a", 3.9, 1), false);
  assert.equal(calls.canSpeak("fire", "a", 4, 1), true);
  assert.equal(calls.canSpeak("contact", "a", 4, 1), false, "avoid an echo from the next spotter");
  assert.equal(calls.canSpeak("fire", "c", 10.9, 1), false);
  assert.equal(calls.canSpeak("contact", "c", 11, 1), true);
  assert.equal(calls.canSpeak("fire", "c", 11, 25), false);
  assert.equal(calls.take(11), null, "discard unselected events");
  calls.consider("flank", { sourceId: "e", distanceM: 16, occluded: true });
  assert.equal(calls.take(12), null);
});

const world = new WorldColliders([
  { id: "floor", kind: "floor_slab", min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 } },
  { id: "wall", kind: "wall", min: { x: 3, y: 0, z: -8 }, max: { x: 3.5, y: 3, z: 8 } },
], { x: -20, y: -20, w: 40, h: 40 });

function setup(...controllers: EnemyController[]) {
  const manager = new EnemyManager(new Scene());
  const events: { kind: EnemyCallKind | "metal" | "step" | "shot"; options: EnemyAk47ShotOptions }[] = [];
  const visuals = controllers.map(() => ({
    update() {}, updateFx() {}, consumeFootstep: () => true, triggerShotFx() {},
    startDeathFade() {}, updateDeathFade() {},
  }));
  Object.assign(manager, {
    controllers, visuals, audioListener: new PerspectiveCamera(),
    weaponAudio: {
      isMuted: () => false,
      playEnemyFootstep: (_d: number, options: EnemyAk47ShotOptions) => events.push({ kind: "step", options }),
      playEnemyReload: (options: EnemyAk47ShotOptions) => events.push({ kind: "metal", options }),
      playAk47ShotQuiet: (options: EnemyAk47ShotOptions) => events.push({ kind: "shot", options }),
      playEnemyCall: (kind: EnemyCallKind, options: EnemyAk47ShotOptions) => events.push({ kind, options }),
    },
  });
  return { manager, events };
}

test("a nearby reload starts once and shares the footstep's occlusion and pan", () => {
  const bot = new EnemyController("a", "a", 7, 0, 1);
  Object.assign(bot, { mag: 1 });
  const { manager, events } = setup(bot);
  for (let i = 0; i < 10; i++) manager.update(1 / 60, { x: 0, y: 0, z: 0 }, 100, world);
  assert.ok(bot.isReloading());
  assert.deepEqual(events.map(e => e.kind), ["step", "metal", "reload", "step"]);
  for (const { options } of events) {
    assert.equal(options.sourceId, "a");
    assert.equal(options.occluded, true);
    assert.ok(options.pan! > .95);
  }
});

test("only a living witness with clear sight reports a fallen ally", () => {
  for (const x of [6, 2]) {
    const bot = new EnemyController("a", "a", 6, 0, 1);
    const fallen = new EnemyController("b", "b", x, -4, 2);
    fallen.applyDamage(1000);
    const { manager, events } = setup(bot, fallen);
    manager.update(1 / 60, { x: 0, y: 0, z: 0 }, 100, world);
    assert.deepEqual(events.filter(e => e.kind === "down").map(e => e.options.sourceId), x === 6 ? ["a"] : []);
  }
});

test("hearing contact and gunfire does not change movement, ammo, or shot outcomes", () => {
  const run = (muted: boolean) => {
    const bot = new EnemyController("a", "a", -1, 5, 1);
    const { manager, events } = setup(bot);
    if (muted) Object.assign(manager, { weaponAudio: null });
    let damage = 0;
    for (let i = 0; i < 150; i++) {
      manager.update(1 / 60, { x: 0, y: 0, z: 0 }, 100, world);
      damage += manager.getPlayerHealthDelta();
    }
    return { events, end: { damage, snapshot: manager.getDebugSnapshot() } };
  };
  const live = run(false);
  assert.deepEqual(live.end, run(true).end);
  assert.equal(live.events.filter(e => e.kind === "contact").length, 1);
  const shot = live.events.find(e => e.kind === "shot")?.options;
  assert.ok(shot && !shot.occluded && shot.behind! > .9 && shot.pan! < 0);
});

function exchange(kind: EnemyCallKind, first = "enemy_wolf", mag = 3, atFountain = false, squad: SquadId = "raiders", gap = 2) {
  const calls = new EnemyCalls();
  const actors = [first, first === "enemy_wolf" ? "enemy_ghost" : "enemy_wolf"].map((id, i) => ({
    id, isDead: (): boolean => false, getMag: () => mag, isReloading: (): boolean => false,
    getPosition: () => ({ x: i * gap, y: 0, z: 4 }), getYaw: () => 0, hasDirectSight: () => kind === "contact" || (i === 1 && (kind === "lost" || kind === "down")),
  }));
  const events: { cue: SquadCue; duration: number; sourceId: string; pan: number }[] = [];
  const audio = {
    playEnemyCall(cue: SquadCue, options: EnemyAk47ShotOptions) {
      const take = squadTake(cue, options.sourceId, undefined, squad)!;
      events.push({ cue, duration: take.duration, sourceId: options.sourceId, pan: options.pan ?? 0 });
      return take;
    },
  };
  const player = { id: "player", team: "player" as const, health: 100, position: { x: 0, y: 0, z: 0 }, aimHeightM: 1.5 };
  const map = atFountain ? parseBlockoutSpec(JSON.parse(readFileSync(
    new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8",
  ))) : null;
  if (map) player.position = { x: 26.5, y: 0, z: 42 };
  const dispatch = (t: number, occluded = false) => calls.dispatch(t, audio, actors, player, false, map,
    source => ({ sourceId: source.id, pan: t > 0 ? .9 : .3, distanceM: 4, occluded }));
  calls.consider(kind, { sourceId: first, distanceM: 5 });
  dispatch(0);
  return { calls, actors, events, player, dispatch, after: events[0]!.duration + .06 };
}

test("squadmates watching the same lane skip the generic confirmation", () => {
  const group = exchange("contact", "enemy_wolf", 3, false, "raiders", 1);
  group.dispatch(group.after);
  assert.deepEqual(group.events.map(e => e.cue), ["contact"]);
  assert.ok(group.calls.canSpeak("reload", "enemy_ghost", 3, 4), "the silent partner is still available");
});

test("a distant answer takes a beat longer and a repeated reload stands alone", () => {
  const group = exchange("reload", "enemy_wolf", 3, false, "raiders", 8);
  group.dispatch(group.after);
  assert.equal(group.events.length, 1);
  group.dispatch(group.after + .12);
  assert.equal(group.events[1]?.cue, "covering");
  group.calls.consider("reload", { sourceId: "enemy_wolf", distanceM: 5 });
  group.dispatch(15);
  group.dispatch(15 + group.after + .12);
  assert.deepEqual(group.events.map(e => e.cue), ["reload", "covering", "reload"]);
});

test("a quiet check-in requires a close pair who are still searching", () => {
  const distant = exchange("search", "enemy_wolf", 3, false, "raiders", 6);
  assert.equal(distant.events[0]?.cue, "search");
  const group = exchange("search");
  group.actors[1]!.hasDirectSight = () => true;
  group.dispatch(group.after);
  assert.deepEqual(group.events.map(e => e.cue), ["stillWithMe"]);
});

test("a landmark reply reflects the other speaker's sight when the line lands", () => {
  for (const sees of [false, true]) {
    const { actors, dispatch, after, events } = exchange("contact", "enemy_wolf", 3, true);
    actors[1]!.hasDirectSight = () => sees;
    dispatch(after);
    assert.deepEqual(events.map(e => e.cue), ["fountain", sees ? "eyesOn" : "whichSide"]);
  }
});

test("another speaker waits for the entire empty reload exchange across all voice banks", () => {
  for (const squad of ["raiders", "british", "brazilian"] as const) {
    const { calls, dispatch, events, after } = exchange("reload", "enemy_ghost", 0, false, squad);
    dispatch(after);
    assert.deepEqual(events.map(e => e.cue), ["dry", "covering"]);
    const freeAt = Math.max(3, after + events[1]!.duration);
    assert.equal(calls.canSpeak("fire", "third", freeAt - .01, 5), false);
    assert.equal(calls.canSpeak("fire", "third", freeAt, 5), true);
  }
});

test("paired calls wait for the full take and use the other raider's live position and cooldown", () => {
  for (const [kind, opener, reply] of [
    ["search", "stillWithMe", "always"], ["flank", "takeLeft", "rightMine"], ["push", "sayWhen", "now"],
    ["contact", "contact", "eyesOn"], ["pressure", "pressure", "getDown"], ["reload", "reload", "covering"],
  ] as const) {
    const { events, dispatch, calls, after } = exchange(kind);
    dispatch(after - .1);
    assert.equal(events.length, 1);
    dispatch(after);
    dispatch(after + .1);
    assert.deepEqual(events.map(e => e.cue), [opener, reply]);
    assert.equal(events[1]!.pan, .9);
    assert.notEqual(events[0]!.sourceId, events[1]!.sourceId);
    assert.equal(calls.canSpeak("fire", events[1]!.sourceId, after + 9, 3), false);
  }
  assert.equal(exchange("reload", "enemy_ghost", 0).events[0]!.cue, "dry");
  assert.equal(exchange("reload", "enemy_ghost", 2).events[0]!.cue, "reload");
});

test("a dead, separated, obstructed or distracted speaker cannot deliver a stale reply", () => {
  for (const cause of ["death", "separation", "wall", "player", "sight", "reload", "expired"]) {
    const { events, dispatch, actors, player, after } = exchange("contact");
    const other = actors[1]!;
    if (cause === "death") actors[0]!.isDead = () => true;
    if (cause === "separation") other.getPosition = () => ({ x: 18, y: 0, z: 0 });
    if (cause === "player") player.health = 0;
    if (cause === "sight") other.hasDirectSight = () => false;
    if (cause === "reload") other.isReloading = () => true;
    dispatch(after + (cause === "expired" ? 1 : 0), cause === "wall");
    dispatch(after + 1.2);
    assert.equal(events.length, 1, cause);
  }
});

test("a spotter answers a lost sighting or fallen teammate only while the player remains visible", () => {
  for (const [kind, reply] of [["lost", "eyesOn"], ["down", "fire"]] as const) {
    const live = exchange(kind);
    live.dispatch(live.after);
    assert.deepEqual(live.events.map(e => e.cue), [kind, reply]);
    const blocked = exchange(kind);
    blocked.actors[1]!.hasDirectSight = () => false;
    blocked.dispatch(blocked.after);
    assert.deepEqual(blocked.events.map(e => e.cue), [kind]);
  }
  const hit = exchange("pressure", "enemy_ghost");
  hit.dispatch(hit.after);
  assert.deepEqual(hit.events.map(e => e.cue), ["pressure", "covering"]);
});

test("real shots can pass either ear but a damaging shot never adds a flyby", () => {
  const sides = new Set<number>();
  let hits = 0;
  for (const seed of [3, 6, 9, 12]) {
    const bot = new EnemyController("a", "a", -1, 14, seed);
    const { manager, events } = setup(bot);
    for (let i = 0; i < 420; i++) {
      events.length = 0;
      manager.update(1 / 60, { x: 0, y: 0, z: 0 }, 100, world);
      const pass = events.find(e => e.kind === "shot")?.options.pass;
      if (manager.getPlayerHealthDelta() > 0) {
        hits++;
        assert.equal(pass, undefined);
      }
      if (pass) sides.add(Math.sign(pass.pan));
    }
  }
  assert.ok(hits > 0);
  assert.deepEqual([...sides].sort(), [-1, 1]);
});
