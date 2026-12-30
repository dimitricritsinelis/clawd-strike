import assert from "node:assert/strict";
import test from "node:test";
import { getGameplayProfileIdentity } from "../../../shared/gameplayProfile";
import { AgentTurnBudget, packControl } from "../../../shared/agentRanked";
import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import { describeKit, ORIGINAL_KIT } from "../runtime/combat/CombatKit";
import { createPilot } from "./pilot";

const target = { id: "near", size: "medium" as const, yawOffsetDeg: 3, pitchOffsetDeg: -3.2 };
function observe(changes: Partial<PublicAgentObserveState["perception"]> = {}): PublicAgentObserveState {
  return {
    apiVersion: 1, contract: "public-agent-v1", mode: "runtime",
    profile: getGameplayProfileIdentity("desktop-agent"), kit: describeKit(ORIGINAL_KIT),
    runtimeReady: true, gameplay: { alive: true, gameOverVisible: false },
    health: 100, ammo: { mag: 20, reserve: 120, reloading: false },
    score: { current: 0, best: 0, lastRun: null, scope: "browser-session" },
    sharedChampion: null, lastRunSummary: null,
    feedback: { episodeId: 1, recentEvents: [] }, activeBuffs: [],
    perception: {
      visibleTargets: [], movementBlocked: false, visibleOrbs: [], ...changes,
    },
  };
}

test("the pilot uses rough visible scale and still works without it", () => {
  const pilot = createPilot();
  const torso = pilot.decide(observe({ visibleTargets: [target] }));
  assert.equal(torso.fire, true);
  assert.equal(torso.lookYawDelta, target.yawOffsetDeg);
  assert.ok(Math.abs(torso.lookPitchDelta!) < .25);
  const legacy = pilot.decide(observe({ visibleTargets: [{ id: "other", yawOffsetDeg: 1, pitchOffsetDeg: -3 }] }));
  assert.equal(legacy.lookPitchDelta, -3);
  const lost = pilot.decide(observe());
  assert.equal(lost.fire, false);
});

test("a visible caller wins a close decision and a wide turn never fires early", () => {
  const pilot = createPilot();
  const caller = { ...target, id: "caller", callingBackup: true as const, yawOffsetDeg: -6 };
  const first = pilot.decide(observe({ visibleTargets: [target, caller] }));
  assert.ok(first.lookYawDelta! < 0);
  const far = pilot.decide(observe({ visibleTargets: [{ ...caller, yawOffsetDeg: 50 }] }));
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
    assert.equal(pilot.decide(contact).lookYawDelta, target.yawOffsetDeg);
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
  assert.ok(restored.lookYawDelta! >= target.yawOffsetDeg);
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

test("the pilot collects visible buffs, abandons wasted shots and releases held fire", () => {
  const pilot = createPilot();
  const orb = { yawOffsetDeg: 0, pitchOffsetDeg: -3 };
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

test("a more aggressive and precise pilot actually changes movement and sight placement", () => {
  const cautious = createPilot({ aggression: .1, precision: .1 });
  const hunter = createPilot({ aggression: .9, precision: .9 });
  assert.ok(hunter.decide(observe()).moveZ! > cautious.decide(observe()).moveZ!);
  const duel = observe({ visibleTargets: [target] });
  assert.ok(hunter.decide(duel).lookPitchDelta! > cautious.decide(duel).lookPitchDelta!);
});
