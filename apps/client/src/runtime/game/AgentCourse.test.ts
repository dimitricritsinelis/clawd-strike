import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AGENT_HZ, AGENT_TICKS, MAX_ACTIONS, OVERTIME_SECONDS, OVERTIME_TARGET, SPRINT_SECONDS, overtimeGoal } from "../../../../shared/agentRanked";
import { SHARED_CHAMPION_WAVE_ENEMY_COUNT } from "../../../../shared/highScore";
import { BuffManager } from "../buffs/BuffManager";
import { parseAnchorsSpec, parseBlockoutSpec } from "../map/spec/parseMapSpec";
import type { RuntimeColliderAabb } from "../sim/collision/WorldColliders";
import { getGameplayTuning } from "../tuning/gameplayTuning";
import { AgentCourse, spiceStreetStart } from "./AgentCourse";
import { Game } from "./Game";
import { LocalRunStats } from "./LocalRunStats";
import { advanceCourse, killRecovery } from "./agentCombat";
import { packControl, unpackControl } from "../../../../shared/agentRanked";
import { normalizeAgentAction } from "../input/AgentAction";

const source = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
const map = parseBlockoutSpec(source);
const colliders: RuntimeColliderAabb[] = JSON.parse(readFileSync(new URL("../../../../../server/agent/colliders.json", import.meta.url), "utf8"));
const start = spiceStreetStart(map);
const tuning = getGameplayTuning("desktop-agent");
const hz = AGENT_HZ * AGENT_TICKS;
const round = OVERTIME_SECONDS * hz;

function spawn(mode: "human" | "agent", seed?: number) {
  const game = new Game({
    simulationOnly: true, controlMode: mode, mapId: map.mapId, seedOverride: null,
    gameplayTuning: mode === "agent" ? tuning : getGameplayTuning("desktop-human"),
    createEnvironmentMap: () => null,
  });
  if (seed !== undefined) game.setAgentSeed(seed);
  game.installColliders(map, parseAnchorsSpec(source), colliders);
  game.spawnEnemies();
  return game;
}

function advance(course: AgentCourse, run: LocalRunStats, ticks: number) {
  for (let i = 0; i < ticks; i++) course.advance(start, run, false);
}

function kill(run: LocalRunStats, count: number, headshot = false) {
  for (let i = 0; i < count; i++) run.recordKill(headshot);
}

test("v5 adds a flat precision premium only to managed Agent play", () => {
  const managed = new LocalRunStats(tuning.identity);
  const manual = new LocalRunStats(tuning.identity);
  const human = new LocalRunStats(getGameplayTuning("desktop-human").identity);
  for (const run of [managed, manual, human]) kill(run, 10);
  managed.recordKill(true, true);
  manual.recordKill(true);
  human.recordKill(true);
  assert.equal(managed.score, 50 + 7 + 5);
  assert.equal(managed.wave.score, managed.score);
  assert.equal(manual.score, 64);
  assert.equal(human.score, 64);
  assert.equal(managed.headshots, 1);
});

test("Pursuit is a replayed choice and a single extra kill from a new area can earn the bonus", () => {
  assert.equal(normalizeAgentAction({ pursuit: 1 })?.pursuit, undefined);
  assert.deepEqual(packControl({ pursuit: true, fire: true, jump: true }), [0, 0, 0, 0, 25]);
  const game = spawn("agent", 2);
  const c = game.course!;
  const stats = new LocalRunStats(tuning.identity);
  const district = c.hunt(start, 0);
  game.applyAgentAction(unpackControl([0, 0, 0, 0, 16]));
  kill(stats, 5);
  assert.equal(c.advance(district, stats, false), true);
  assert.equal(stats.score, 125);
  assert.deepEqual(c.pursuitStatus(district), { state: "active", remainingS: 4, remainingM: 8, leftZone: false });
  game.applyAgentAction({});
  kill(stats, 1);
  c.advance({x: 500, z: 500}, stats, false);
  assert.equal(c.pursuitsWon, 0, "out of bounds");
  kill(stats, 1);
  c.advance({ x: district.x, z: district.z + 8 }, stats, false);
  assert.equal(c.pursuitsWon, 0, "requires leaving the named hunt area");
  advance(c, stats, 4 * hz - 3);
  kill(stats, 2);
  assert.equal(c.advance(start, stats, false), false, "the bonus must not award Bloodlust twice");
  assert.equal(c.pursuitsTried, 1);
  assert.equal(c.pursuitsWon, 1);
  assert.equal(c.pursuitStatus(start).state, "won");
  assert.equal(stats.score, 345);
  kill(stats, 1);
  c.advance(start, stats, false);
  assert.equal(stats.score, 350);
});

test("Pursuit expiry, last-tick fallback and refusing a late choice preserve the bank", () => {
  for (const late of [false, true]) {
    const c = new AgentCourse(map, 2), run = new LocalRunStats(tuning.identity);
    advance(c, run, late ? round - 4 * hz : 0);
    assert.equal(c.pursuitStatus(start).state, late ? "closed" : "open");
    c.choosePursuit(true);
    kill(run, 3);
    c.advance(c.hunt(start, 0), run, false);
    assert.equal(run.score, late ? 215 : 115);
    assert.equal(c.pursuitStatus(start).state, late ? "banked" : "active");
    advance(c, run, 4 * hz);
    if (!late) assert.equal(c.pursuitStatus(start).state, "lost");
    kill(run, 1);
    c.advance(start, run, false);
    assert.equal(c.pursuitsWon, 0);
    assert.equal(run.score, late ? 220 : 120);
  }
  const c = new AgentCourse(map, 2), run = new LocalRunStats(tuning.identity);
  kill(run, 3);
  c.advance(c.hunt(start, 0), run, false);
  c.choosePursuit(true);
  kill(run, 2);
  c.advance(start, run, false);
  assert.equal(c.pursuitsTried, 0);
  assert.equal(run.score, 225);
});

test("only ranked agents spawn in the middle of Spice Street, including a fresh retry", () => {
  assert.deepEqual(start, { x: 27, y: 0, z: 23, zoneId: "SPICE_STREET", yawRad: Math.PI });
  for (const mode of ["human", "agent"] as const) {
    const practice = spawn(mode);
    assert.equal(practice.course, null);
    assert.deepEqual(practice.getPlayerPosition(), { x: 28, y: 0, z: 7 });
  }
  const game = spawn("agent", 2);
  const first = game.course!;
  assert.deepEqual(game.getPlayerPosition(), { x: 27, y: 0, z: 23 });
  assert.deepEqual(game.getYawPitchDeg(), { yaw: 180, pitch: 0 });
  assert.equal(game.getGrounded(), true);
  const run = new LocalRunStats(tuning.identity);
  advance(first, run, round);
  game.applyAgentAction({ moveZ: 1, lookYawDelta: 25 });
  game.update(1 / hz);
  game.restartRun();
  assert.notEqual(game.course, first);
  assert.equal(game.course!.elapsedS, 0);
  assert.deepEqual(game.course!.pace, [0]);
  assert.deepEqual(game.getPlayerPosition(), { x: 27, y: 0, z: 23 });
  assert.deepEqual(game.getYawPitchDeg(), { yaw: 180, pitch: 0 });
});

test("the opening atlas contains only static rooms and connected, traversable gate hints", () => {
  const course = new AgentCourse(map, 2);
  const view = course.navigation(start, 180, 0);
  assert.deepEqual(Object.keys(view).sort(), ["exits", "headingDeg", "map", "pitchDeg", "x", "z", "zone"]);
  assert.equal(view.zone, "SPICE_STREET");
  assert.deepEqual(view.exits.find(e => e.to === "FOUNTAIN_COURT"),
    { to: "FOUNTAIN_COURT", x: 27, z: 32, bearingDeg: 0, distance: 9 });
  assert.deepEqual(view.exits.find(e => e.to === "COPPER_WEST"),
    { to: "COPPER_WEST", x: 33, z: 28, bearingDeg: -50, distance: 8 });
  const atlas = new Map(view.map!.map(z => [z.id, z]));
  assert.equal(atlas.size, map.zones.length);
  assert.deepEqual(view.map, new AgentCourse(map, 1).navigation(start, 180, 0).map);
  const reachable = new Set([view.zone!]);
  for (const id of reachable) {
    const room = atlas.get(id)!;
    assert.deepEqual(Object.keys(room).sort(), ["exits", "id", "label", "lane", "x", "z"]);
    assert.equal(course.navigation(room, 0, 0).zone, id);
    for (const gate of room.exits) {
      assert.deepEqual(Object.keys(gate).sort(), ["to", "x", "z"]);
      const dest = atlas.get(gate.to)!;
      assert.ok(dest.exits.some(e => e.to === id));
      // Step just through the gate to disambiguate shared rectangle edges.
      const beyond = { x: gate.x + .35 * Math.sign(dest.x - gate.x), z: gate.z + .35 * Math.sign(dest.z - gate.z) };
      assert.equal(course.navigation(beyond, 0, 0).zone, gate.to, id + " to " + gate.to);
      reachable.add(gate.to);
    }
  }
  assert.equal(reachable.size, atlas.size);
  advance(course, new LocalRunStats(tuning.identity), 1);
  const next = course.navigation({ x: 27.12, z: 23.19 }, -180, 5.26);
  assert.equal(Object.hasOwn(next, "map"), false);
  assert.deepEqual([next.x, next.z, next.headingDeg, next.pitchDeg], [27, 23, 180, 5.5]);
  for (const gate of next.exits) assert.deepEqual(Object.keys(gate).sort(), ["bearingDeg", "distance", "to", "x", "z"]);
  assert.deepEqual(Object.keys(course.hunt(start, 180)).sort(),
    ["bearingDeg", "goal", "inside", "kills", "label", "remainingS", "reward", "x", "z", "zone"]);
});

test("a seed repeats the same hunts and both flanks are reachable during the six sprint windows", () => {
  const sequence = (seed: number) => {
    const course = new AgentCourse(map, seed), run = new LocalRunStats(tuning.identity);
    const stops = [];
    for (let i = 0; i < 6; i++) {
      const hunt = course.hunt(start, 180);
      assert.equal(hunt.remainingS, 20);
      stops.push(course.target);
      advance(course, run, round - 1);
      assert.equal(course.hunt(start, 180).remainingS, .1);
      assert.equal(course.target.id, hunt.zone);
      course.advance(start, run, false);
    }
    assert.equal(new Set(stops).size, 6);
    assert.deepEqual(new Set(stops.map(s => s.macroLane)), new Set(["main", "east", "west"]));
    return stops.map(s => s.id);
  };
  assert.deepEqual(sequence(2), sequence(2));
  assert.notDeepEqual(sequence(1), sequence(2));
  assert.notDeepEqual(sequence(2), sequence(4));
});

test("overlapping North Court connector kills count only in the zone shown by navigation", () => {
  const course = new AgentCourse(map, 1), run = new LocalRunStats(tuning.identity);
  advance(course, run, 2 * round);
  assert.equal(course.target.id, "NORTH_COURT");
  const connector = { x: 43.5, z: 78 };
  assert.equal(course.navigation(connector, 0, 0).zone, "LINK_NORTH_EAST");
  assert.equal(course.hunt(connector, 0).inside, false);
  kill(run, 3);
  assert.equal(course.advance(connector, run, false), false);
  assert.equal(course.hunt(connector, 0).kills, 0);
  const entry = course.navigation(connector, 0, 0).exits.find(g => g.to === "NORTH_COURT")!;
  assert.equal(course.hunt(entry, 0).inside, true);
  kill(run, 3);
  assert.equal(course.advance(entry, run, false), true);
});

test("a multi-kill awards the in-zone bonus and buff once, with no credit for earlier outside kills", () => {
  const game = spawn("agent", 2), course = game.course!;
  const buffs = new BuffManager(game.scene, { seed: 2, tuning: tuning.buffs });
  buffs.setAgentSeed(2);
  const earned: string[] = [];
  buffs.setOnBuffActivated(type => { earned.push(type); });
  const run = new LocalRunStats(tuning.identity);
  kill(run, 2);
  advanceCourse(game, buffs, run);
  const target = course.hunt(start, 180);
  assert.deepEqual([target.inside, target.kills, target.goal, target.reward], [false, 0, 3, 200]);
  game.debugSetPlayerPose({ x: target.x, y: 0, z: target.z });
  kill(run, 2);
  advanceCourse(game, buffs, run);
  assert.deepEqual(earned, []);
  kill(run, 4);
  advanceCourse(game, buffs, run);
  kill(run, 1);
  advanceCourse(game, buffs, run);
  assert.equal(run.score, 9 * 5 + 200);
  assert.equal(course.hunt(target, 0).kills, 3);
  assert.equal(course.hunts, 1);
  assert.deepEqual(earned, ["rapid_fire"]);
  const preview = course.hunt(start, 180).next!;
  assert.equal(preview.zone, course.defendedZone.id);
  assert.notEqual(preview.zone, target.zone);
  advance(course, run, round - 4);
  assert.equal(course.target.id, preview.zone);
  assert.equal(course.hunt(start, 180).next, undefined);
  assert.equal(course.hunt(start, 180).kills, 0);
});

test("the final kill belongs to the closing hunt and can earn overtime on the last sprint tick", () => {
  const course = new AgentCourse(map, 1), run = new LocalRunStats(tuning.identity);
  kill(run, 26);
  kill(run, 70, true);
  advance(course, run, 5 * round);
  const last = course.hunt(start, 0);
  kill(run, 2, true);
  course.advance(last, run, false);
  advance(course, run, round - 2);
  assert.equal(course.pace.length, 120);
  assert.equal(course.sprintScore, null);
  assert.equal(course.timeLeft, 1 / hz);
  kill(run, 1, true);
  assert.equal(run.score, 2300);
  assert.equal(course.advance(last, run, false), true);
  assert.equal(course.elapsedS, SPRINT_SECONDS);
  assert.equal(course.sprintScore, OVERTIME_TARGET);
  assert.equal(run.score, 2500);
  assert.equal(course.pace.length, 121);
  assert.equal(course.pace[120], 2500);
  assert.equal(course.overtime, 1);
  assert.equal(course.overtimeKills, 0);
  assert.notEqual(course.target.id, last.zone);
  assert.equal(course.hunt(start, 0).kills, 0);
});

function sprint(course: AgentCourse, dead = false, short = false) {
  const run = new LocalRunStats(tuning.identity);
  for (let i = 1; i <= 103; i++) {
    run.recordKill(short ? i <= 96 : i > 22);
    advance(course, run, hz);
    assert.equal(course.pace[i], run.score);
  }
  assert.equal(run.score, short ? 2499 : 2500);
  advance(course, run, 17 * hz - 1);
  course.advance(start, run, dead);
  return run;
}

test("one point short or dead exactly at 120 seconds banks the sprint without overtime", () => {
  for (const dead of [false, true]) {
    const course = new AgentCourse(map, 2);
    const run = sprint(course, dead, !dead);
    assert.equal(course.sprintScore, run.score);
    assert.equal(course.timeLeft, 0);
    assert.equal(course.overtime, 0);
    assert.equal(course.expired, true);
  }
});

test("healing drops at 60 seconds and each overtime step, including vampire recovery", () => {
  const game = spawn("agent", 1), course = game.course!;
  const recovery = () => [killRecovery(game, false, tuning), killRecovery(game, true, tuning)];
  const run = new LocalRunStats(tuning.identity);
  advance(course, run, hz * 60 - 1);
  assert.deepEqual(recovery(), [4, 16]);
  course.advance(start, run, false);
  assert.deepEqual(recovery(), [2, 8]);
  kill(run, 103, true);
  advance(course, run, hz * 60);
  assert.deepEqual(recovery(), [1, 4]);
  kill(run, 10);
  advance(course, run, round);
  assert.deepEqual(recovery(), [0, 0]);
});

test("overtime requires rising kill totals, with no surplus carry or changes to sprint pace", () => {
  const course = new AgentCourse(map, 2);
  const run = sprint(course);
  const pace = [...course.pace];
  assert.equal(course.timeLeft, OVERTIME_SECONDS);
  assert.equal(course.overtimeGoal, 10);
  kill(run, 9);
  advance(course, run, round - 1);
  assert.equal(course.overtimeKills, 9);
  kill(run, 1);
  course.advance(start, run, false);
  assert.equal(course.overtime, 2);
  assert.equal(course.overtimeKills, 0);
  assert.equal(course.overtimeGoal, 14);
  kill(run, 20);
  advance(course, run, round - 1);
  assert.equal(course.overtime, 2);
  assert.equal(course.expired, false);
  course.advance(start, run, false);
  assert.equal(course.overtime, 3);
  assert.equal(course.overtimeGoal, 19);
  assert.equal(course.overtimeKills, 0);
  kill(run, 18);
  advance(course, run, round);
  assert.equal(course.expired, true);
  assert.equal(course.overtime, 3);
  assert.equal(course.timeLeft, 0);
  assert.equal(course.sprintScore, 2500);
  assert.deepEqual(course.pace, pace);
  assert.equal(course.splits.length, SPRINT_SECONDS + 3 * OVERTIME_SECONDS + 1);
  assert.equal(course.splits.at(-1), run.score);
  assert.deepEqual(course.splits.slice(0, SPRINT_SECONDS + 1), pace);
  const lastRound = (MAX_ACTIONS / AGENT_HZ - SPRINT_SECONDS) / OVERTIME_SECONDS;
  assert.ok(overtimeGoal(lastRound) > SHARED_CHAMPION_WAVE_ENEMY_COUNT + 2 * round);
});
