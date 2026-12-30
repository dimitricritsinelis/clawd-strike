import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { preview } from "vite";
import { readPngMetrics } from "./lib/imageMetrics.mjs";
import {
  combatStalls, deviceFailures, launchFailures, rendererFailures, summarizeCombat, summarizeCountdown,
  summarizeLaunch, summarizeMotion, summarizeQuality,
} from "./lib/launchPerformance.mjs";

const { values: { device, weak, fixed, dist, kit } } = parseArgs({ options: {
  device: { type: "boolean" }, weak: { type: "boolean" }, fixed: { type: "boolean", default: false },
  dist: { type: "string", default: "apps/client/dist" },
  kit: { type: "string", default: "ak47-raiders" },
} });
if ((weak || fixed) && !device) throw new Error("--weak and --fixed require perf:device");
if (weak && fixed) throw new Error("Choose either --weak or --fixed");
const root = resolve(import.meta.dirname, "../../..");
const outDir = resolve(root, dist);
await access(join(outDir, "index.html"));
const profile = fixed ? "fixed" : device ? (weak ? "weak" : "desktop") : "check";
const artifacts = join(root, "artifacts/performance");
await mkdir(artifacts, { recursive: true });
const output = await mkdtemp(join(artifacts, profile + "-"));
const save = (name, value) => writeFile(join(output, name + ".json"), JSON.stringify(value, null, 2));
const report = { profile, dist, kit, launches: [], countdown: [], motion: [], startup: [], errors: [] };

// Keep Playwright request interception off. Routing disables the HTTP cache.
// Match the deployment's cache rules, serve only the build and isolate all APIs.
const { headers } = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
const server = await preview({
  configFile: false, envDir: false, appType: "mpa", build: { outDir },
  preview: { host: "127.0.0.1", port: 0, strictPort: true },
  plugins: [{ name: "performance-preview", configurePreviewServer({ middlewares }) {
    middlewares.use((req, res, next) => {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      if (path.startsWith("/api/")) return res.writeHead(204).end();
      for (const rule of headers) {
        if (new RegExp("^" + rule.source + "$").test(path)) {
          for (const { key, value } of rule.headers) res.setHeader(key, value);
        }
      }
      next();
    });
  } }],
});
const base = `http://127.0.0.1:${server.httpServer.address().port}/`;

// An incognito memory cache can evict a large scene during the first visit.
// Each cold run owns an empty disk profile. Return in a new tab on that profile.
async function withProfile(task) {
  const graphics = device ? ["--enable-gpu", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])]
    : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
  const context = await chromium.launchPersistentContext("", {
    channel: device ? "chrome" : "chromium", headless: true, deviceScaleFactor: 1,
    args: ["--mute-audio", ...graphics],
  });
  try {
    report.browser = context.browser().version();
    await task(context);
  } finally {
    await context.close();
  }
}

function instrument(timeCountdown) {
  performance.setResourceTimingBufferSize(5000);
  const stats = window.launchStats = { allocations: [], longTasks: [] };
  stats.quality = [];
  const info = console.info;
  console.info = function (line, ...rest) {
    if (typeof line === "string" && line.startsWith("[renderer:quality] ")) {
      stats.quality.push({ ms: performance.now(), text: line });
    }
    return info.call(this, line, ...rest);
  };
  new PerformanceObserver(list => {
    for (const task of list.getEntries()) stats.longTasks.push({ startMs: task.startTime, durationMs: task.duration });
  }).observe({ type: "longtask", buffered: true });
  const gl = WebGL2RenderingContext.prototype;
  const store = gl.texStorage2D;
  gl.texStorage2D = function (...args) {
    stats.allocations.push(args);
    return store.apply(this, args);
  };
  document.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.id === "player-name-input") stats.submitMs = performance.now();
  }, true);
  // The countdown starts during the lobby fade. Observe the HUD directly so
  // even the first visible frame and the transition into play are measured.
  function sampleCountdown(hud) {
    const canvas = document.querySelector('[data-testid="game-canvas"]');
    const samples = window.countdownSamples = [];
    const sample = () => {
      const frame = window.__qa_heartbeat().renderedFrameCounter;
      if (frame !== samples.at(-1)?.frame) {
        samples.push({ frame, ms: performance.now(), width: canvas.width, height: canvas.height });
        if (hud.style.display === "none") {
          window.countdownDone = true;
          return;
        }
      }
      requestAnimationFrame(sample);
    };
    sample();
  }
  const observer = new MutationObserver(() => {
    if (timeCountdown && !window.countdownSamples) {
      const hud = document.querySelector(".hud-countdown");
      if (hud?.style.display === "flex") sampleCountdown(hud);
    }
    if (document.querySelector("#overlay")?.style.display === "none") {
      stats.revealMs ??= performance.now();
      // With reduced motion the lobby can disappear before the first frame.
      if (!timeCountdown || window.countdownSamples) observer.disconnect();
    }
  });
  observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["style"] });
}

function snapshot() {
  const state = JSON.parse(window.render_game_to_text());
  const { floor, wall, props } = state.assets;
  const canvas = document.querySelector('[data-testid="game-canvas"]');
  const gl = canvas.getContext("webgl2");
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const entries = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")];
  return {
    ...window.launchStats,
    resources: entries.filter(r => r.name.startsWith(location.origin + "/")).map(r => ({
      path: new URL(r.name).pathname, transfer: r.transferSize, end: r.responseEnd,
    })).filter(r => !r.path.startsWith("/api/")),
    scene: {
      renderer: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
      webgl: state.render.webgl && !gl.isContextLost() && state.boot.hiddenWarmupRenderDone,
      active: state.gameplay.active && !state.agent.enabled && canvas.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      materials: floor.activeMode === "pbr" && wall.activeMode === "pbr" && props.modelCount > 0,
      kit: state.kit && state.kit.weapon + "-" + state.kit.squad,
      weapon: state.weapon.loaded && state.weapon.visible,
      bots: state.bots.aliveCount,
      warnings: state.render.warnings,
      drawCalls: state.perf.drawCalls, triangles: state.perf.triangles,
    },
  };
}

async function launch(context, name, { height = device ? 1080 : 360, warm = false, play } = {}) {
  const page = await context.newPage();
  const errors = [];
  const audio = [];
  const diagnostics = [];
  let sceneRequested = false;
  const width = height * 16 / 9;
  const locked = fixed || name === "fixed";
  const timeCountdown = device && play === "motion";
  const path = request => new URL(request.url()).pathname;
  page.setDefaultTimeout(30_000);
  page.on("console", message => {
    if (["error", "warning"].includes(message.type()) || /^\[(renderer|runtime)/.test(message.text())) {
      diagnostics.push({ type: message.type(), text: message.text().slice(0, 500) });
    }
  });
  page.on("request", request => {
    if (/^\/(?:assets|build)\/audio\//.test(path(request))) audio.push(request);
    if (path(request).startsWith("/build/bazaar/")) sceneRequested = true;
  });
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400 && !path(response).startsWith("/api/")) errors.push(`${response.status()} ${path(response)}`);
  });
  page.on("requestfailed", request => {
    const failure = request.failure().errorText;
    // Chrome cancels a partial media read when starting a new range.
    if (/^\/(?:loading-screen\/assets\/loading-ambient|build\/loading-ambient-[\w-]+)\.ogg$/.test(path(request))
      && failure === "net::ERR_ABORTED") return;
    if (!path(request).startsWith("/api/")) errors.push(`${failure} ${path(request)}`);
  });
  try {
    await page.setViewportSize({ width, height });
    if (device) {
      const session = await context.newCDPSession(page);
      await session.send("Network.enable");
      await session.send("Network.emulateNetworkConditions", {
        offline: false, latency: 30, downloadThroughput: 100e6 / 8, uploadThroughput: 10e6 / 8,
      });
    }
    await page.addInitScript(instrument, timeCountdown);
    await page.goto(base + "?bootGate=1&seed=412805685&god=1&audio=1&kit=" + encodeURIComponent(kit) + (locked ? "&dynres=0" : ""), { waitUntil: "domcontentloaded" });
    if (name === "menu") {
      // No click, keyboard event or focus gesture should be needed to warm
      // the world. Leave time for the same five-second submission below.
      await page.waitForFunction(() => performance.now() >= 3500);
      if (!sceneRequested) errors.push("No scene download before the first lobby interaction");
      const preloads = await page.locator('link[rel="modulepreload"]').evaluateAll(links => links.map(link => link.href));
      for (const chunk of ["bootstrap", "three"]) {
        if (!preloads.some(url => url.includes("/build/" + chunk + "-"))) errors.push("Missing startup preload: " + chunk);
      }
    }
    await page.getByRole("button", { name: "Human", exact: true }).click();
    const input = page.locator("#player-name-input");
    await input.fill("Probe");
    if (name === "menu") await page.waitForFunction(() => performance.now() >= 5000);
    await input.press("Enter");
    await page.waitForFunction(() => window.launchStats.revealMs && window.__qa_heartbeat?.().renderedFrameCounter > 0,
      null, { timeout: 125_000 });
    await page.getByTestId("game-canvas").click({ force: true });
    if (timeCountdown) {
      // A screenshot forces a GPU readback. Keep it and state serialization
      // outside both the countdown and movement windows.
      await page.waitForFunction(() => window.countdownDone, null, { timeout: 15_000 });
      const countdown = await page.evaluate(() => window.countdownSamples);
      await save("countdown-" + height, countdown);
      report.countdown.push({ height, ...summarizeCountdown(countdown) });
    }
    // Sample a portion of the world away from the countdown, HUD and rifle.
    const crop = join(output, name + ".png");
    await page.screenshot({ path: crop, clip: { x: width * 0.08, y: height * 0.23, width: width * 0.32, height: height * 0.45 } });
    // Chrome may have emitted networkidle while the menu was still visible.
    // Include the actual game audio fetched after the first click.
    await page.waitForFunction(() => performance.getEntriesByType("resource").some(r => r.name.includes("/assets/audio/")));
    await Promise.all(audio.map(async request => (await request.response())?.finished()));
    const data = await page.evaluate(snapshot);
    await save(name, data);
    const result = { name, warm, height, locked, ...summarizeLaunch(data), ...data.scene, image: await readPngMetrics(crop) };
    if (result.kit !== kit) errors.push("Expected " + kit + ", loaded " + result.kit);
    report.launches.push(result);
    console.log(`${name}  ${result.transferMB.toFixed(2)} MB  ${result.textureGiB.toFixed(2)} GiB  ${result.drawCalls} draws  ${Math.round(result.revealMs)} ms`);
    errors.push(...result.warnings, ...launchFailures(result));
    if (device && (!result.renderer || /swiftshader|llvmpipe|softpipe|software|basic render/i.test(result.renderer))) {
      throw new Error("Hardware Chrome required");
    }
    if (play === "encounter") await measureEncounter(page);
    else if (device && play) await measureMotion(page, height, play === "combat");
    if (name === "fixed") await captureViews(page);
    if (device) {
      const quality = summarizeQuality(diagnostics, fixed);
      result.quality = quality.samples;
      errors.push(...quality.errors);
    }
  } catch (error) {
    await page.screenshot({ path: join(output, name + "-error.png"), timeout: 5000 }).catch(() => {});
    throw error;
  } finally {
    errors.push(...rendererFailures(diagnostics));
    await save(name + "-log", diagnostics.map(entry => entry.text));
    report.errors.push(...errors.map(message => name + ": " + message));
    await page.close();
  }
}

async function measureMotion(page, height, combat) {
  // Play the real wave after the countdown. Count rendered submissions only.
  // The simulation clock clamps long frames and the HUD smooths them.
  // A full scene dump can cost hundreds of milliseconds. Don't repeatedly
  // block the countdown that measures device speed. Still verify a live wave.
  await page.waitForFunction(() => document.querySelector(".hud-countdown")?.style.display === "none"
    && JSON.parse(window.render_game_to_text()).bots.waveElapsedS > 0,
    null, { polling: 250, timeout: 15000 });
  await page.evaluate(combat => {
    const canvas = document.querySelector('[data-testid="game-canvas"]');
    const hud = document.querySelector(".hud-ammo");
    const magazine = hud.querySelector(".hud-readout > :first-child");
    if (combat) document.addEventListener("mousedown", () => {
      window.triggerMs = performance.now();
    }, { capture: true, once: true });
    const samples = window.motionSamples = [];
    const sample = () => {
      const frame = window.__qa_heartbeat().renderedFrameCounter;
      if (frame !== samples.at(-1)?.frame) {
        const entry = { frame, ms: performance.now(), width: canvas.width, height: canvas.height };
        if (combat) {
          entry.mag = Number(magazine.textContent);
          entry.reloading = hud.classList.contains("reloading");
        }
        samples.push(entry);
      }
      window.motionRequest = requestAnimationFrame(sample);
    };
    // Start on a real submission before pressing the trigger. Starting the
    // clock on the first frame after input would discard the very first gap.
    return new Promise(resolve => requestAnimationFrame(() => { sample(); resolve(); }));
  }, combat);
  // Revisit the same streets as recoil and obstacles change the walking path.
  const street = { x: 49.5, y: 0, z: 55.8, yawDeg: 180, pitchDeg: -8 };
  const poses = {
    8: street, 14: { ...street, yawDeg: 270, pitchDeg: -5 },
    20: street, 26: { ...street, z: 52.9, yawDeg: 135, pitchDeg: 4 }, 32: street,
  };
  const positions = [];
  for (let second = 0; second < (combat ? 36 : 8); second++) {
    if (poses[second]) await page.evaluate(pose => window.__debug_set_player_pose(pose), poses[second]);
    const key = ["w", "d", "s", "a"][second % 4];
    await page.keyboard.down(key);
    if (combat && second % 4 === 0) await page.mouse.down();
    if (combat && second % 4 === 2) await page.mouse.up();
    await page.waitForTimeout(1000);
    await page.keyboard.up(key);
    positions.push(await page.evaluate(() => window.__qa_route_state().player.pos));
  }
  const data = await page.evaluate(() => {
    cancelAnimationFrame(window.motionRequest);
    return {
      samples: window.motionSamples, triggerMs: window.triggerMs, longTasks: window.launchStats.longTasks,
      quality: window.launchStats.quality,
      bots: JSON.parse(window.render_game_to_text()).bots.aliveCount,
    };
  });
  await save((combat ? "combat-" : "motion-") + height, { positions, ...data });
  const meters = positions.slice(1).reduce((sum, p, i) =>
    poses[i + 1] ? sum : sum + Math.hypot(p.x - positions[i].x, p.z - positions[i].z), 0);
  if (meters < 5 || (!combat && data.bots !== 10)) throw new Error(`Invalid movement sample (${meters} m, ${data.bots} bots)`);
  const movement = { height, meters, bots: data.bots };
  if (combat) report.combat = { ...movement, ...summarizeCombat(data), stalls: combatStalls(data) };
  else report.motion.push({ ...movement, ...summarizeMotion(data.samples) });
}

// Use a fresh wave so the first real pickup and the first kill are both
// measured. Serializing the scene during this window can itself stall Chrome.
async function measureEncounter(page) {
  await page.waitForFunction(() => document.querySelector(".hud-countdown")?.style.display === "none");
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="game-canvas"]');
    const samples = window.encounterSamples = [];
    function sample() {
      const frame = window.__qa_heartbeat().renderedFrameCounter;
      if (frame !== samples.at(-1)?.frame) {
        samples.push({ frame, ms: performance.now(), width: canvas.width, height: canvas.height });
      }
      window.encounterRequest = requestAnimationFrame(sample);
    }
    sample();
    window.__debug_set_player_pose({ x: 49.5, y: 0, z: 55.8, yawDeg: 180, pitchDeg: -8 });
    window.__debug_set_buff_orbs({ count: 1 });
  });
  await page.keyboard.down("w");
  await page.waitForFunction(() => document.querySelector(".hud-buff-notices")?.textContent.includes("Adrenaline Rush"),
    null, { timeout: 3000 });
  await page.keyboard.up("w");
  await page.waitForTimeout(450);
  const triggerMs = await page.evaluate(() => {
    const start = performance.now();
    for (const type of ["aimbot", "explosive_rounds", "chain_lightning", "unlimited_ammo"]) {
      const result = window.__debug_set_buff_vignette({ type, exclusive: false });
      if (!result.buffs.includes(type)) throw new Error("Missing buff " + type);
    }
    return start;
  });
  // Release between shots to reacquire Aimbot. Revisit the seeded Raider
  // spawn lanes while the actual simulation and hit tests keep running.
  for (const [x, z] of [[49.5, 57.3], [45.3, 69.7], [43.6, 74.4], [36.4, 76.5], [19.6, 76.5]]) {
    await page.evaluate(({ x, z }) => window.__debug_set_player_pose({ x, y: 0, z, yawDeg: 180, pitchDeg: -8 }), { x, z });
    await page.waitForTimeout(170);
    for (let shot = 0; shot < 3; shot++) {
      await page.mouse.down();
      await page.waitForTimeout(50);
      await page.mouse.up();
      await page.waitForTimeout(150);
    }
  }
  const encounter = await page.evaluate(() => {
    cancelAnimationFrame(window.encounterRequest);
    return {
      samples: window.encounterSamples, kills: Number(document.querySelector(".hud-counts span").textContent),
      longTasks: window.launchStats.longTasks, quality: window.launchStats.quality,
    };
  });
  const { samples, kills } = encounter;
  await save("encounter", { ...encounter, triggerMs });
  const start = samples.findLastIndex(s => s.ms < triggerMs);
  if (start < 1 || samples.at(-1).ms < triggerMs + 3500) throw new Error("Incomplete buff encounter");
  report.encounter = {
    stalls: combatStalls({ ...encounter, triggerMs }),
    kills, pickup: summarizeMotion(samples.slice(0, start + 1)),
    stacked: summarizeMotion(samples.slice(start)),
  };
  console.table({ pickup: report.encounter.pickup, stacked: report.encounter.stacked });
}

async function captureViews(page) {
  // Same camera poses and full resolution on both builds. Hide DOM-only HUD
  // elements so that countdown, player name and scores don't cover the art.
  await page.addStyleTag({ content: '#runtime-root > :not(canvas) { visibility: hidden !important; }' });
  for (const [id, x, z, yawDeg, pitchDeg] of [
    ["street", 49.5, 55.8, 180, -8], ["paving", 49.3, 57.7, 180, -15], ["facade", 49.5, 55.8, 270, -5],
  ]) {
    const frame = await page.evaluate(pose => {
      window.__debug_set_player_pose(pose);
      return window.__qa_heartbeat().renderedFrameCounter;
    }, { x, y: 0, z, yawDeg, pitchDeg });
    await page.waitForFunction(n => window.__qa_heartbeat().renderedFrameCounter >= n + 3, frame);
    await page.screenshot({ path: join(output, "fixed-" + id + ".png") });
  }
}

async function run() {
  await withProfile(async context => {
    await launch(context, "cold");
    await launch(context, "warm", { warm: true, play: "motion" });
  });
  if (!device) return;
  await withProfile(async context => {
    await launch(context, "menu");
    await launch(context, "1440p", { height: 1440, warm: true, play: "motion" });
    await launch(context, "fixed", { warm: true });
    await launch(context, "combat", { height: 1440, warm: true, play: "combat" });
    await launch(context, "encounter", { warm: true, play: "encounter" });
  });
  const [cold, warm, menu] = report.launches;
  report.targetFps = weak ? 30 : 60;
  report.startup = [
    { name: "cold", ms: cold.revealMs, targetMs: 10000, limitMs: 15000 },
    // A blocked main thread can delay Enter. Charge that stall to the launch.
    { name: "after 5s in menu", ms: menu.revealMs - 5000, targetMs: 5000, limitMs: 8000 },
    { name: "warm", ms: warm.revealMs, targetMs: 3000, limitMs: 5000 },
  ];
  console.table(report.startup);
  console.table(report.countdown);
  console.table(report.motion);
  console.table({ firstTrigger: report.combat.firstTrigger, sustained: report.combat.sustained });
  report.errors.push(...deviceFailures(report));
}

console.log("Performance evidence:", output);
try {
  await run();
} catch (error) {
  report.errors.push(error.stack);
} finally {
  await server.close();
  await save("report", report);
}
if (report.errors.length) {
  console.error(report.errors.join("\n"));
  process.exitCode = 1;
}
