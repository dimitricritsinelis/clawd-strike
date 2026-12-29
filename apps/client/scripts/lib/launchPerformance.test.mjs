import assert from "node:assert/strict";
import test from "node:test";
import {
  combatStalls, deviceFailures, launchFailures, rendererFailures, summarizeCombat, summarizeCountdown,
  summarizeLaunch, summarizeMotion, summarizeQuality, textureBytes,
} from "./launchPerformance.mjs";

const healthy = {
  transferMB: 59, sceneMB: 52, sceneDownloads: 254, models: 54, images: 200, soundRequests: 8, sourceFallbacks: [],
  textureGiB: 1.85, drawCalls: 809, triangles: 2_480_048,
  image: { contrast: 0.22, meanSaturation: 0.49, edgeEnergy: 0.032 },
  webgl: true, weapon: true, bots: 10, materials: true, active: true,
};

test("combat stalls retain both boundaries and only the overlapping part of long tasks", () => {
  const frame = (ms, width, mag) => ({ ms, width, height: 900, mag });
  const change = { ms: 180, text: "reduced" };
  const samples = [frame(84, 1600, 30), frame(100, 1600, 30), frame(180, 1400, 28)];
  assert.deepEqual(combatStalls({
    samples, triggerMs: 106, quality: [{ ms: 100, text: "full" }, change],
    longTasks: [{ startMs: 55, durationMs: 50 }, { startMs: 155, durationMs: 55 }],
  }), [{
    startMs: 100, endMs: 180, gapMs: 80, sinceTriggerMs: -6, sizeChanged: true,
    roundsSpent: 2, reloading: false, mainThreadOverlapMs: 30, qualityChanges: [change],
  }]);
  assert.deepEqual(combatStalls({ samples: samples.slice(0, 2), triggerMs: 84 }), []);
});

test("tracks each requested RG8, RGBA8 or sRGB mip including rectangular and cube textures", () => {
  assert.equal(textureBytes([
    [0x0de1, 3, 0x8058, 4, 2],
    [0x8513, 2, 0x8c43, 2, 2],
    [0x0de1, 3, 0x822b, 4, 4],
    [0x0de1, 1, 0x881a, 4096, 4096], // HDR compositor
  ]), (8 + 2 + 1 + 6 * (4 + 1)) * 4 + (16 + 4 + 1) * 2);
});

test("counts repeated transfers and game audio, distinguishing revalidation from downloads", () => {
  const packed = "/build/bazaar/model.bin";
  const measured = summarizeLaunch({
    revealMs: 1200, submitMs: 900, allocations: [],
    resources: [
      { path: packed, transfer: 300, end: 20 },
      { path: packed, transfer: 4000, end: 200 },
      { path: packed, transfer: 4000, end: 300 },
      { path: "/assets/audio/rifle.wav", transfer: 1700, end: 1300 },
      { path: "/assets/models/weapon.glb", transfer: 0, end: 1500 },
    ],
  });
  assert.equal(measured.waitMs, 300);
  assert.equal(measured.transferMB, 0.010);
  assert.equal(measured.revealMB, 0.0083);
  assert.equal(measured.models, 1);
  assert.equal(measured.sceneDownloads, 2);
  assert.deepEqual(measured.sourceFallbacks, ["/assets/models/weapon.glb"]);
});

test("counts immutable AVIF textures once and flags unbundled AVIF fallbacks", () => {
  const image = { path: "/build/bazaar/stone.avif", transfer: 1500, end: 20 };
  const run = summarizeLaunch({
    revealMs: 100, submitMs: 50, allocations: [],
    resources: [image, { ...image, transfer: 0 }, { ...image, path: "/assets/bare.avif" }],
  });
  assert.equal(run.images, 1);
  assert.deepEqual(run.sourceFallbacks, ["/assets/bare.avif"]);
});

test("requires a complete desktop renderer even when a fallback would pass the cost budgets", () => {
  const profile = { reducedGraphics: false, ao: true, post: true, shadows: true };
  const start = (changes = {}) => ({ type: "info", text: "[renderer] " + JSON.stringify({ ...profile, ...changes }) });
  assert.deepEqual(rendererFailures([
    start(),
    { type: "warning", text: "THREE.WebGLRenderer: KHR_parallel_shader_compile extension not supported." },
    { type: "warning", text: "[.WebGL-0x0]GL Driver Message: GPU stall due to ReadPixels" },
    { type: "info", text: '[renderer:quality] {"pixelRatio":1,"aoPixelRatio":0.5,"composerSamples":0,"post":true}' },
  ]), []);
  for (const key of Object.keys(profile)) {
    assert.match(rendererFailures([start({ [key]: !profile[key] })])[0], /Invalid desktop benchmark/);
  }
  assert.match(rendererFailures([])[0], /Missing renderer/);
  assert.match(rendererFailures([{ type: "info", text: "[renderer] {" }])[0], /Invalid renderer/);
  for (const failure of [
    { type: "warning", text: "[renderer:recovery] HDR targets unavailable, rendering directly to canvas" },
    { type: "warning", text: "[runtime:ibl] failed to generate desert-sky PMREM" },
    { type: "error", text: "THREE.WebGLProgram: Shader Error" },
  ]) assert.deepEqual(rendererFailures([start(), failure]), [failure.text]);
});

test("records automatic adjustments and rejects even temporary reductions at fixed quality", () => {
  const full = { pixelRatio: 1, aoPixelRatio: 1, composerSamples: 4, post: true };
  const log = quality => ({ text: "[renderer:quality] " + JSON.stringify(quality) });
  assert.deepEqual(summarizeQuality([log(full)], true), { samples: [full], errors: [] });
  for (const change of [{ pixelRatio: 0.875 }, { aoPixelRatio: 0.5 }, { composerSamples: 0 }, { composerSamples: 2 }]) {
    const samples = [full, { ...full, ...change }, full];
    assert.deepEqual(summarizeQuality(samples.map(log), false), { samples, errors: [] });
    assert.match(summarizeQuality(samples.map(log), true).errors[0], /full AO and 4x MSAA/);
  }
  for (const messages of [[], [{ text: "[renderer:quality] {" }], [log({})],
    [log({ ...full, post: false })], [log({ ...full, aoPixelRatio: 0 })]]) {
    assert.ok(summarizeQuality(messages, true).errors.length);
    assert.ok(summarizeQuality(messages, false).errors.length);
  }
});

test("rejects cost regressions, silent fallbacks, incomplete and blank scenes", () => {
  assert.deepEqual(launchFailures(healthy), []);
  for (const change of [
    { transferMB: 60 }, { transferMB: 100 }, { sceneMB: 0 }, { images: 1 }, { models: 0 }, { soundRequests: 0 },
    { sourceFallbacks: ["/assets/texture.jpg"] }, { textureGiB: 2.01 }, { textureGiB: NaN },
    { drawCalls: 0 }, { drawCalls: 1051 }, { triangles: 2_800_001 }, { triangles: undefined },
    { weapon: false }, { bots: 0 }, { materials: false }, { active: false }, { webgl: false },
    { image: null }, { image: { ...healthy.image, contrast: 0 } }, { image: { ...healthy.image, edgeEnergy: 0 } },
  ]) assert.ok(launchFailures({ ...healthy, ...change }).length, Object.keys(change).join());
  const warm = { ...healthy, warm: true, transferMB: 1, sceneDownloads: 0, sceneMB: 0.006 };
  assert.deepEqual(launchFailures(warm), []);
  assert.match(launchFailures({ ...warm, sceneDownloads: 1 })[0], /downloaded again/);
  assert.match(launchFailures({ ...warm, transferMB: 8 })[0], /Transferred/);
});

test("retains stalls and gates cadence and startup independently on each device profile", () => {
  const motion = summarizeMotion([0, 16, 32, 48, 208].map(ms => ({ ms, width: 1920, height: 1080 })));
  assert.equal(motion.medianFps, 62.5);
  assert.equal(motion.p95Ms, 160);
  assert.ok(motion.averageFps < 20);
  assert.throws(() => summarizeMotion([]), /Missing/);
  const steady = { medianFps: 30, averageFps: 30, p95Ms: 35, height: 1080 };
  const fast = { medianFps: 60, averageFps: 60, p95Ms: 19, maxMs: 42 };
  const report = { motion: [steady], combat: { firstTrigger: fast, sustained: fast }, targetFps: 30,
    startup: [{ name: "warm", ms: 2500, limitMs: 5000 }] };
  assert.deepEqual(deviceFailures(report), []);
  assert.equal(deviceFailures({ ...report, targetFps: 60 }).length, 2);
  assert.equal(deviceFailures({ ...report, motion: [motion] }).length, 2);
  assert.match(deviceFailures({ ...report, startup: [{ name: "warm", ms: 5001, limitMs: 5000 }] })[0], /warm/);
});

test("requires the countdown and keeps p95, p99 and single-frame stalls distinct", () => {
  const gaps = [...Array(196).fill(25), 32, 32, 48, 110];
  const samples = [{ ms: 0, width: 2560, height: 1440 }];
  for (const gap of gaps) samples.push({ ms: samples.at(-1).ms + gap, width: 2560, height: 1440 });
  const countdown = summarizeCountdown(samples);
  assert.equal(countdown.durationMs, 5122);
  assert.equal(countdown.p95Ms, 25);
  assert.equal(countdown.p99Ms, 32);
  assert.equal(countdown.maxMs, 110);
  assert.throws(() => summarizeCountdown(samples.slice(50)), /Incomplete countdown/);
});

test("keeps automatic limits while guarding native 1080p and 1440p independently", () => {
  const native = {
    height: 1440, minWidth: 2560, maxWidth: 2560, minHeight: 1440, maxHeight: 1440,
    medianFps: 39, averageFps: 38, p95Ms: 40, maxMs: 75,
  };
  const hd = {
    height: 1080, minWidth: 1920, maxWidth: 1920, minHeight: 1080, maxHeight: 1080,
    medianFps: 60, averageFps: 58, p95Ms: 22, maxMs: 65,
  };
  const combat = { height: 1440, firstTrigger: native, sustained: native };
  const report = { profile: "fixed", targetFps: 60, startup: [], countdown: [hd, native], motion: [hd, native], combat };
  assert.deepEqual(deviceFailures(report), []);
  assert.equal(deviceFailures({ ...report, profile: "desktop" }).length, 4);
  const check = changes => deviceFailures({ ...report, ...changes })[0];
  assert.match(check({ countdown: [hd, { ...native, minHeight: 1260 }] }), /1440p countdown changed canvas/);
  assert.match(check({ motion: [{ ...hd, averageFps: 53 }, native] }), /1080p median/);
  assert.match(check({ motion: [hd, { ...native, minWidth: 2240 }] }), /1440p changed canvas/);
  assert.match(check({ motion: [hd, { ...native, medianFps: 34 }] }), /1440p median/);
  const checkCombat = changes => check({ combat: { ...combat, ...changes } });
  assert.match(checkCombat({ sustained: { ...native, p95Ms: 51 } }), /Combat p95/);
  assert.match(checkCombat({ sustained: { ...native, maxMs: 101 } }), /Combat worst/);
  assert.match(checkCombat({ firstTrigger: { ...native, maxMs: 84 } }), /First trigger/);
});

test("first trigger includes the preceding submission and a stall crossing the end of the opening window", () => {
  const samples = [0, 16, 187, 250, 460, 900, 22_000, 36_000].map((ms, i) => ({
    ms, width: 2560, height: 1440, mag: [30, 30, 29, 28, 0, 30, 29, 29][i], reloading: i === 4,
  }));
  const run = summarizeCombat({ samples, triggerMs: 20 });
  assert.equal(run.firstTrigger.frames, 4);
  assert.equal(run.firstTrigger.maxMs, 210);
  assert.equal(run.firstTrigger.averageFps, 3000 / (460 - 16));
  assert.equal(run.firstShotMs, 167);
  assert.equal(run.rounds, 31);
  assert.equal(run.reloads, 1);
  assert.equal(run.lastShotMs, 21_980);
  assert.throws(() => summarizeCombat({ samples }), /Missing frames/);
  assert.throws(() => summarizeCombat({ samples, triggerMs: 188 }), /full magazine/);
  assert.throws(() => summarizeCombat({ samples: samples.map(s => ({ ...s, mag: 30 })), triggerMs: 20 }), /first shot/);
  assert.throws(() => summarizeCombat({ samples: samples.map(s => ({ ...s, reloading: false })), triggerMs: 20 }), /0 reloads/);
  assert.throws(() => summarizeCombat({ samples: samples.slice(0, -1), triggerMs: 20 }), /Incomplete/);
  assert.throws(() => summarizeCombat({ samples: samples.filter(s => s.ms < 22_000).concat({ ms: 36_000, mag: 30 }), triggerMs: 20 }), /last shot/);
});

test("gates individual trigger and combat stalls even when sustained percentiles look healthy", () => {
  const steady = { medianFps: 60, averageFps: 59, p95Ms: 19, maxMs: 46 };
  const check = (openingMs, changes, targetFps = 60) => deviceFailures({
    motion: [], startup: [], targetFps, combat: { firstTrigger: { maxMs: openingMs }, sustained: { ...steady, ...changes } },
  });
  assert.deepEqual(check(37, {}), []);
  assert.match(check(90, { maxMs: 90 })[0], /First trigger/);
  assert.match(check(37, { maxMs: 101 })[0], /Combat worst/);
  assert.match(check(37, { averageFps: 53 })[0], /Combat median/);
  assert.match(check(37, { p95Ms: 34 })[0], /Combat p95/);
  assert.deepEqual(check(90, { maxMs: 105, medianFps: 30, averageFps: 28, p95Ms: 48 }, 30), []);
  assert.match(check(171, { maxMs: 171 }, 30)[0], /First trigger/);
});

test("device check catches a missed kill and isolated stalls in both encounter phases", () => {
  const steady = { averageFps: 60, medianFps: 60, p95Ms: 17, maxMs: 28 };
  const check = encounter => deviceFailures({
    motion: [], startup: [], targetFps: 60, combat: { firstTrigger: steady, sustained: steady },
    encounter: { kills: 2, pickup: steady, stacked: steady, ...encounter },
  });
  assert.deepEqual(check({}), []);
  assert.match(check({ kills: 0 })[0], /kill/);
  assert.match(check({ pickup: { ...steady, maxMs: 106 } })[0], /Orb pickup worst/);
  assert.match(check({ stacked: { ...steady, maxMs: 106 } })[0], /Stacked buffs worst/);
  assert.match(check({ stacked: { ...steady, averageFps: 42 } })[0], /Stacked buffs median/);
});
