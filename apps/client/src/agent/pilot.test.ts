import assert from "node:assert/strict";
import test from "node:test";
import { getGameplayProfileIdentity } from "../../../shared/gameplayProfile";
import { AgentTurnBudget, packControl } from "../../../shared/agentRanked";
import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import { describeKit, ORIGINAL_KIT } from "../runtime/combat/CombatKit";
import { createNavigator, createPilot } from "./pilot";
import { controllerView } from "./observation";
import type { ScreenPerception } from "./sight";

const screen = { width: 113, height: 63, verticalFovDeg: 75 };
const target = { id: "near", x: 58, y: 33 };
const rad = Math.PI / 180;
const horizontal = Math.atan(4 * Math.tan(75 * rad / 2) / screen.height) / rad;
function observe(changes: Partial<ScreenPerception> = {}): PublicAgentObserveState {
  return {
    apiVersion: 1, contract: "public-agent-v1", mode: "runtime",
    profile: getGameplayProfileIdentity("desktop-agent"), kit: describeKit(ORIGINAL_KIT),
    runtimeReady: true, gameplay: { alive: true, gameOverVisible: false },
    health: 100, ammo: { mag: 20, reserve: 120, reloading: false },
    score: { current: 0, best: 0, lastRun: null, scope: "browser-session" },
    sharedChampion: null, lastRunSummary: null,
    feedback: { episodeId: 1, recentEvents: [] }, activeBuffs: [],
    perception: {
      screen, visibleTargets: [], movementBlocked: false, visibleOrbs: [], ...changes,
    },
  };
}

test("the standalone starter shoots at the coarse cell without a head prediction", () => {
  const pilot = createPilot();
  const torso = pilot.decide(observe({ visibleTargets: [target] }));
  assert.equal(torso.fire, true);
  assert.ok(Math.abs(torso.lookYawDelta! - horizontal) < 1e-8);
  assert.ok(Math.abs(torso.lookPitchDelta! + horizontal) < 1e-8);
  assert.equal(pilot.decide(observe()).fire, false);
  const legacy = observe();
  legacy.perception = { visibleTargets: [{ id: "old", yawOffsetDeg: 0, pitchOffsetDeg: 0 }], movementBlocked: false };
  assert.equal(pilot.decide(legacy).fire, false);
});

test("navigation never steers the crosshair to a reported target or pickup", () => {
  const withTarget = (x: number, y: number) => createNavigator().decide(observe({
    visibleTargets: [{ ...target, x, y, callingBackup: true }], visibleOrbs: [{ x, y }],
  }));
  assert.deepEqual(withTarget(4, 19), withTarget(109, 42));
  assert.deepEqual(withTarget(56, 31), withTarget(4, 19));
  assert.equal(withTarget(56, 31).fire, false);
  const noPickup = createNavigator().decide(observe());
  assert.deepEqual(withTarget(56, 31), noPickup);
  assert.deepEqual(createNavigator().decide(observe({ visibleOrbs: [target] })), noPickup);
  assert.equal(noPickup.fire, false);
});

test("custom navigation gives the same actions despite enemies, hearing, pitch and a different hunt", () => {
  const a = observe({ visibleTargets: [target], visibleOrbs: [{ x: 20, y: 50 }], view: ["#*"] });
  const b = observe();
  const exits = [-40, 32].map((bearingDeg, i) => ({ to: "area" + i, bearingDeg, x: i, z: i, distance: 4 }));
  b.navigation = { zone: "SPICE_STREET", headingDeg: 20, x: 2, z: 3, pitchDeg: 0, exits };
  a.navigation = { ...b.navigation, pitchDeg: 14 };
  a.assault = { stage: 2, remainingS: 90, enemiesAlive: 10, callRemainingS: 0, hunt: {
    zone: "area0", label: "Garden", x: 20, z: 12, bearingDeg: -40, remainingS: 10,
    kills: 1, goal: 3, inside: false, reward: 200,
  } };
  a.feedback = { episodeId: 1, recentEvents: [{ id: 1, type: "gunshot", direction: "back-right" }] };
  const first = createNavigator(), second = createNavigator();
  for (let i = 0; i < 22; i++) assert.deepEqual(first.decide(a), second.decide(b));
  const view = controllerView(a);
  assert.deepEqual(view.perception, { movementBlocked: false, view: ["#*"] });
  assert.ok(view.navigation && !("pitchDeg" in view.navigation));
  assert.equal(JSON.stringify(view).includes("target-"), false);
  a.gameplay.alive = false;
  assert.deepEqual(controllerView(a).perception.view, []);
});

test("the starter leaves caller priorities to the agent and never fires early on a wide turn", () => {
  const pilot = createPilot();
  const caller = { ...target, id: "caller", callingBackup: true as const, x: 51 };
  const first = pilot.decide(observe({ visibleTargets: [target, caller] }));
  assert.equal(first.lookYawDelta, horizontal);
  assert.equal(pilot.decide(observe({ visibleTargets: [caller, target] })).lookYawDelta, horizontal);
  const far = pilot.decide(observe({ visibleTargets: [{ ...caller, x: 107 }] }));
  assert.ok(far.lookYawDelta! > 0 && far.lookYawDelta! < 16);
  assert.equal(far.fire, false);
});

test("incoming damage turns the camera in small increments only once and never fires blind", () => {
  const pilot = createPilot();
  const obs = observe();
  obs.feedback = { episodeId: 1, recentEvents: [{ type: "damage-taken", direction: "back-left", id: 1 }] };
  let yaw = 0;
  for (let i = 0; i < 10; i++) {
    const action = pilot.decide(obs);
    assert.ok(Math.abs(action.lookYawDelta!) <= 18);
    assert.equal(action.fire, false);
    yaw += action.lookYawDelta!;
  }
  assert.ok(Math.abs(yaw + 135) < 10);
  const retry = { ...obs, feedback: { episodeId: 2 } };
  assert.deepEqual(pilot.decide(retry), createPilot().decide(retry));
});

test("audible contacts prompt one search, never an implicit target or a shot through cover", () => {
  for (const type of ["gunshot", "footstep"] as const) {
    const pilot = createPilot();
    const obs = observe();
    obs.feedback = { episodeId: 1, recentEvents: [{ type, direction: "right", id: 1 }] };
    const steps = Array.from({ length: 4 }, () => pilot.decide(obs));
    assert.ok(steps.every(a => !a.fire && a.lookYawDelta! > 0));
    assert.equal(steps.reduce((sum, a) => sum + packControl(a)[2], 0), 90 * 10_000);
    assert.ok(Math.abs(pilot.decide(obs).lookYawDelta!) <= 5);
    const contact = observe({ visibleTargets: [target] });
    contact.feedback = { episodeId: 1, recentEvents: [{ type, direction: "left", id: 2 }] };
    assert.equal(pilot.decide(contact).lookYawDelta, horizontal);
    assert.deepEqual(pilot.decide({ ...obs, feedback: { episodeId: 2 } }), createPilot().decide(observe()));
  }
});

test("the starter settles before firing a clipped flick and never shoots on a partial turn", () => {
  const bank = new AgentTurnBudget();
  for (const degrees of [180, 65, 5]) bank.spend(degrees * 10_000);
  const pilot = createPilot();
  const contact = observe({ visibleTargets: [target] });
  const blocked = pilot.decide(contact, bank);
  assert.equal(blocked.lookYawDelta, 0);
  assert.equal(blocked.fire, false);
  bank.spend(0);
  const restored = pilot.decide(contact, bank);
  assert.ok(restored.lookYawDelta! >= horizontal);
  assert.equal(restored.fire, true);
});

test("when a backstep is blocked the pilot changes escape direction, then resumes forward travel", () => {
  const pilot = createPilot();
  const obs = observe({ movementBlocked: true });
  const moves = Array.from({ length: 8 }, () => pilot.decide(obs));
  assert.ok(moves.some(a => a.moveZ! < -.35));
  assert.ok(moves.some(a => Math.abs(a.moveX!) > .45));
  const free = Array.from({ length: 10 }, () => pilot.decide(observe()));
  assert.ok(free.at(-1)!.moveZ! > 0);
});

test("a low obstacle between the pilot and the room center triggers a sideways detour", () => {
  const pilot = createPilot();
  const obs = observe({ movementBlocked: true, nearWall: { left: false, front: false, right: false } });
  obs.navigation = {
    zone: "INDIGO_YARD", x: 61, z: 30, headingDeg: 90, pitchDeg: 0, exits: [],
    map: [{ id: "INDIGO_YARD", label: "Indigo Yard", x: 66, z: 30, lane: "east", exits: [] }],
  };
  pilot.decide(obs);
  delete obs.navigation.map;
  const moves = Array.from({ length: 12 }, () => pilot.decide(obs));
  assert.ok(moves[0]!.moveZ! > .9);
  assert.ok(moves.some(move => Math.abs(move.moveX!) > .9 && Math.abs(move.moveZ!) < .15));
});

test("the pilot collects visible buffs, abandons wasted shots and releases held fire", () => {
  const pilot = createPilot();
  const orb = { x: 56, y: 33 };
  const obs = observe({ visibleOrbs: [orb] });
  assert.equal(pilot.decide(obs).fire, true);
  assert.ok(Array.from({ length: 10 }, () => pilot.decide(obs)).some(a => !a.fire));
  const active = observe({ visibleTargets: [target] });
  active.activeBuffs = [{ name: "Aimbot", seconds: 6 }];
  assert.equal(pilot.decide(active).fire, true);
  assert.equal(pilot.decide(active).fire, false);
  const expired = pilot.decide({ ...active, gameplay: { alive: false, gameOverVisible: true } });
  assert.deepEqual(expired, {
    moveX: 0, moveZ: 0, lookYawDelta: 0, lookPitchDelta: 0,
    crouch: false, jump: false, fire: false, reload: false,
  });
});

test("the pilot reloads in a lull, and finite style limits preserve valid movement and aim", () => {
  const pilot = createPilot({ aggression: Infinity, precision: NaN, evasion: -2, loot: 1.5, turnRate: 5 });
  const obs = observe();
  obs.ammo!.mag = 3;
  assert.equal(pilot.decide(obs).reload, true);
  obs.ammo!.reloading = true;
  assert.equal(pilot.decide(obs).reload, false);
  for (let i = 0; i < 100; i++) {
    const a = pilot.decide(obs);
    assert.ok(Math.abs(a.moveX!) <= 1 && Math.abs(a.moveZ!) <= 1);
    assert.ok(Math.abs(a.lookYawDelta!) <= 18 && Math.abs(a.lookPitchDelta!) <= 12);
  }
});


test("a wall cue turns toward the open direction without shooting or persisting a stale target", () => {
  for (const left of [true, false]) {
    const pilot = createPilot();
    const approach = pilot.decide(observe({ nearWall: { left, front: true, right: !left } }));
    const openSide = left ? 1 : -1;
    assert.equal(Math.sign(approach.lookYawDelta!), openSide);
    assert.equal(Math.sign(approach.moveX!), openSide);
    assert.ok(approach.moveZ! <= 0);
    assert.equal(approach.fire, false);
  }
});

test("aggression and precision change movement but never reveal a headshot solution", () => {
  const cautious = createPilot({ aggression: .1, precision: .1 });
  const hunter = createPilot({ aggression: .9, precision: .9 });
  assert.ok(hunter.decide(observe()).moveZ! > cautious.decide(observe()).moveZ!);
  const duel = observe({ visibleTargets: [target] });
  const a = hunter.decide(duel), b = cautious.decide(duel);
  assert.equal(a.lookPitchDelta, -horizontal);
  assert.equal(b.lookPitchDelta, -horizontal);
  assert.equal(a.moveX, 0);
  assert.ok(Math.abs(b.moveX!) > 0);
});

test("an external pitch override does not leave the starter looking up when a contact disappears", () => {
  const pilot = createPilot();
  pilot.decide(observe({ visibleTargets: [target] }));
  const empty = observe();
  empty.navigation = { zone: "SPICE_STREET", x: 27, z: 23, headingDeg: 180, pitchDeg: 43, exits: [] };
  assert.equal(pilot.decide(empty).lookPitchDelta, -7);
  empty.navigation.pitchDeg = 1.5;
  assert.equal(pilot.decide(empty).lookPitchDelta, -1.5);
  empty.navigation.pitchDeg = 0;
  assert.equal(Math.abs(pilot.decide(empty).lookPitchDelta!), 0);
});
