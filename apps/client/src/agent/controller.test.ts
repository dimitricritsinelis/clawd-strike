import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera } from "three";
import { AGENT_PROFILE, AGENT_TICKS, MAX_ACTIONS, AgentTurnBudget, unpackControl } from "../../../shared/agentRanked";
import { describeKit, ORIGINAL_KIT } from "../runtime/combat/CombatKit";
import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import { AgentClock } from "../runtime/bootstrap/AgentClock";
import { AgentController, SearchTurns } from "./controller";

function sight(): PublicAgentObserveState {
  return {
    apiVersion: 1, contract: "public-agent-v1", mode: "runtime", profile: AGENT_PROFILE, kit: describeKit(ORIGINAL_KIT),
    gameplay: { alive: true, gameOverVisible: false }, runtimeReady: true, health: 100,
    ammo: { mag: 30, reserve: 120, reloading: false },
    score: { current: 0, best: 0, lastRun: null, scope: "browser-session" },
    lastRunSummary: null, sharedChampion: null,
    perception: { visibleTargets: [], visibleOrbs: [], movementBlocked: false },
  };
}

const noop = () => {};
test("full-speed flicks, follow-up shots and movement survive the ranked turn limits", async t => {
  t.mock.method(performance, "now", () => 0);
  for (const sign of [1, -1]) {
    const requests = [180, 60, 180, 180, 180, ...Array<number>(12).fill(0), -180].map(v => v * sign);
    const limits: number[][] = [];
    const visible = sight();
    visible.perception.visibleTargets.push({ id: "raider", yawOffsetDeg: 20, pitchOffsetDeg: 0 });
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
    const point = { yawOffsetDeg: 20, pitchOffsetDeg: 0 };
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
    const eased = [.05, .20, .40, .60, .80];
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
    c.present(camera, () => assert.ok(Math.abs(camera.rotation.y + (now - 100) * Math.PI / 126) < 1e-8));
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
