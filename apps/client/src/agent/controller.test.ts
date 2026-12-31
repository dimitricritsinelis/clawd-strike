import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera } from "three";
import { AGENT_PROFILE, AGENT_TICKS, MAX_ACTIONS, AgentTurnBudget, unpackControl } from "../../../shared/agentRanked";
import { describeKit, ORIGINAL_KIT } from "../runtime/combat/CombatKit";
import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import { AgentClock } from "../runtime/bootstrap/AgentClock";
import { AgentController, SearchTurns } from "./controller";
import type { ScreenPerception } from "./sight";

function sight(): Omit<PublicAgentObserveState, "perception"> & { perception: ScreenPerception } {
  return {
    apiVersion: 1, contract: "public-agent-v1", mode: "runtime", profile: AGENT_PROFILE, kit: describeKit(ORIGINAL_KIT),
    gameplay: { alive: true, gameOverVisible: false }, runtimeReady: true, health: 100,
    ammo: { mag: 30, reserve: 120, reloading: false },
    score: { current: 0, best: 0, lastRun: null, scope: "browser-session" },
    lastRunSummary: null, sharedChampion: null,
    perception: { screen: { width: 113, height: 63, verticalFovDeg: 75 }, visibleTargets: [], visibleOrbs: [], movementBlocked: false },
  };
}

const noop = () => {};
test("local diagnostics exclude hidden frames and count a missed decision only once", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  let resolve!: () => void;
  const c = new AgentController({}, () => new Promise(r => { resolve = () => r({ fire: true }); }));
  const view = new PerspectiveCamera();
  for (const at of [0, 16, 33, 100]) c.present(view, noop, 0, at);
  c.breakPresentation(true);
  for (const at of [10_000, 10_016]) c.present(view, noop, 0, at);
  assert.equal(c.ready(() => { now += 3; return sight(); }, noop, noop), false);
  now += 43;
  assert.equal(c.ready(sight, noop, noop), true);
  resolve();
  await Promise.resolve();
  assert.equal(c.applied, 0);
  assert.deepEqual(c.performanceSummary(), {
    observationP95Ms: 3, decisionP95Ms: 43, decisionTimeouts: 1,
    frameIntervals: 4, frameStalls: 1, frameP95Ms: 67, frameP99Ms: 67, graphicsLosses: 1,
  });
});
test("full-speed flicks, follow-up shots and movement survive the ranked turn limits", async t => {
  t.mock.method(performance, "now", () => 0);
  for (const sign of [1, -1]) {
    const requests = [180, 60, 180, 180, 180, ...Array<number>(12).fill(0), -180].map(v => v * sign);
    const limits: number[][] = [];
    const visible = sight();
    visible.perception.visibleTargets.push({ id: "raider", x: 72, y: 31 });
    const controller = new AgentController({}, async (_obs, _baseline, timing) => {
      limits.push([timing.minYawDelta, timing.maxYawDelta]);
      return { lookYawDelta: requests[timing.tick]!, lookPitchDelta: 7, moveX: -.6, moveZ: 1, fire: true };
    });
    for (let i = 0; i < requests.length; i++) {
      assert.equal(controller.ready(() => visible, noop, noop), false);
      await Promise.resolve();
      for (let f = 0; f < AGENT_TICKS; f++) assert.equal(controller.ready(sight, noop, noop), true);
      const actual = unpackControl(controller.tape[i]!);
      const [lo, hi] = limits[i]!;
      assert.equal(actual.lookYawDelta, Math.max(lo!, Math.min(hi!, requests[i]!)));
      assert.equal(actual.fire, true);
      assert.equal(actual.lookPitchDelta, 7);
      assert.equal(actual.moveX, -.6);
      assert.equal(actual.moveZ, 1);
      assert.deepEqual(controller.samples.at(-1)?.action, unpackControl(controller.tape[Math.floor(i / 6) * 6]!));
    }
    assert.deepEqual(controller.tape.slice(0, 2).map(row => unpackControl(row).lookYawDelta), [sign * 180, sign * 60]);
    assert.equal(unpackControl(controller.tape.at(-1)!).lookYawDelta, -sign * 180);
    assert.equal(controller.metrics.limitedTurns, 3);
    assert.equal(controller.applied, requests.length);
    assert.equal(controller.changed, requests.length);
  }
});

test("only a stuck, identical search yields to the pilot, never a new command or a visible shot", () => {
  const bank = new AgentTurnBudget(), search = new SearchTurns();
  const empty = sight().perception;
  const command = (request: number, view = empty) => {
    const yaw = search.choose(bank, request * 10_000, 0, view);
    bank.spend(yaw);
    return yaw / 10_000;
  };
  for (const kind of ["enemy", "orb", "new"]) {
    assert.deepEqual([command(180), command(65), command(5)], [180, 65, 5]);
    for (let i = 0; i < 12; i++) assert.equal(command(65), 0);
    const point = { x: 72, y: 31 };
    if (kind === "enemy") assert.equal(command(65, { ...empty, visibleTargets: [{ ...point, id: "1" }] }), 65);
    if (kind === "orb") assert.equal(command(65, { ...empty, visibleOrbs: [point] }), 65);
    if (kind === "new") assert.equal(command(30), 30);
    for (let i = 0; i < 12; i++) command(0);
  }
});

test("a held turn brakes even under fire, while direction changes also spend real travel", () => {
  for (const direction of [-1, 1]) {
    const bank = new AgentTurnBudget();
    const turn = (yaw: number) => {
      const applied = bank.limit(yaw * 10_000);
      bank.spend(applied);
      return applied / 10_000;
    };
    const sweep = Array.from({ length: MAX_ACTIONS }, () => turn(direction * 67.5));
    assert.equal(sweep[0], direction * 67.5);
    assert.ok(sweep.reduce((a, v) => a + Math.abs(v), 0) < 360);
    assert.ok(Math.abs(sweep.at(-1)!) < 1);
    assert.equal(turn(-direction * 180), -direction * 180);
    assert.ok(Math.abs(turn(direction * 180)) < 90);
    assert.ok(Math.abs(turn(-direction * 180)) <= 6);
    for (let i = 0; i < 12; i++) turn(0);
    assert.equal(turn(direction * 180), direction * 180);
  }
});

test("the spectator sees intermediate turns while every shot and control still uses the real camera", async () => {
  for (const fire of [false, true]) {
    const controller = new AgentController({}, async () => ({ lookYawDelta: 10, lookPitchDelta: 5, fire }));
    const camera = new PerspectiveCamera();
    camera.rotation.order = "YXZ";
    const rad = Math.PI / 180;
    assert.equal(controller.ready(sight, noop, noop), false);
    await Promise.resolve();
    const eased = [.04, .12, .24, .40, .60];
    for (let i = 1; i <= AGENT_TICKS; i++) {
      assert.equal(controller.ready(sight, action => {
        camera.rotation.set(action.lookPitchDelta! * rad, -action.lookYawDelta! * rad, 0);
      }, noop), true);
      if (fire && i === 1) controller.settleView();
      controller.present(camera, () => {
        const ratio = fire ? 1 : eased[i - 1]!;
        assert.ok(Math.abs(camera.rotation.y + 10 * rad * ratio) < 1e-9);
        assert.ok(Math.abs(camera.rotation.x - 5 * rad * ratio) < 1e-9);
      });
      assert.equal(camera.rotation.y, -10 * rad);
      assert.equal(camera.rotation.x, 5 * rad);
    }
    assert.equal(controller.tape.length, 1);
    assert.equal(unpackControl(controller.tape[0]!).fire, fire);
    assert.equal(controller.changed, 1);
  }
});

test("opposing small corrections ease out before changing direction and never alter the actual aim", async t => {
  t.mock.method(performance, "now", () => 0);
  const c = new AgentController({}, async (_o, _base, time) => ({ lookYawDelta: [5, -5, 0][time.tick] ?? 0 }));
  const camera = new PerspectiveCamera();
  const path: number[] = [];
  for (let i = 0; i < 15; i++) {
    if (!(i % 5)) {
      assert.equal(c.ready(sight, noop, noop), false);
      await Promise.resolve();
    }
    assert.equal(c.ready(sight, a => { camera.rotation.y -= a.lookYawDelta! * Math.PI / 180; }, noop), true);
    const before = camera.rotation.y;
    c.present(camera, () => path.push(-camera.rotation.y * 180 / Math.PI));
    assert.equal(camera.rotation.y, before);
  }
  assert.deepEqual(c.tape.map(t => unpackControl(t).lookYawDelta), [5, -5, 0]);
  assert.ok(Math.max(...path) <= 3.81 && Math.max(...path) > 3.7);
  assert.ok(path.every(v => v >= -1e-8));
  assert.equal(Math.abs(path.at(-1)!), 0);
});

test("a held trigger still pans between bullets, with constant speed across decisions and no overshoot", async t => {
  t.mock.method(performance, "now", () => 0);
  const controller = new AgentController({}, async (_obs, _baseline, { tick }) => ({
    lookYawDelta: tick < 2 ? 20 : 0, fire: true,
  }));
  const camera = new PerspectiveCamera();
  camera.rotation.order = "YXZ";
  const rad = Math.PI / 180;
  const path: number[] = [];
  for (let i = 0; i < 15; i++) {
    if (i % 5 === 0) {
      assert.equal(controller.ready(sight, noop, noop), false);
      await Promise.resolve();
    }
    assert.equal(controller.ready(sight, action => { camera.rotation.y -= action.lookYawDelta! * rad; }, noop), true);
    const actual = camera.rotation.y;
    controller.present(camera, () => path.push(Math.round(-camera.rotation.y / rad)));
    if (i === 2) {
      controller.present(camera, () => assert.ok(Math.abs(camera.rotation.y / rad + 10) < 1e-9), .5);
      assert.throws(() => controller.present(camera, () => { throw Error("test draw"); }), /test draw/);
    }
    assert.equal(camera.rotation.y, actual);
  }
  assert.deepEqual(path, [1, 4, 8, 12, 16, 20, 24, 28, 32, 36, 39, 40, 40, 40, 40]);
  assert.equal(controller.metrics.decisions, 3);
});

test("a shot or resuming the view cancels a pending ease without dragging the camera back", async t => {
  t.mock.method(performance, "now", () => 0);
  const controller = new AgentController({}, async () => ({ lookYawDelta: -160, lookPitchDelta: -5 }));
  const camera = new PerspectiveCamera();
  camera.rotation.set(.1, -3.08, .01, "YXZ");
  controller.ready(sight, noop, noop);
  await Promise.resolve();
  controller.ready(sight, noop, noop);
  const physical = camera.quaternion.clone();
  controller.present(camera, () => assert.ok(camera.quaternion.angleTo(physical) > 2));
  controller.settleView();
  for (let i = 0; i < 4; i++) {
    controller.ready(sight, noop, noop);
    controller.present(camera, () => assert.ok(camera.quaternion.angleTo(physical) < 1e-6), .8);
  }
  assert.equal(controller.tape.length, 1);
});

test("a visible wide shot approaches during its decision window and commits once on the original tick", async t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const c = new AgentController({}, async () => ({ lookYawDelta: 60, lookPitchDelta: 6, fire: true }));
  const camera = new PerspectiveCamera();
  camera.rotation.order = "YXZ";
  const fired: number[] = [];
  const apply = (a: {lookYawDelta?: number; fire?: boolean}) => {
    assert.equal(a.fire, true);
    fired.push(a.lookYawDelta!);
    camera.rotation.y -= Math.PI / 3;
  };
  assert.equal(c.ready(sight, apply, noop, 100), false);
  await Promise.resolve();
  for (now of [100, 114, 128, 141]) {
    assert.equal(c.ready(sight, apply, noop, 100), false);
    const fraction = (now - 100) / 42;
    const eased = fraction ** 2 * (3 - 2 * fraction);
    c.present(camera, () => assert.ok(Math.abs(camera.rotation.y + eased * Math.PI / 3) < 1e-8));
    assert.equal(camera.rotation.y, 0);
    assert.equal(c.tape.length, 0);
    assert.equal(c.metrics.decisions, 0);
  }
  now = 142;
  assert.equal(c.ready(sight, apply, noop, 100), true);
  assert.deepEqual(fired, [60]);
  c.present(camera, () => assert.equal(camera.rotation.y, -Math.PI / 3));
  assert.equal(c.tape.length, 1);
  assert.equal(c.metrics.decisions, 1);
});

test("visible, minimized and irregular display wakes reproduce the same 12 Hz fire and motion", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const simulate = async (watch: boolean, interval: number) => {
    let ticks = 0;
    const clock = new AgentClock();
    const c = new AgentController({}, async (_obs, _baseline, {tick}) => ({
      lookYawDelta: tick % 2 ? -16 : 16, fire: true, moveZ: 1,
    }));
    const inputs: number[] = [];
    const advance = () => clock.advance(now, watch, () => ticks++,
      () => c.ready(sight, () => inputs.push(ticks), noop, watch ? clock.nextTickMs : undefined));
    for (now = 0; now < 10_000; now += interval) {
      advance();
      await Promise.resolve();
      advance();
    }
    now = 10_000;
    advance();
    await Promise.resolve();
    advance();
    assert.equal(ticks, 600);
    assert.deepEqual(inputs, Array.from({length: 120}, (_,i) => i * 5));
    return c.tape;
  };
  const hidden = await simulate(false, 16);
  assert.deepEqual(await simulate(true, 16), hidden);
  assert.deepEqual(await simulate(true, 47), hidden);
});

test("late replies are discarded and the next decision can still control the same run", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  let reply!: (value: { jump: boolean }) => void;
  const controller = new AgentController({}, async (_obs, _fallback, {tick}) =>
    tick === 0 ? new Promise(resolve => { reply = resolve; }) : { crouch: true });
  assert.equal(controller.ready(sight, noop, noop), false);
  now = 55;
  reply({ jump: true });
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < AGENT_TICKS; i++) assert.equal(controller.ready(sight, noop, noop), true);
  assert.equal(unpackControl(controller.tape[0]!).jump, false);
  assert.equal(controller.applied, 0);
  assert.equal(controller.ready(sight, noop, noop), false);
  await Promise.resolve();
  assert.equal(controller.ready(sight, noop, noop), true);
  assert.equal(unpackControl(controller.tape[1]!).crouch, true);
  assert.equal(controller.changed, 1);
});

test("the controller cannot inherit a shot, aim correction or trigger from the demo or an earlier reply", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const obs = sight();
  const primary = { id: "new", x: 56, y: 31 };
  obs.perception.visibleTargets = [primary];
  const seen: object[] = [];
  const custom = new AgentController({}, async (_input, base, { tick }) => {
    seen.push({ ...base });
    assert.equal(base.fire, false);
    base.fire = true;
    base.lookYawDelta = 112;
    if (tick === 0) return { fire: true, lookYawDelta: 25 };
    if (tick === 2) throw Error("Disconnected");
    if (tick === 3) {
      now += 52;
      return { fire: true, lookYawDelta: 40 };
    }
    if (tick === 4) return { moveZ: .65 };
    return null;
  });
  for (let i = 0; i < 5; i++) {
    obs.perception.visibleTargets = [{ ...primary, id: "enemy" + i, x: i % 2 ? 11 : 90 }];
    assert.equal(custom.ready(() => obs, noop, noop), false);
    await Promise.resolve();
    for (let f = 0; f < AGENT_TICKS; f++) assert.equal(custom.ready(() => obs, noop, noop), true);
  }
  const actions = custom.tape.map(unpackControl);
  assert.deepEqual(actions.map(a => a.fire), [true, false, false, false, false]);
  assert.deepEqual(actions.map(a => a.lookYawDelta), [25, 0, 0, 0, 0]);
  assert.equal(actions[4]!.moveZ, .65);
  assert.equal(seen.length, 5);
  assert.ok(seen.every(value => JSON.stringify(value) === JSON.stringify(seen[0])));
  assert.equal(custom.samples.length, 1);
  assert.equal(custom.samples[0]?.action?.fire, true);
  assert.equal("contacts" in custom, false);
  assert.ok(!JSON.stringify(custom.samples).includes("visibleTargets"));
});

test("the demo plays immediately without publishing actions or contact-triggered samples", () => {
  const demo = new AgentController({});
  for (let i = 0; i < 36; i++) {
    const obs = sight();
    obs.perception.visibleTargets = [{ id: "enemy-" + (i >> 1), x: 56, y: 31 }];
    for (let n = 0; n < AGENT_TICKS; n++) assert.equal(demo.ready(() => obs, noop, noop), true);
  }
  assert.ok(demo.tape.some(t => !!(t[4] & 1)));
  assert.deepEqual(demo.samples.map(s => s.tick), [0, 6, 12, 18, 24, 30]);
  assert.equal(demo.samples.length, 6);
  assert.equal("contacts" in demo, false);
  for (const sample of demo.samples) {
    assert.ok(!("action" in sample));
    assert.ok(!("screen" in sample.observation.perception));
    assert.ok(!("visibleTargets" in sample.observation.perception));
  }
});
