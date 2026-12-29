import assert from "node:assert/strict";
import test from "node:test";
import { AgentClock } from "./AgentClock";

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
