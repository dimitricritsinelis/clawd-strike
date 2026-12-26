import assert from "node:assert/strict";
import test from "node:test";
import { DynamicResolution } from "./DynamicResolution";

/** Feeds `seconds` of frames at a fixed interval; returns the ratio after each change. */
function run(controller: DynamicResolution, clock: { now: number }, intervalMs: number | ((ratio: number) => number), seconds: number): number[] {
  const changes: number[] = [];
  const end = clock.now + seconds * 1000;
  while (clock.now < end) {
    const interval = typeof intervalMs === "number" ? intervalMs : intervalMs(controller.pixelRatio);
    clock.now += interval;
    if (controller.sample(interval, clock.now)) changes.push(controller.pixelRatio);
  }
  return changes;
}

test("hardware that holds 60 fps never leaves full resolution", () => {
  const controller = new DynamicResolution({ maxPixelRatio: 2, minPixelRatio: 1.1 });
  const clock = { now: 0 };
  assert.deepEqual(run(controller, clock, 16.7, 60), []);
  assert.equal(controller.pixelRatio, 2);
});

test("a GPU-bound frame steps down until it holds, never below the floor", () => {
  const controller = new DynamicResolution({ maxPixelRatio: 2, minPixelRatio: 1.1 });
  const clock = { now: 0 };
  // Frame cost scales with pixel count: 30 ms at 2x, 16.9 ms at 1.5x.
  run(controller, clock, (ratio) => 30 * (ratio / 2) ** 2, 20);
  assert.equal(controller.pixelRatio, 1.5);
  const slowest = new DynamicResolution({ maxPixelRatio: 2, minPixelRatio: 1.1 });
  run(slowest, { now: 0 }, (ratio) => 200 * (ratio / 2) ** 2, 60);
  assert.equal(slowest.pixelRatio, 1.1);
  assert.deepEqual(slowest.levels, [2, 1.75, 1.5, 1.25, 1.1]);
});

test("a CPU-bound frame keeps full resolution", () => {
  const controller = new DynamicResolution({ maxPixelRatio: 2, minPixelRatio: 1.1 });
  const clock = { now: 0 };
  run(controller, clock, 25, 30);
  assert.equal(controller.pixelRatio, 2, "fewer pixels did not help, so the step is undone");
});

test("resolution recovers once the load drops, and failed probes back off", () => {
  const controller = new DynamicResolution({ maxPixelRatio: 2, minPixelRatio: 1.1 });
  const clock = { now: 0 };
  run(controller, clock, (ratio) => 30 * (ratio / 2) ** 2, 20);
  assert.ok(controller.pixelRatio < 2);
  // Heavy load persists: probes up fail and are retried progressively later.
  const probes = run(controller, clock, (ratio) => 30 * (ratio / 2) ** 2, 60).filter((ratio) => ratio === 1.75);
  assert.ok(probes.length > 0 && probes.length <= 5, `probes ${probes.length}`);
  // Load drops: full resolution returns.
  run(controller, clock, 10, 120);
  assert.equal(controller.pixelRatio, 2);
});


test("mobile pixel budget reduces GPU load on an open display and recovers at idle", () => {
  const controller = new DynamicResolution({ maxPixelRatio: 1, minPixelRatio: 0.75 });
  const clock = { now: 0 };
  run(controller, clock, (ratio) => 28 * ratio ** 2, 20);
  assert.deepEqual(controller.levels, [1, 0.75]);
  assert.equal(controller.pixelRatio, 0.75);
  run(controller, clock, 10, 120);
  assert.equal(controller.pixelRatio, 1);
});

test("refresh misses hold a lower ratio while isolated stalls do not", () => {
  const controller = new DynamicResolution({ maxPixelRatio: 2, minPixelRatio: 1.1 });
  const clock = { now: 0 };
  let frame = 0;
  const changes = run(controller, clock, ratio => {
    frame++;
    return frame % (ratio === 2 ? 5 : 80) === 0 ? 33.33 : 16.67;
  }, 12);
  assert.deepEqual(changes, [1.75, 2, 1.75]);
  assert.equal(controller.pixelRatio, 1.75);
});

function desktop(maxPixelRatio = 1, ao = true, msaa = true): DynamicResolution {
  return new DynamicResolution({ maxPixelRatio, minPixelRatio: 0.75, desktop: { ao, msaa } });
}

test("1x desktop protects image detail before reducing world resolution", () => {
  const controller = desktop();
  const clock = { now: 0 };
  assert.deepEqual(run(controller, clock, 16.67, 8), []);
  assert.equal(controller.aoPixelRatio, 1);
  assert.equal(controller.allowMsaa, true);
  // Reducing the AO grid alone fixes the missed refreshes.
  run(controller, clock, () => controller.aoPixelRatio === 1 ? 32 : 16.67, 15);
  assert.equal(controller.aoPixelRatio, 0.5);
  assert.equal(controller.allowMsaa, true);
  assert.equal(controller.pixelRatio, 1);
  // Further pressure can drop world MSAA while retaining full resolution.
  run(controller, clock, () => controller.allowMsaa ? 30 : 16.67, 10);
  assert.equal(controller.allowMsaa, false);
  assert.equal(controller.pixelRatio, 1);
  // A heavier load reduces pixels, with quality returning in reverse order.
  run(controller, clock, ratio => 40 * ratio ** 2, 15);
  assert.equal(controller.pixelRatio, 0.75);
  run(controller, clock, 16.67, 100);
  assert.equal(controller.pixelRatio, 1);
  assert.equal(controller.allowMsaa, true);
  assert.equal(controller.aoPixelRatio, 1);
});

test("unchanged CPU cadence undoes both effect probes and backs off", () => {
  const controller = desktop();
  const changes = run(controller, { now: 0 }, 33.33, 30);
  assert.deepEqual(changes, [1, 1, 1]);
  assert.equal(controller.aoPixelRatio, 1);
  assert.equal(controller.allowMsaa, true);
});

test("resume gaps and isolated stalls are ignored, sustained visible 3 FPS still counts", () => {
  const controller = desktop();
  const clock = { now: 0 };
  run(controller, clock, 16.67, 5);
  run(controller, clock, 40, 0.5);
  clock.now += 60_000;
  assert.equal(controller.sample(0, clock.now), false, "reset on visibility change");
  let frame = 0;
  const changes = run(controller, clock, () => ++frame % 61 === 0 ? 400 : 16.67, 20);
  assert.deepEqual(changes, []);
  run(controller, clock, () => controller.aoPixelRatio === 1 ? 333 : 16.67, 10);
  assert.equal(controller.aoPixelRatio, 0.5);
  assert.equal(controller.pixelRatio, 1);
});

test("pinned AO and unsupported MSAA never create phantom steps at fractional DPR", () => {
  const controller = desktop(1.375, false, false);
  assert.deepEqual(controller.levels, [1.375, 1.125, 1, 0.875, 0.75]);
  run(controller, { now: 0 }, ratio => 45 * ratio ** 2, 20);
  assert.equal(controller.aoPixelRatio, 1);
  assert.equal(controller.allowMsaa, false);
  assert.equal(controller.pixelRatio, 0.75);
  assert.throws(() => new DynamicResolution({ minPixelRatio: 0.75, maxPixelRatio: 1, step: 0 }), RangeError);
});

test("a short burst of readback stalls leaves fast desktop settings intact", () => {
  const controller = desktop();
  let frame = 0;
  const changes = run(controller, { now: 0 }, () => ++frame % 14 === 0 ? 200 : 16.67, 12);
  assert.deepEqual(changes, []);
});
