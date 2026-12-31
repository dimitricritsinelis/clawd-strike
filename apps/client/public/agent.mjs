// Clawd Strike desktop SDK. This file must work on its own with Node 22 and npm.
import { execFile, fork } from "node:child_process";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const version = 3;
const season = "bazaar-fps-v5";
const tuningRevision = "bazaar-fps-v5-r1";
const validName = name => typeof name === "string" && /^[a-zA-Z0-9 ._'-]{1,15}$/.test(name) && /[a-zA-Z0-9]/.test(name);
const help = `node agent.mjs --url <origin> --session <id> [--name Scout7] [--policy ./my-agent.mjs]
  Local training by default. Only an explicit --ranked can request a ticket.
  --model NAME   Public model name for this run (up to 40 characters). Omit if unknown.
  --ranked       Request one ranked life with a --policy that exports decide. Extra attempts train locally.
  --continuous   Train locally until stopped. Omit --ranked, --attempts and --minutes.
  --headless     Play without a window. Defaults to a visible window when a display is available.
  --adaptive     Adapt spectator resolution to frame time, keeping the same simulation.
  --coach        Wait for coaching after every completed attempt.
  --attempts N   Limit completed attempts to 1–15 (default 15, or 1 with --ranked).
  --minutes N    Limit total minutes to 1–20 (default 20), including setup and coaching.
While it plays, repeat the command with --pause, --resume or --stop.
Only use an origin and a local policy you trust. Keep output/agent private.`;

function count(value, max, flag) {
  if (value === undefined) return max;
  if (!/^\d+$/.test(value) || +value < 1 || +value > max) throw Error(`Use --${flag} 1 to ${max}.`);
  return +value;
}

export function parseOptions(args) {
  const string = { type: "string" }, flag = { type: "boolean" };
  const { values: v } = parseArgs({ args, options: {
    url: string, session: string, name: string, model: string, policy: string, attempts: string, minutes: string,
    ranked: flag, continuous: flag, headless: flag, adaptive: flag, coach: flag, pause: flag, resume: flag, stop: flag, help: { ...flag, short: "h" },
  } });
  if (v.help) return v;
  const url = URL.canParse(v.url) ? new URL(v.url) : null;
  const local = url && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    || url.href !== url.origin + "/" || url.username || url.password) {
    throw Error("Use --url with the HTTPS game origin alone. HTTP is allowed on loopback.");
  }
  if (!v.session || !/^[a-zA-Z0-9_-]{1,64}$/.test(v.session)) throw Error("Use --session with 1–64 letters, digits, _ or -.");
  if (v.name !== undefined && !validName(v.name)) {
    throw Error("Use a short public callsign such as Scout7.");
  }
  // Standalone launcher. The game also applies public name moderation.
  const model = v.model?.trim().replace(/ +/g, " ");
  if (v.model !== undefined && (v.model.length > 40 || /[^A-Za-z0-9 ._+-]/.test(v.model) || !/^[A-Za-z0-9]/.test(model))) {
    throw Error("Use --model with up to 40 letters, digits, spaces or ._+- starting with a letter or digit.");
  }
  if (v.policy !== undefined && !v.policy.endsWith(".mjs")) throw Error("Use --policy with your local .mjs file.");
  const commands = ["pause", "resume", "stop"].filter(k => v[k]);
  if (commands.length > 1) throw Error("Send one command at a time.");
  if (v.continuous && (v.ranked || v.attempts !== undefined || v.minutes !== undefined)) {
    throw Error("Use --continuous only for local training without --attempts or --minutes.");
  }
  return {
    origin: url.origin, session: v.session, name: v.name?.trim(), model, command: commands[0], policy: v.policy && resolve(v.policy),
    coach: !!v.coach, headless: !!v.headless,
    ranked: !!v.ranked, continuous: !!v.continuous, adaptive: !!v.adaptive,
    limit: v.continuous ? Number.MAX_SAFE_INTEGER : count(v.attempts ?? (v.ranked ? "1" : undefined), 15, "attempts"),
    minutes: v.continuous ? null : count(v.minutes, 20, "minutes"),
  };
}

const privateFile = { mode: 0o600, flag: "wx" };
const digest = data => createHash("sha256").update(data).digest("hex");
function read(path) {
  // JSON.parse errors can include excerpts of a damaged player file.
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { throw Error("Unreadable SDK state. Check the files under output/agent."); }
}
function update(path, data) {
  replaceFile(path, JSON.stringify(data));
}
function replaceFile(path, data) {
  const temp = path + "." + randomUUID();
  writeFileSync(temp, data, privateFile);
  renameSync(temp, path);
}

// Keep installs out of the caller's project. npm verifies the same package as
// the game lockfile. This package has no dependencies and runs no install hooks.
const driverVersion = "1.58.2";
const integrity = "sha512-yZkEtftgwS8CsfYo7nm0KE8jsvm6i/PTgVtB8DL726wNf6H2IMsDuxCpJj59KDaxCtSnrWan2AeDqM7JBaultg==";
async function install(base, signal) {
  const home = join(base, "playwright-core-" + driverVersion);
  const core = join(home, "node_modules", "playwright-core");
  if (!existsSync(home)) {
    const dir = mkdtempSync(join(base, "install-"));
    try {
      console.log("Setting up the local Chrome driver…");
      const pkg = { private: true, dependencies: { "playwright-core": driverVersion } };
      update(join(dir, "package.json"), pkg);
      update(join(dir, "package-lock.json"), { lockfileVersion: 3, packages: {
        "": pkg,
        "node_modules/playwright-core": {
          version: driverVersion, integrity, resolved: `https://registry.npmjs.org/playwright-core/-/playwright-core-${driverVersion}.tgz`,
        },
      } });
      await promisify(execFile)("npm", ["ci", "--ignore-scripts", "--no-fund", "--no-audit", "--prefer-offline"], {
        cwd: dir, shell: process.platform === "win32", windowsHide: true, signal, timeout: 90_000,
      }).catch(() => { throw Error("Driver setup failed. Check Node 22, npm and registry access."); });
      if (!existsSync(home)) renameSync(dir, home);
    } finally {
      if (existsSync(dir)) rmSync(dir, { recursive: true });
    }
  }
  if (read(join(core, "package.json")).version !== driverVersion) throw Error("Unexpected Chrome driver version.");
  return core;
}

async function launch(base, headless, signal) {
  const core = await install(base, signal);
  const { chromium } = await import(pathToFileURL(join(core, "index.mjs")));
  const options = { headless, chromiumSandbox: true, timeout: 20_000, handleSIGINT: false, handleSIGTERM: false };
  signal.throwIfAborted();
  try {
    return await chromium.launch({ ...options, channel: "chrome" });
  } catch {
    signal.throwIfAborted();
    try {
      return await chromium.launch(options);
    } catch (e) {
      if (!e.message.includes("Executable doesn't exist")) throw Error("Could not launch Chrome or Chromium. Check browser access and display availability.");
    }
  }
  signal.throwIfAborted();
  console.log("Installing Chromium for this user…");
  await promisify(execFile)(process.execPath, [join(core, "cli.js"), "install", "chromium", headless ? "--only-shell" : "--no-shell"],
    { signal, timeout: 180_000, windowsHide: true }).catch(() => { throw Error("Chromium download failed. Check network access."); });
  signal.throwIfAborted();
  return chromium.launch(options).catch(() => { throw Error("Could not launch Chromium. Check local browser support."); });
}

// Only this throwaway browser is attached. No desktop input, debug listener,
// persistent Chrome profile, focus, or resize calls during a session.
async function openGame(browser, headless) {
  // Keep the headless aspect close to the initial visible window. The user
  // can still resize or minimize a visible game without viewport emulation.
  const context = await browser.newContext({
    viewport: headless ? { width: 1280, height: 720 } : null, acceptDownloads: false, serviceWorkers: "block",
  });
  if (headless) {
    const page = await context.newPage();
    return { page, monitor: gameMonitor(page) };
  }
  const cdp = await browser.newBrowserCDPSession();
  const { browserContextIds } = await cdp.send("Target.getBrowserContexts");
  if (browserContextIds.length !== 1) throw Error("Expected a new isolated Chrome context.");
  const [page] = await Promise.all([
    context.waitForEvent("page", { timeout: 15_000 }),
    cdp.send("Target.createTarget", {
      url: "about:blank", browserContextId: browserContextIds[0], background: true,
      newWindow: true, width: 1280, height: 808,
    }),
  ]);
  await cdp.detach();
  const tab = await context.newCDPSession(page);
  await tab.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const { windowId } = await tab.send("Browser.getWindowForTarget");
  return { page, monitor: gameMonitor(page, async () => {
    const { bounds } = await tab.send("Browser.getWindowBounds", { windowId });
    return bounds.windowState === "minimized";
  }) };
}

function gameMonitor(page, windowMinimized) {
  // Some Chrome builds still report a minimized page as visible.
  let previous, pending = false, lastHint = 0;
  return async function monitor(refresh = false) {
    if (pending || page.isClosed()) return;
    pending = true;
    try {
      const minimized = windowMinimized ? await windowMinimized() : true;
      // If minimized during startup, the first hint can precede game bindings.
      if (refresh || minimized || minimized !== previous || Date.now() - lastHint >= 2_000) {
        await page.evaluate(detail => window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail })), minimized);
        previous = minimized;
        lastHint = Date.now();
      }
    } catch { previous = undefined; }
    finally { pending = false; }
  };
}

// A live controller inherits navigation only. Shooting requires its own input.
const numberFields = { moveX: 1, moveZ: 1, lookYawDelta: 180, lookPitchDelta: 180 };
const buttons = ["fire", "crouch", "reload", "jump", "pursuit"];
function validAction(value) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(k =>
    Object.hasOwn(numberFields, k) ? Number.isFinite(value[k]) && Math.abs(value[k]) <= numberFields[k]
      : buttons.includes(k) && typeof value[k] === "boolean");
}
const clean = text => String(text).replace(/[a-f0-9]{64,}/gi, "[redacted]")
  .replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 160);
const validLabel = label => typeof label === "string" && label.trim() && label.length <= 64 && clean(label) === label;
const countValue = n => Number.isSafeInteger(n) && n >= 0;

function validStyle(style) {
  return style && typeof style === "object" && !Array.isArray(style)
    && Object.keys(style).length > 0 && Object.entries(style).every(([key, value]) =>
      ["aggression", "evasion", "loot", "precision", "turnRate"].includes(key)
      && Number.isFinite(value) && value >= 0 && value <= 1);
}

// A permission-restricted child per life. The controller sees ECMAScript
// values only. No parent objects, filesystem handles, imports or driver APIs.
// This is defense in depth for trusted policies, not a hostile-code sandbox.
async function controller() {
  const { createContext, SourceTextModule } = await import("node:vm");
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  process.once("message", async ({ source }) => {
    const policy = new SourceTextModule(source, { context });
    await policy.link(() => { throw Error("A policy must be self-contained."); });
    await policy.evaluate({ timeout: 1000 });
    const custom = typeof policy.namespace.decide === "function";
    if (!custom && policy.namespace.decide !== undefined) throw Error("Invalid decide export.");
    // Build the bridge in the policy's realm. The only arguments crossing
    // the realm boundary are strings. Never pass it a host callback.
    const bridge = new SourceTextModule(`
      import * as policy from "policy";
      const { decide, tactic = "Custom strategy", style } = policy;
      if (decide !== undefined && typeof decide !== "function") throw Error();
      export const setup = JSON.stringify({ tactic, style, custom: !!decide });
      export async function step(input) {
        const { observation, baseline, timing } = JSON.parse(input);
        const action = await decide(observation, baseline, timing);
        return JSON.stringify(action === undefined ? { action: null } : { action });
      }
    `, { context });
    await bridge.link(() => policy);
    await bridge.evaluate({ timeout: 1000 });
    function packet(value) {
      if (typeof value !== "string" || value.length > 1024) throw Error("Invalid policy output.");
      return JSON.parse(value);
    }
    const meta = packet(bridge.namespace.setup);
    if (meta.custom !== custom || !validLabel(meta.tactic) || (meta.style !== undefined && !validStyle(meta.style)) ||
        (!meta.custom && !meta.style)) throw Error("Invalid controller exports.");
    process.on("message", async input => {
      try {
        const { action } = packet(await bridge.namespace.step(input));
        if (action === null || validAction(action)) process.send({ action });
        else process.send({ error: true });
      } catch { process.send({ error: true }); }
    });
    process.send({ tactic: meta.tactic.trim(), style: meta.style, custom: meta.custom });
  });
}

async function policyProcess(code) {
  const child = fork(fileURLToPath(import.meta.url), ["--controller"], {
    execArgv: ["--experimental-permission", "--experimental-vm-modules", "--disable-proto=throw",
      "--no-addons", "--max-old-space-size=64"],
    env: {}, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  });
  const close = () => child.kill("SIGKILL");
  async function response(input) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const fail = () => reject(Error("Policy failed. Check tactic, style and decide exports."));
    const timer = setTimeout(() => reject(input ? new DecisionTimeout("Policy decision exceeded 250 ms.") : Error("Policy setup timed out.")),
      input ? 250 : 2_000);
    child.once("exit", fail).once("error", fail).once("message", resolve);
    try {
      // Send an already encoded frame. The child passes it straight into the
      // policy realm without a second traversal of the observation object.
      child.send(input ?? { source: code.toString("utf8") }, error => { if (error) fail(); });
      return await promise;
    } finally {
      clearTimeout(timer);
      child.off("exit", fail).off("error", fail).off("message", resolve);
    }
  }
  try {
    const { tactic, style, custom } = await response();
    if (!validLabel(tactic) || typeof custom !== "boolean" || (style !== undefined && !validStyle(style))) {
      throw Error("Invalid tactic or style.");
    }
    return {
      tactic, style, custom, close,
      async decide(observation, baseline, timing) {
        const { action } = await response(JSON.stringify({ observation, baseline, timing }));
        if (action === null) return null;
        if (!validAction(action)) throw Error("Policy error. Return valid controls or undefined.");
        return { ...baseline, ...action };
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

class DecisionTimeout extends Error {}

function readPolicy(source) {
  if (!source || !existsSync(source)) return null;
  const stat = lstatSync(source);
  if (!stat.isFile() || stat.size > 256 * 1024) throw Error("Use a regular .mjs file under 256 KiB.");
  const code = readFileSync(source);
  if (code.length > 256 * 1024) throw Error("Use a regular .mjs file under 256 KiB.");
  return { code, hash: digest(code) };
}

// Keep two batches for long-running trainers, so an external coach can read
// the previous evidence as soon as the next file starts. Bounded sessions
// retain all of their evidence and snapshots as before.
const batchSize = 32;
function rotateTraining(directory, evidence, strategies, completed) {
  if (!completed || completed % batchSize) return;
  renameSync(evidence, join(directory, "episodes.previous.jsonl"));
  renameSync(strategies, join(directory, "strategies.previous.jsonl"));
  if (completed < 2 * batchSize) return;
  for (let i = completed - 2 * batchSize + 1; i <= completed - batchSize; i++) {
    const path = join(directory, "policy-" + i + ".mjs");
    if (existsSync(path)) unlinkSync(path);
  }
}

// Project only public observations into the log. Never copy a raw page object,
// browser storage, the launch URL, or any request/response bundle.
function fields(value, keys) {
  const result = {};
  for (const k of keys.split(" ")) {
    const v = value?.[k];
    if (Number.isFinite(v) || typeof v === "boolean") result[k] = v;
    else if (typeof v === "string") result[k] = clean(v).slice(0, 80);
  }
  return result;
}
const list = (items, keys, max = 12) => Array.isArray(items) ? items.slice(-max).map(item => fields(item, keys)) : [];

const kitFields = "weapon squad rpm bodyDamage headDamage reloadS";
const profileFields = "profileId tuningRevision balanceSeason";
const resultFields = "sprintScore hunts overtime overtimeKills overtimeGoal pursuitsWon pursuitsTried cacheShots cacheWalks";
const directions = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"];
function publicPace(pace, score) {
  if (!Array.isArray(pace) || !pace.length || pace.length > 521 || !countValue(score)) return {};
  let last = 0;
  for (const split of pace) {
    if (!countValue(split) || split < last || split > score) return {};
    last = split;
  }
  return { pace: [...pace] };
}
function summary(s) {
  return {
    ...fields(s, "survivalTimeS kills headshots shotsFired shotsHit accuracy finalScore bestScore deathCause endReason " + resultFields),
    ...publicPace(s.pace, s.finalScore),
    ...(Array.isArray(s.huntResults) ? { huntResults: list(s.huntResults, "zone atS kills points", 26) } : {}),
    kit: fields(s.kit, kitFields),
  };
}
function floorPlan(map) {
  return map.slice(0, 64).map(zone => ({
    ...fields(zone, "id label lane x z"), exits: list(zone?.exits, "to x z", 8),
  }));
}

function mismatch() {
  throw Error("Public FPS contract mismatch. Copy a new prompt from the selected game.");
}

// Never forward a raw page object to a controller or its evidence. Use the
// same projection for both paths so a log cannot act as a finer sight.
function publicObservation(o, live) {
  const p = o?.perception;
  if (o?.contract !== "public-agent-v1" || o.apiVersion !== 1 || o.profile?.balanceSeason !== season
    || o.profile.profileId !== "desktop-agent" || o.profile.tuningRevision !== tuningRevision
    || typeof p?.movementBlocked !== "boolean") mismatch();
  const view = o.runtimeReady && o.gameplay?.alive ? p.view : [];
  if (!Array.isArray(view) || view.length > 64 || (o.runtimeReady && o.gameplay?.alive && !view.length)) mismatch();
  for (const row of view) {
    if (typeof row !== "string" || !row.length || row.length > 160 || row.length !== view[0].length
      || /[^ .:=+*#%@-]/.test(row)) mismatch();
  }
  const { hunt, cache, pursuit } = o.assault ?? {};
  return {
    ...(live ? {
      ...fields(o, "contract apiVersion runtimeReady mode"),
      profile: fields(o.profile, profileFields),
      kit: fields(o.kit, kitFields),
      gameplay: fields(o.gameplay, "alive gameOverVisible"),
      lastRunSummary: o.lastRunSummary ? summary(o.lastRunSummary) : null,
      sharedChampion: null,
    } : {}),
    health: Number.isFinite(o.health) ? o.health : null,
    ammo: o.ammo ? fields(o.ammo, "mag reserve reloading") : null,
    score: { ...fields(o.score, "current best lastRun scope"), ...(o.score?.lastRun === null ? { lastRun: null } : {}) },
    ...(o.assault ? { assault: {
      ...fields(o.assault, "stage remainingS enemiesAlive callRemainingS sprintScore overtimeTarget overtime overtimeKills overtimeGoal"),
      ...(o.assault.sprintScore === null ? { sprintScore: null } : {}),
      ...(cache !== undefined ? { cache: cache ? fields(cache, "zone label remainingS shootS walkS") : null } : {}),
      ...(pursuit ? { pursuit: fields(pursuit, "state remainingS remainingM leftZone") } : {}),
      ...(hunt ? { hunt: {
        ...fields(hunt, "zone label x z bearingDeg remainingS inside kills goal reward"),
        ...(hunt.next ? { next: fields(hunt.next, "zone label bearingDeg") } : {}),
      } } : {}),
    } } : {}),
    ...(o.navigation ? { navigation: {
      ...fields(o.navigation, "zone x z headingDeg"),
      ...(o.navigation.zone === null ? { zone: null } : {}),
      exits: list(o.navigation.exits, "to x z bearingDeg distance", 8),
      ...(live && Array.isArray(o.navigation.map) ? { map: floorPlan(o.navigation.map) } : {}),
    } } : {}),
    activeBuffs: list(o.activeBuffs, "name seconds shield shieldCapacity orbProgress orbGoal orbEarned"),
    feedback: o.feedback ? {
      ...fields(o.feedback, "episodeId"),
      recentEvents: list(o.feedback.recentEvents, "id type amount direction", live ? 24 : 6).map(event => {
        if (!["gunshot", "footstep", "damage-taken"].includes(event.type) || !directions.includes(event.direction)) {
          delete event.direction;
        }
        return event;
      }),
    } : null,
    perception: {
      movementBlocked: p.movementBlocked,
      view: [...view],
      ...(p.nearWall ? { nearWall: {
        left: p.nearWall.left === true, front: p.nearWall.front === true, right: p.nearWall.right === true,
      } } : {}),
    },
  };
}

function recordFor(result, life) {
  const { attempt, profile, tactic, verified, training, day, sharedChampion, standing, applied, changed, metrics, lastRunSummary: s } = result;
  if (attempt !== life.attempt || !validLabel(tactic) || typeof verified !== "boolean"
    || typeof training !== "boolean" || (training ? verified || life.banked != null : !life.ranked || result.offline)
    || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || (verified && day !== standing?.day)
    || profile?.profileId !== "desktop-agent" || profile.tuningRevision !== tuningRevision
    || profile.balanceSeason !== season || !["death", "time-up"].includes(s?.endReason)
    || ![s.finalScore, s.kills, s.headshots, s.shotsFired, s.shotsHit, applied, changed, metrics?.decisions].every(countValue)
    || (s.sprintScore != null && (!countValue(s.sprintScore) || s.sprintScore > s.finalScore))
    || (life.banked != null && s.sprintScore !== life.banked)
    || s.headshots > s.kills || s.shotsHit > s.shotsFired || changed > applied || applied > metrics.decisions
    || !Number.isFinite(s.survivalTimeS) || s.survivalTimeS < 0) {
    throw Error("Incomplete FPS result. Check the selected game and launcher version.");
  }
  function sample({ tick, observation, action }) {
    if (!countValue(tick) || (life.authored && !validAction(action))) throw Error("Invalid FPS sample.");
    // Missing or style-only policies run a demonstration. The demonstration's
    // aim and trigger must never be training labels for an external player.
    return { tick, observation: publicObservation(observation, false), ...(life.authored ? { action } : {}) };
  }
  return {
    attempt, tactic, training, day, verified, applied, changed,
    ...(result.offline === true ? { offline: true } : {}),
    ...(training && life.ranked ? { rankedUnavailable: result.rankedUnavailable === "daily_limit" ? "daily_limit" : "unavailable" } : {}),
    score: s.finalScore,
    ...(life.banked != null ? { verifiedSprint: life.banked } : {}),
    ...(attempt === 1 && Array.isArray(result.map) ? { map: floorPlan(result.map) } : {}),
    profile: fields(profile, profileFields),
    lastRunSummary: summary(s),
    metrics: {
      ...fields(metrics, "peakKillsPer10s damageTaken blockedTicks pickups decisions limitedTurns zonesVisited "
        + "longestQuietS longestBlockedS longestMissStreak maxCombo bestBurst huntMisses "
        + "observationP95Ms decisionP95Ms decisionTimeouts frameIntervals frameStalls frameP95Ms frameP99Ms graphicsLosses"),
      ...(life.authored ? life.diagnostics : {}),
    },
    sharedChampion: !training && sharedChampion ? fields(sharedChampion, "holderName score rank updatedAt") : null,
    standing: !training && standing ? {
      ...fields(standing, "rank dailyBest personalBest day sprintBest"),
      sprintRecord: standing.sprintRecord ? fields(standing.sprintRecord, "score name tag model") : null,
      top: list(standing.top, "score name tag model", 10),
      record: standing.record ? fields(standing.record, "score name tag model") : null,
    } : null,
    style: validStyle(result.style) ? result.style : life.style ?? {},
    policyHash: life.hash,
    policyError: life.error,
    // Only the game knows which actions made its deadline. Keep one ordinary
    // input frame from a demo, with no sequence of pilot controls to imitate.
    samples: Array.isArray(result.samples) ? result.samples.slice(life.authored ? -24 : -1).map(sample) : [],
  };
}

function episodeLine(run, key) {
  // Wider views can be 10 KiB before HUD and feedback. Trim oldest whole
  // frames and reserve one byte for the line ending.
  const limit = 256 * 1024 - 1;
  let line = JSON.stringify(run);
  while (Buffer.byteLength(line) > limit && run.samples.length) {
    run.samples.shift();
    line = JSON.stringify(run);
  }
  if (Buffer.byteLength(line) > limit || line.includes(key)) throw Error("Invalid evidence.");
  return line + "\n";
}

function postCommand(directory, command) {
  const status = join(directory, "status.json");
  const state = existsSync(status) ? read(status).state : "closed";
  if (state === "closed") throw Error("This session is not running.");
  if (command === "resume" && state !== "coaching") throw Error("This session is not waiting for advice.");
  if (command === "pause" && state === "coaching") return console.log("Already paused.");
  const marker = join(directory, command);
  if (!existsSync(marker)) writeFileSync(marker, "", privateFile);
  console.log(`Sent --${command}.`);
}

// A second launch under one identity would revoke its unfinished game ticket.
// Reserve the origin before opening Chrome. Reclaim a dead process's marker.
function reserve(home, session, deadlineMs) {
  const path = join(home, "active.json");
  if (existsSync(path)) {
    const active = read(path);
    let alive = false;
    if (Number.isSafeInteger(active.pid) && active.pid > 0 && active.deadlineMs > Date.now()) {
      try { process.kill(active.pid, 0); alive = true; }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    if (alive) throw Error("An agent is already playing here. Use its existing session controls.");
    unlinkSync(path);
  }
  const owner = randomUUID();
  writeFileSync(path, JSON.stringify({ owner, pid: process.pid, deadlineMs, session }), privateFile);
  return () => {
    if (existsSync(path) && read(path).owner === owner) unlinkSync(path);
  };
}

const completedReasons = ["completed", "stopped", "deadline"];

// A disposable browser never receives the long-lived SDK identity. The
// signed, one-life ticket is the only credential it needs to play.
async function issueTicket(origin, name, key, model, home) {
  // A fresh browser profile must not recheck a globally full day every life.
  // Save only the public reset deadline. Ignore temporary throttling.
  const full = join(home, "ranked-full.json");
  const now = Date.now();
  const midnight = now - now % 86_400_000 + 86_400_000;
  try {
    const cached = existsSync(full) && read(full);
    if (cached?.season === season && Number.isSafeInteger(cached.until) && cached.until > now && cached.until <= midnight) {
      return "daily_limit";
    }
  } catch { /* Only the server can grant a ticket. Ignore a damaged cache. */ }
  try {
    const response = await fetch(origin + "/api/agent", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ op: "start", key, name, model, season }), redirect: "error",
      signal: AbortSignal.timeout(4500),
    });
    if (response.status === 429 && (await response.json()).code === "daily_limit") {
      const seconds = Number(response.headers.get("retry-after"));
      if (Number.isInteger(seconds) && seconds > 0 && seconds <= 86_400) {
        try { update(full, { season, until: Math.min(midnight, now + seconds * 1000) }); }
        catch { /* Training is still available without the cache. */ }
      }
      return "daily_limit";
    }
    if (!response.ok) return "unavailable";
    const ticket = await response.json();
    if (!/^[a-f0-9]{128}$/.test(ticket?.token) || !ticket.standing || JSON.stringify(ticket).includes(key)) {
      return "unavailable";
    }
    const { token, seed, day, tag, standing } = ticket;
    return { token, seed, day, tag, standing };
  } catch { return "unavailable"; }
}

// Persist the public course, never cookies or a browser profile. Misses are
// bounded to one attempt per UTC day in a session, including while offline.
function courseLookup(origin, home) {
  const file = join(home, "course.json");
  let cachedDay, pending;
  async function load(day) {
    function course(value) {
      return value?.day === day && value.season === season && Number.isSafeInteger(value.seed)
        && value.seed > 0 && value.seed <= 0xffffffff ? { day, seed: value.seed, season } : null;
    }
    try {
      const cached = existsSync(file) && course(read(file));
      if (cached) return cached;
    } catch { /* Ignore invalid public cache entries. */ }
    try {
      const response = await fetch(origin + "/api/agent/course", {
        redirect: "error", signal: AbortSignal.timeout(3500),
      });
      if (!response.ok) return null;
      const result = course(await response.json());
      if (result) update(file, result);
      return result;
    } catch { return null; }
  }
  return () => {
    const day = new Date(Date.now()).toISOString().slice(0, 10);
    if (day !== cachedDay) {
      cachedDay = day;
      pending = load(day);
    }
    return pending;
  };
}

export async function run(options, startBrowser = launch) {
  const { origin, session, limit, coach, ranked, continuous } = options;
  const deadlineMs = continuous ? Number.MAX_SAFE_INTEGER : Date.now() + options.minutes * 60_000;
  const base = resolve("output", "agent");
  const home = join(base, digest(origin).slice(0, 24));
  const directory = join(home, "session-" + session);
  if (options.command) return postCommand(directory, options.command);
  const noDisplay = process.platform === "linux" && !process.env.DISPLAY?.trim() && !process.env.WAYLAND_DISPLAY?.trim();
  const headless = options.headless || noDisplay;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (!existsSync(join(base, ".gitignore"))) writeFileSync(join(base, ".gitignore"), "*\n", privateFile);
  const profile = join(home, "player.json");
  if (!existsSync(profile)) {
    writeFileSync(profile, JSON.stringify({
      origin, name: "Rook" + randomInt(10000), key: randomBytes(32).toString("hex"),
    }), privateFile);
  }
  const { name, key, origin: identityOrigin } = read(profile);
  if (identityOrigin !== origin || !validName(name) || !/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid local player identity.");
  const callsign = options.name ?? name;
  if (existsSync(directory)) throw Error("Session ID already used. Keep the running process or use a new ID for a new session.");
  const evidence = join(directory, "episodes.jsonl");
  const strategies = join(directory, "strategies.jsonl");
  const winners = {};
  let priorRun;
  // Track a course-specific starting point separately from a season high.
  // Never execute, or send to the page, code from old snapshots.
  const memory = join(home, "best.json");
  const daily = join(home, "daily.json");
  const training = join(home, "training.json");
  function loadBest(path, verified = true) {
    const run = existsSync(path) ? read(path) : undefined;
    if (run?.season !== season || run.verified !== verified || !countValue(run.score) || !validLabel(run.tactic)) return;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(run.day) ? run.day : undefined;
    return { day, score: run.score, tactic: run.tactic, style: validStyle(run.style) ? run.style : {},
      ...(day === new Date(Date.now()).toISOString().slice(0, 10) ? publicPace(run.pace, run.score) : {}) };
  }
  let best = loadBest(memory);
  let previous = loadBest(daily);
  let local = loadBest(training, false);
  const url = new URL(origin);
  url.search = new URLSearchParams({ autostart: "agent", name: callsign, driver: "1" });
  if (options.adaptive) url.searchParams.set("dynres", "1");
  const controller = new AbortController();
  const done = Promise.withResolvers();
  let browser, game, life, reason, startup;
  let initialized = false, completed = 0, stoppedByGame = false;
  let phase = "starting";
  function status(state) {
    phase = state;
    update(join(directory, "status.json"), {
      state, reason, session, season, origin, name: callsign, completed, continuous, coach, headless,
      limit: continuous ? null : limit, deadlineMs: continuous ? null : deadlineMs,
      ...(life?.warmup ? { warmup: true } : {}),
      ...(life?.error ? { policyError: life.error } : {}),
    });
  }
  const finish = why => {
    if (reason) return;
    reason = clean(why);
    controller.abort();
    done.resolve();
  };
  const stop = () => finish("stopped");
  const release = reserve(home, session, deadlineMs);
  const timer = continuous ? undefined : setTimeout(() => finish("deadline"), deadlineMs - Date.now());
  const pause = join(directory, "pause");
  let notifying = false;
  const poll = setInterval(() => {
    if (existsSync(join(directory, "stop"))) return stop();
    if (!initialized || reason) return;
    if (phase === "playing") void game.monitor?.();
    if (notifying || phase === "coaching" || !existsSync(pause) || game.page.url() !== url.href) return;
    // A request during recap can still pause before the next life.
    notifying = true;
    void game.page.evaluate(() => !window.dispatchEvent(new Event("clawd:agent-pause", { cancelable: true })))
      .then(queued => { if (queued && existsSync(pause)) unlinkSync(pause); })
      .catch(() => {}) // A pending marker is also consumed at the next save.
      .finally(() => { notifying = false; });
  }, 500);
  process.once("SIGINT", stop).once("SIGTERM", stop);
  const budget = continuous ? "Continuous local training" :
    `${ranked ? "One ranked request" : "Local training"} · Up to ${limit} attempts or ${options.minutes} min`;
  console.log(`Clawd Strike · ${callsign} · ${session} · ${budget}\nEvidence in ${evidence}`);
  if (!options.headless && noDisplay) console.log("No desktop display detected. Starting headless on this machine.");

  function policyFailed(error) {
    life.error = clean(error.message);
    life.policy?.close();
    life.policy = null;
    status(phase);
    console.warn(`Attempt ${life.attempt}: ${life.error} Navigation only until the next attempt. Update your policy.`);
  }

  // A single stalled decision may be a scheduling hiccup. Never wait for
  // recovery in the game loop or re-read a policy that changed mid-life.
  async function recover(active, error) {
    active.error = clean(error.message);
    active.policy.close();
    active.policy = null;
    active.diagnostics.controllerRestarts++;
    status(phase);
    console.warn(`Attempt ${active.attempt}: ${active.error} Restarting the same policy once. The game clock continues.`);
    try {
      const replacement = await policyProcess(active.code);
      if (life !== active || reason) return replacement.close();
      if (!replacement.custom) {
        replacement.close();
        throw Error("Policy lost its decide export.");
      }
      active.policy = replacement;
    } catch (e) {
      if (life === active && !reason) policyFailed(e);
    }
  }

  try {
    mkdirSync(directory, { mode: 0o700 });
    status("starting");
    browser = await startBrowser(base, headless, controller.signal);
    browser.once("disconnected", stop);
    controller.signal.throwIfAborted();
    game = await openGame(browser, headless);
    console.log(headless ? "Headless session. No game window will open."
      : "Clawd Strike opened in a separate window on this desktop. You can move, resize or minimize it while the agent plays.");
    const { page } = game;
    page.once("close", stop);
    page.once("crash", () => finish("Browser crashed."));
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame() && frame.url() !== url.href) finish("Left the game page.");
    });
    // Playwright bindings survive navigation and appear in subframes. Limit
    // every request to the selected page, main frame, origin, and launch URI.
    function expose(method, fn) {
      return page.exposeBinding(method, async (source, ...args) => {
        if (source.page !== page || source.frame !== page.mainFrame() || source.frame.url() !== url.href) {
          throw Error("Inactive game context.");
        }
        if (reason && method === "agentStop") return;
        if (reason) throw Error("Inactive game context.");
        try { return await fn(...args); }
        catch (e) {
          finish(e.message);
          throw Error("SDK request failed. Check your terminal.");
        }
      });
    }

    const course = courseLookup(origin, home);
    let issued = false;
    await expose("agentCourse", () => {
      if (!initialized || !life || phase !== "playing") throw Error("No active life.");
      return course();
    });
    await expose("agentTicket", () => {
      if (issued || !ranked || !life?.ranked || !life.policy || phase !== "playing") throw Error("No ranked admission.");
      issued = true;
      return issueTicket(origin, callsign, key, options.model, home);
    });
    await expose("agentSetup", () => {
      if (initialized) throw Error("Game session already started.");
      initialized = true;
      status("loading");
      return { version, playerKey: null, name: callsign, model: options.model, limit, deadlineMs, headless, coach,
        ranked, continuous, previous: ranked ? previous : local };
    });
    await expose("agentReady", async attempt => {
      const demo = life;
      if (phase !== "playing" || !demo?.warmup || attempt !== 1 || completed || ranked || demo.checking) return false;
      if (demo.ready) return true;
      demo.checking = true;
      try {
        const image = readPolicy(options.policy);
        if (!image) return false;
        const policy = await policyProcess(image.code);
        if (reason || life !== demo || !policy.custom) {
          policy.close();
          if (!policy.custom) throw Error("Missing decide function.");
          return false;
        }
        // Keep exactly the bytes and process we checked. A partially saved
        // edit between this reply and agentBegin must not replace them.
        demo.ready = { image, policy };
        return true;
      } catch {
        if (!reason && life === demo) {
          console.warn("Policy not ready. Check the self-contained .mjs file and its decide export. The demo will keep playing.");
        }
        return false;
      } finally { demo.checking = false; }
    });
    await expose("agentBegin", async attempt => {
      const handoff = phase === "playing" && life?.warmup && attempt === 1 && !ranked ? life.ready : undefined;
      if ((!handoff && (!["loading", "recap"].includes(phase) || life)) || attempt !== completed + 1 || completed >= limit) {
        throw Error("Unexpected FPS attempt.");
      }
      life = { attempt, ranked: ranked && attempt === 1, tick: -1, policy: handoff?.policy ?? null,
        hash: null, error: null, busy: false, diagnostics: { controllerBusy: 0, controllerRestarts: 0, controllerTimeouts: 0 } };
      const image = handoff?.image ?? readPolicy(options.policy);
      life.warmup = !ranked && attempt === 1 && !!options.policy && !image;
      if (image) {
        writeFileSync(join(directory, "policy-" + attempt + ".mjs"), image.code, privateFile);
        life.hash = image.hash;
        life.code = image.code;
        try {
          const policy = handoff?.policy ?? await policyProcess(image.code);
          if (reason) return policy.close();
          life.tactic = policy.tactic;
          life.style = policy.style;
          life.authored = policy.custom;
          if (policy.custom) life.policy = policy;
          else policy.close();
        } catch (e) {
          if (life.ranked) throw Error("Ranked policy could not load. Fix its decide export before requesting a start.");
          policyFailed(e);
        }
      }
      if (life.ranked && !life.policy) throw Error("Ranked play requires --policy with an exported decide function. Train without --ranked.");
      status("playing");
      void game.monitor?.(true);
      const tactic = life.error ? "Navigation only" : life.tactic;
      console.log(JSON.stringify({ attempt, tactic: tactic ?? "Starter", liveController: !!life.policy, warmup: life.warmup }));
      // A malformed module opts out of built-in combat just like a decision
      // timeout. A missing first policy still gets the instant demonstration.
      return { custom: !!(life.policy || life.error), tactic, style: life.style, ...(life.warmup ? { warmup: true } : {}) };
    });
    await expose("agentStarted", () => {
      if (!initialized || !life || phase !== "playing") throw Error("No prepared game.");
      clearTimeout(startup);
    });
    await expose("agentDecide", async (observation, baseline, timing) => {
      const active = life;
      if (!active?.policy || phase !== "playing") return null;
      if (active.busy) {
        active.diagnostics.controllerBusy++;
        return null;
      }
      if (!validAction(baseline) || baseline.fire !== false || baseline.pursuit === true
        || !countValue(timing?.tick) || timing.tick <= active.tick) {
        throw Error("Invalid FPS control frame.");
      }
      const view = publicObservation(observation, true);
      const { tick, minYawDelta = -180, maxYawDelta = 180 } = timing;
      if (!Number.isFinite(minYawDelta) || minYawDelta > 0 || minYawDelta < -180
        || !Number.isFinite(maxYawDelta) || maxYawDelta < 0 || maxYawDelta > 180) throw Error("Invalid turn allowance.");
      const deltaMs = (active.tick < 0 ? 1 : tick - active.tick) * (1000 / 12);
      active.tick = tick;
      active.busy = true;
      try {
        const action = await active.policy.decide(view, baseline, { attempt: active.attempt, tick, deltaMs, minYawDelta, maxYawDelta });
        if (active !== life || reason) return null;
        return action;
      } catch (e) {
        if (life === active && !reason) {
          if (e instanceof DecisionTimeout) active.diagnostics.controllerTimeouts++;
          if (e instanceof DecisionTimeout && !active.diagnostics.controllerRestarts) {
            void recover(active, e).catch(() => finish("Unable to restart the policy. Check local SDK state."));
          }
          else policyFailed(e);
        }
        return null;
      } finally { active.busy = false; }
    });
    function remember({ score, style, tactic, policyHash, attempt, lastRunSummary }, day) {
      const route = { day, score, style, tactic, season, verified: true, session, attempt, policyHash,
        ...publicPace(lastRunSummary?.pace, score) };
      if (!best || score > best.score) {
        best = route;
        update(memory, route);
      }
      if (!previous || previous.day !== day || score > previous.score
        || (score === previous.score && route.pace && !previous.pace && previous.session === session && previous.attempt === attempt)) {
        previous = route;
        update(daily, route);
      }
      return route;
    }

    // Keep private, independent winners even after a continuous run rotates
    // away the original policy. Recovery is an explicit choice by the author.
    function preserve(kind, run, score) {
      if (!life.authored || life.error || !countValue(run.applied) || !run.applied || run.offline
        || !(run.training || run.verified) || (winners[kind] && score <= winners[kind].score)) return;
      const file = "best-" + kind + ".mjs";
      const { day, attempt, tactic, verified } = run;
      replaceFile(join(directory, file), life.code);
      winners[kind] = { file, season, day, attempt, tactic, score, verified, policyHash: life.hash };
      update(join(directory, "best-policies.json"), winners);
    }

    function strategyChange(run) {
      const { day, attempt, tactic, score, training, verified, applied, changed, policyHash, policyError } = run;
      const sprintScore = run.lastRunSummary.sprintScore ?? score;
      preserve("sprint", run, sprintScore);
      preserve("total", run, score);
      const comparable = priorRun?.day === day && !run.offline && !priorRun.offline;
      const entry = {
        day, attempt, tactic, training, verified, offline: !!run.offline, authored: !!life.authored,
        policyHash, previousPolicyHash: priorRun?.policyHash ?? null, policyError, applied, changed,
        score, sprintScore,
        ...(comparable ? { scoreDelta: score - priorRun.score, sprintDelta: sprintScore - priorRun.sprintScore } : {}),
        saved: Object.keys(winners).filter(kind => winners[kind].attempt === attempt),
      };
      appendFileSync(strategies, JSON.stringify(entry) + "\n", { mode: 0o600 });
      priorRun = entry;
      return entry.saved;
    }

    // A verified sprint survives a closed window or a lost overtime result.
    // Only agentSave closes the life and consumes one attempt.
    await expose("agentSprint", data => {
      if (phase !== "playing" || !life?.ranked || life.banked != null || data?.attempt !== life.attempt
        || !countValue(data.score) || typeof data.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.day)
        || !validLabel(data.tactic)) {
        throw Error("Invalid sprint checkpoint.");
      }
      const { day, score, tactic } = data;
      const style = life.style ?? {};
      const attempt = life.attempt;
      const checkpoint = remember({ score, tactic, style, attempt, policyHash: life.hash }, day);
      life.banked = score;
      writeFileSync(join(directory, "sprint-" + attempt + ".json"), JSON.stringify(checkpoint), privateFile);
      preserve("sprint", { ...checkpoint, applied: data.applied }, score);
      console.log(JSON.stringify({ attempt, sprintScore: score, sprintVerified: true }));
    });
    await expose("agentSave", result => {
      if (phase !== "playing" || !life || life.ready || completed >= limit) throw Error("Unexpected FPS finish.");
      const run = recordFor(result, life);
      const record = episodeLine(run, key);
      if (continuous) rotateTraining(directory, evidence, strategies, completed);
      appendFileSync(evidence, record, { mode: 0o600 });
      const saved = strategyChange(run);
      const code = life.code;
      life.policy?.close();
      life = null;
      completed++;
      if (completed === 1 && callsign !== name) update(profile, { origin, name: callsign, key });
      if (run.profile.balanceSeason === season) {
        if (run.verified) remember(run, run.day);
        if (run.training && !run.offline && (!local || local.day !== run.day || run.score > local.score)) {
          const { day, score, style, tactic, policyHash, attempt } = run;
          local = { day, score, style, tactic, policyHash, attempt, season, session, verified: false,
            ...publicPace(run.lastRunSummary.pace, score) };
          if (continuous && policyHash && !run.policyError) replaceFile(join(directory, "training-best.mjs"), code);
          update(training, local);
        }
      }
      status("recap");
      const { kills, headshots, accuracy, survivalTimeS, endReason } = run.lastRunSummary;
      console.log(JSON.stringify({
        attempt: run.attempt, tactic: run.tactic, score: run.score, day: run.day, training: run.training,
        rankedUnavailable: run.rankedUnavailable, offline: run.offline,
        trainingBest: run.training && !run.offline ? local?.score : undefined,
        verified: run.verified, applied: run.applied,
        changed: run.changed, kills, headshots, accuracy, survivalTimeS, endReason, ...run.metrics,
        ...fields(run.lastRunSummary, resultFields), saved, policyError: run.policyError,
        personalBest: run.training ? undefined : run.standing?.personalBest ?? best?.score, rank: run.standing?.rank,
        dailyBest: run.standing?.dailyBest, leader: run.standing?.top[0]?.score,
        globalBest: run.standing?.record?.score ?? run.sharedChampion?.score,
      }));
      const requested = existsSync(pause);
      if (requested) unlinkSync(pause);
      return { more: completed < limit && Date.now() < deadlineMs, coach: requested || coach };
    });
    await expose("agentCoach", async () => {
      if (phase !== "recap" || completed >= limit) throw Error("Unexpected coaching request.");
      status("coaching");
      console.log(`Coaching after attempt ${completed}. Wait for advice in chat. Apply it, then repeat the command with --resume. Use --stop to end the session.`);
      const resume = join(directory, "resume");
      while (!reason && !existsSync(resume)) await delay(250);
      if (!reason) {
        unlinkSync(resume);
        status("recap");
      }
    });
    await expose("agentStop", message => {
      stoppedByGame = true;
      finish(typeof message === "string" && message ? message : "Game stopped unexpectedly.");
    });
    startup = setTimeout(() => finish("Startup timeout. Confirm the FPS SDK and callsign match the game."), 130_000);
    void page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30_000 })
      .then(response => {
        if (!response?.ok()) return finish("Game page unavailable.");
        // The site's filter is authoritative. Avoid parking in name entry for
        // the startup deadline or remembering a rejected first callsign.
        if (options.name) void page.waitForSelector('#player-name-input[data-validation-reason="blocked"]',
          { state: "visible", timeout: 15_000 }).then(() => {
          if (!initialized) finish("Callsign declined. Choose a different --name and a fresh session ID.");
        }).catch(() => {});
      })
      .catch(() => finish("Unable to load Clawd Strike. Check the selected game origin."));
    await done.promise;
  } catch (e) {
    finish(e.message || "Launch failed.");
  } finally {
    clearTimeout(startup);
    clearInterval(poll);
    clearTimeout(timer);
    process.off("SIGINT", stop).off("SIGTERM", stop);
    life?.policy?.close();
    life?.ready?.policy.close();
    if (initialized && !stoppedByGame && browser?.isConnected() && !game.page.isClosed() && game.page.url() === url.href) {
      await Promise.race([
        game.page.evaluate(() => window.dispatchEvent(new Event("clawd:agent-stop"))).catch(() => {}),
        delay(500),
      ]);
    }
    // Let the final binding deliver its reply, with time to see the last score.
    if (initialized && browser?.isConnected()) await delay(reason === "completed" && !headless ? 3_000 : 250);
    // Close the game first. Chrome can spend several seconds releasing a
    // large WebGL context after the tab has gone. Always await its cleanup.
    try {
      await game?.page.close({ runBeforeUnload: false }).catch(() => {});
      release();
      if (existsSync(directory)) status("closed");
      console.log(JSON.stringify({ stopReason: clean(reason), completed, interrupted: !!life }));
    } finally {
      await browser?.close().catch(() => {});
    }
  }
  if (!completedReasons.includes(reason)) throw Error(clean(reason));
}

if (process.send && process.argv[2] === "--controller") {
  await controller();
} else if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = parseOptions(process.argv.slice(2));
    if (options.help) console.log(help);
    else await run(options);
  } catch (e) {
    console.error(clean(e.message));
    process.exitCode = 1;
  }
}
