import assert from "node:assert/strict";
import test from "node:test";
import { AgentClock } from "./AgentClock";

test("reading the spectator fraction never advances time and clamps a late decision", () => {
  const clock = new AgentClock();
  clock.reset(1000);
  let steps = 0;
  assert.equal(clock.presentationFraction(975), 0);
  clock.advance(1050, false, () => steps++);
  assert.equal(steps, 3);
  assert.ok(Math.abs(clock.presentationFraction(1050 + 1000 / 120) - .5) < 1e-8);
  assert.equal(clock.presentationFraction(1100), 1);
  assert.equal(clock.advance(1100, true, () => steps++, () => false), false);
  assert.equal(steps, 3);
  assert.equal(clock.advance(1100, true, () => steps++), true);
  assert.equal(steps, 6);
  assert.equal(clock.presentationFraction(1100), 0);
});

test("agent wakeups share elapsed time across repeated reads, timers and frames", () => {
  const clock = new AgentClock();
  clock.reset(300);
  let elapsed = 0;
  const draws: number[] = [];
  const step = (ms: number, draw: boolean) => {
    elapsed += ms;
    if (draw) draws.push(Math.round(elapsed));
  };
  for (let i = 1; i <= 8; i++) {
    const time = 300 + i * 125;
    clock.advance(time, false, step);
    assert.ok(Math.abs(elapsed - i * 125) < 1000 / 60);
    assert.equal(clock.advance(time, true, step), false);
    assert.equal(clock.advance(time - 1, true, step), false);
  }
  assert.ok(Math.abs(elapsed - 1000) < .001);
  assert.deepEqual(draws, []);
  assert.equal(clock.advance(1350, true, step), true);
  assert.deepEqual(draws, [1050]);
  for (let time = 1351; time <= 2300; time++) clock.advance(time, false, step);
  assert.ok(Math.abs(elapsed - 2000) < .001);
});

test("a delayed wake keeps all elapsed ticks due and a retry discards idle time", () => {
  const clock = new AgentClock();
  clock.reset(0);
  let ticks = 0;
  const step = () => { ticks++; };
  clock.advance(2700, false, step);
  assert.equal(ticks, 60);
  clock.advance(2700, false, step);
  clock.advance(2700, false, step);
  assert.equal(ticks, 162);
  clock.reset(90100);
  ticks = 0;
  clock.advance(90200, true, step);
  assert.equal(ticks, 6);
});

test("an unfinished agent decision leaves its tick due and cannot advance the run twice", () => {
  const clock = new AgentClock();
  let ticks = 0;
  const step = () => { ticks++; };
  assert.equal(clock.advance(100, true, step, () => ticks < 5), false);
  assert.equal(ticks, 5);
  assert.equal(clock.advance(100, true, step, () => true), true);
  assert.equal(ticks, 6);
  assert.equal(clock.advance(100, true, step), false);
});
