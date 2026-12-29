// Built desktop Human launch, seed 412805685, DPR 1. Changes to these limits
// require matched before/after reports and a visual review (docs/development.md).
const budgets = {
  coldMB: 60,
  warmMB: 8,
  textureGiB: 2,
  drawCalls: 1_050,
  triangles: 2_800_000,
};

// Sum actual RG8, RGBA8 and sRGB8_ALPHA8 storage requests, including every mip.
// This measures upload pressure, not driver residency or total VRAM.
export function textureBytes(allocations) {
  let bytes = 0;
  for (const [target, levels, format, width, height] of allocations) {
    if (format !== 0x8058 && format !== 0x8c43 && format !== 0x822b) continue;
    const channels = format === 0x822b ? 2 : 4;
    const faces = target === 0x8513 ? 6 : 1;
    for (let mip = 0; mip < levels; mip++) {
      bytes += faces * Math.max(1, width >> mip) * Math.max(1, height >> mip) * channels;
    }
  }
  return bytes;
}

export function summarizeLaunch({ resources, allocations, revealMs, submitMs }) {
  const total = rows => rows.reduce((sum, row) => sum + row.transfer, 0) / 1e6;
  const scene = resources.filter(row => row.path.startsWith("/build/bazaar/"));
  return {
    revealMs, submitMs, waitMs: revealMs - submitMs,
    revealMB: total(resources.filter(row => row.end <= revealMs)),
    transferMB: total(resources),
    sceneMB: total(scene),
    // Resource Timing charges 300 bytes for a header-only revalidation.
    sceneDownloads: scene.filter(row => row.transfer > 300).length,
    soundRequests: resources.filter(row => /^\/(?:assets|build)\/audio\//.test(row.path)).length,
    models: new Set(scene.filter(row => row.path.endsWith(".bin")).map(row => row.path)).size,
    images: new Set(scene.filter(row => /\.(jpg|png|webp|avif)$/.test(row.path)).map(row => row.path)).size,
    sourceFallbacks: resources.filter(row => /^\/assets\/.*\.(glb|gltf|bin|jpg|png|webp|avif)$/.test(row.path)).map(row => row.path),
    textureGiB: textureBytes(allocations) / 2 ** 30,
  };
}

// A recovery can keep the canvas playable while removing expensive passes.
// Check the initial profile and keep watching for failures during movement.
export function rendererFailures(messages) {
  const errors = [];
  let started = false;
  for (const { type, text } of messages) {
    if (type === "error" || (type === "warning" && /^\[(renderer|runtime)[:\]]/.test(text))) {
      errors.push(text);
    }
    if (!text.startsWith("[renderer] ")) continue;
    started = true;
    try {
      const profile = JSON.parse(text.slice("[renderer] ".length));
      if (profile.reducedGraphics !== false || !profile.ao || !profile.post || !profile.shadows) {
        errors.push("Invalid desktop benchmark. Full HDR rendering with AO, grading and shadows required. " + text);
      }
    } catch {
      errors.push("Invalid renderer profile: " + text);
    }
  }
  if (!started) errors.push("Missing renderer profile");
  return errors;
}

// A native canvas alone doesn't prove the renderer kept full AO and 4x MSAA.
// Retain every transition, including a temporary reduction followed by recovery.
export function summarizeQuality(messages, fixed) {
  const samples = [];
  const errors = [];
  const prefix = "[renderer:quality] ";
  for (const { text } of messages) {
    if (!text.startsWith(prefix)) continue;
    try {
      const quality = JSON.parse(text.slice(prefix.length));
      const { pixelRatio, aoPixelRatio, composerSamples, post } = quality;
      if (!(pixelRatio > 0 && aoPixelRatio > 0 && composerSamples >= 0 && post === true)) {
        errors.push("Invalid renderer quality: " + text);
      } else if (fixed && (pixelRatio !== 1 || aoPixelRatio !== 1 || composerSamples !== 4)) {
        errors.push("Expected native resolution, full AO and 4x MSAA: " + text);
      }
      samples.push(quality);
    } catch {
      errors.push("Invalid renderer quality: " + text);
    }
  }
  if (!samples.length) errors.push("Missing renderer quality");
  return { samples, errors };
}

export function launchFailures(run) {
  const { warm, transferMB, sceneMB, textureGiB, drawCalls, triangles, image } = run;
  const errors = [];
  const limit = warm ? budgets.warmMB : budgets.coldMB;
  if (!(transferMB > 0 && transferMB < limit)) errors.push(`Transferred ${transferMB} MB, expected under ${limit} MB`);
  if (warm && run.sceneDownloads > 0) errors.push(`Immutable scene downloaded again (${sceneMB} MB)`);
  if (!warm && !(sceneMB > 0)) errors.push("Missing cold scene transfer");
  if (!(run.models >= 50 && run.images >= 190 && run.soundRequests > 0)) errors.push("Incomplete scene or missing game audio");
  if (run.sourceFallbacks.length) errors.push("Unpacked source requested: " + run.sourceFallbacks.join(", "));
  if (!(textureGiB > 0 && textureGiB <= budgets.textureGiB)) errors.push(`Texture allocation ${textureGiB} GiB outside (0, ${budgets.textureGiB}]`);
  if (!(drawCalls > 0 && drawCalls <= budgets.drawCalls)) errors.push(`Draws ${drawCalls} outside (0, ${budgets.drawCalls}]`);
  if (!(triangles > 0 && triangles <= budgets.triangles)) errors.push(`Triangles ${triangles} outside (0, ${budgets.triangles}]`);
  if (!(image?.contrast > 0.055 && image.edgeEnergy > 0.003 && image.meanSaturation > 0.08)) errors.push("Empty or degraded scene");
  if (!(run.webgl && run.weapon && run.bots === 10 && run.materials && run.active)) errors.push("Incomplete Human game");
  return errors;
}

export function summarizeMotion(samples) {
  if (samples.length < 2) throw new Error("Missing submitted frames");
  const gaps = samples.slice(1).map((sample, i) => sample.ms - samples[i].ms).sort((a, b) => a - b);
  if (!gaps.every(ms => ms > 0)) throw new Error("Invalid frame timestamps");
  const percentile = p => gaps[Math.ceil(p * gaps.length) - 1];
  return {
    frames: samples.length,
    averageFps: gaps.length * 1000 / (samples.at(-1).ms - samples[0].ms),
    medianFps: 1000 / percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    maxMs: gaps.at(-1),
    minWidth: Math.min(...samples.map(s => s.width)),
    maxWidth: Math.max(...samples.map(s => s.width)),
    minHeight: Math.min(...samples.map(s => s.height)),
    maxHeight: Math.max(...samples.map(s => s.height)),
  };
}

export function summarizeCountdown(samples) {
  const cadence = summarizeMotion(samples);
  const durationMs = samples.at(-1).ms - samples[0].ms;
  // Simulation steps are clamped at 100 ms. Allow the two boundary frames.
  if (durationMs < 4800) throw new Error(`Incomplete countdown (${durationMs} ms)`);
  return { durationMs, ...cadence };
}

// Join the browser's timelines only after sampling. A nearby quality change
// or a long task is evidence to investigate, not proof of what caused a gap.
export function combatStalls({ samples, triggerMs, longTasks = [], quality = [] }) {
  const stalls = [];
  for (let i = 1; i < samples.length; i++) {
    const start = samples[i - 1], end = samples[i];
    const gapMs = end.ms - start.ms;
    if (gapMs < 50) continue;
    const overlapping = longTasks.filter(t => t.startMs < end.ms && t.startMs + t.durationMs > start.ms);
    stalls.push({
      startMs: start.ms, endMs: end.ms, gapMs, sinceTriggerMs: start.ms - triggerMs,
      sizeChanged: start.width !== end.width || start.height !== end.height,
      roundsSpent: Math.max(0, (start.mag ?? 0) - (end.mag ?? 0)),
      reloading: Boolean(start.reloading || end.reloading),
      mainThreadOverlapMs: overlapping.reduce((total, task) =>
        total + Math.min(end.ms, task.startMs + task.durationMs) - Math.max(start.ms, task.startMs), 0),
      qualityChanges: quality.filter(q => q.ms > start.ms && q.ms <= end.ms),
    });
  }
  return stalls;
}

export function summarizeCombat({ samples, triggerMs }) {
  // Keep whole gaps overlapping the opening window, including stalls that
  // cross either boundary. The same page clock timestamps input and frames.
  const start = samples.findLastIndex(s => s.ms <= triggerMs);
  const end = samples.findIndex(s => s.ms >= triggerMs + 250);
  if (start < 0 || end <= start) throw new Error("Missing frames around first trigger");
  const opening = samples.slice(start, end + 1);
  const shot = opening.find(s => s.mag < 30);
  if (opening[0].mag !== 30 || !shot) throw new Error("Missing first shot from a full magazine");
  let rounds = 0;
  let reloads = 0;
  let lastShotMs = 0;
  for (let i = 1; i < samples.length; i++) {
    const spent = samples[i - 1].mag - samples[i].mag;
    if (spent > 0) {
      rounds += spent;
      lastShotMs = samples[i].ms - triggerMs;
    }
    if (spent < 0 && samples[i - 1].reloading) reloads++;
  }
  const durationMs = samples.at(-1).ms - triggerMs;
  if (durationMs < 30_000 || lastShotMs < 20_000 || reloads < 1) {
    throw new Error(`Incomplete combat (${durationMs} ms, last shot ${lastShotMs} ms, ${reloads} reloads)`);
  }
  return { rounds, reloads, firstShotMs: shot.ms - triggerMs, lastShotMs, durationMs,
    firstTrigger: summarizeMotion(opening), sustained: summarizeMotion(samples) };
}

export function deviceFailures({ profile, countdown = [], motion, combat, encounter, targetFps, startup }) {
  const errors = [];
  const fixed = profile === "fixed";
  for (const { name, ms, limitMs } of startup) {
    if (!(ms > 0 && ms <= limitMs)) errors.push(`${name} ${ms} ms outside (0, ${limitMs}]`);
  }
  function checkCadence(label, height, run) {
    const { medianFps, averageFps, p95Ms, minWidth, maxWidth, minHeight, maxHeight } = run;
    if (fixed && (minWidth !== height * 16 / 9 || maxWidth !== minWidth || minHeight !== height || maxHeight !== height)) {
      errors.push(`${label} changed canvas size, expected ${height * 16 / 9} × ${height}`);
    }
    // The reference GPU produced ~39 FPS at locked 1440p. Keep 60 as
    // the goal without letting the old cost hide behind automatic scaling.
    const locked1440 = fixed && height === 1440;
    const minimum = locked1440 ? 35 : targetFps * 0.90;
    const p95Limit = locked1440 ? 50 : 2000 / targetFps;
    if (!(medianFps >= minimum && averageFps >= minimum)) errors.push(`${label} median or average below ${minimum} FPS`);
    if (!(p95Ms > 0 && p95Ms <= p95Limit)) errors.push(`${label} p95 exceeds ${p95Limit} ms`);
  }
  // Automatic quality can adapt during the countdown.
  // Only apply the steady-state cadence floor here when quality is locked.
  if (fixed) {
    for (const run of countdown) checkCadence(`${run.height}p countdown`, run.height, run);
  }
  for (const run of motion) checkCadence(`${run.height}p`, run.height, run);
  checkCadence("Combat", combat.height, combat.sustained);
  if (encounter) {
    if (!(encounter.kills > 0)) errors.push("Buff encounter did not register a kill");
    for (const [label, run] of [["Orb pickup", encounter.pickup], ["Stacked buffs", encounter.stacked]]) {
      checkCadence(label, 1080, run);
      if (!(run.maxMs > 0 && run.maxMs <= 6000 / targetFps)) errors.push(`${label} worst gap ${run.maxMs} ms exceeds six frames`);
    }
  }
  // A one-off shader stall can be invisible even at p99 over 36 seconds.
  for (const [label, run, frames] of [["First trigger", combat.firstTrigger, 5], ["Combat", combat.sustained, 6]]) {
    if (!(run.maxMs > 0 && run.maxMs <= frames * 1000 / targetFps)) {
      errors.push(`${label} worst gap ${run.maxMs} ms exceeds ${frames} frames at ${targetFps} FPS`);
    }
  }
  return errors;
}
