import assert from "node:assert/strict";
import test from "node:test";
import { buildInSlices, buildNow, type BuildSteps } from "./sceneBuild";

function* steps(log: number[]): BuildSteps<number> {
  log.push(1);
  yield;
  log.push(2);
  yield;
  return log.length;
}

test("scene preparation yields to input between expensive stages without reordering them", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time += 10);
  const sync: number[] = [];
  const sliced: number[] = [];
  const pending = buildInSlices(steps(sliced));
  assert.deepEqual(sliced, [1]);
  assert.equal(await pending, buildNow(steps(sync)));
  assert.deepEqual(sliced, sync);
});

test("changing mode cancels a pending scene before its next stage", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time += 10);
  const log: number[] = [];
  const controller = new AbortController();
  const pending = buildInSlices(steps(log), controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(log, [1]);
  await assert.rejects(buildInSlices(steps(log), controller.signal), { name: "AbortError" });
  assert.deepEqual(log, [1]);
});
