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

const version = 1;
const season = "bazaar-fps-v2";
const validName = name => typeof name === "string" && /^[a-zA-Z0-9 ._'-]{1,15}$/.test(name) && /[a-zA-Z0-9]/.test(name);
const help = `node agent.mjs --url <origin> --session <id> [--name Scout7] [--policy ./my-agent.mjs]
  --headless     Play without a window. Automatic on Linux without a display.
  --coach        Wait for coaching after every completed attempt.
  --attempts N   Limit completed attempts to 1–15 (default 15).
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
    url: string, session: string, name: string, policy: string, attempts: string, minutes: string,
    headless: flag, coach: flag, pause: flag, resume: flag, stop: flag, help: { ...flag, short: "h" },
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
  if (v.policy !== undefined && !v.policy.endsWith(".mjs")) throw Error("Use --policy with your local .mjs file.");
  const commands = ["pause", "resume", "stop"].filter(k => v[k]);
  if (commands.length > 1) throw Error("Send one command at a time.");
  return {
    origin: url.origin, session: v.session, name: v.name?.trim(), command: commands[0], policy: v.policy && resolve(v.policy),
    coach: !!v.coach, headless: v.headless ?? (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY),
    limit: count(v.attempts, 15, "attempts"), minutes: count(v.minutes, 20, "minutes"),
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
  const temp = path + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(data), privateFile);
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
      if (!e.message.includes("Executable doesn't exist")) throw Error("Could not launch Chrome or Chromium. Try --headless without a display.");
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
  if (headless) return { page: await context.newPage() };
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
  // Some Chrome builds still report a minimized page as visible.
  let previous, pending = false;
  async function monitor(refresh = false) {
    if (pending || page.isClosed()) return;
    pending = true;
    try {
      const { bounds } = await tab.send("Browser.getWindowBounds", { windowId });
      const minimized = bounds.windowState === "minimized";
      // If minimized during startup, the first hint can precede game bindings.
      if (refresh || minimized || minimized !== previous) {
        await page.evaluate(detail => window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail })), minimized);
        previous = minimized;
      }
    } catch { previous = undefined; }
    finally { pending = false; }
  }
  return { page, monitor };
}

// The user's local policy can replace any combination of the pilot's public
// controls. A bad edit must never leave movement or firing stuck on a retry.
const numberFields = { moveX: 1, moveZ: 1, lookYawDelta: 180, lookPitchDelta: 180 };
const buttons = ["fire", "crouch", "reload", "jump"];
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

// A fresh process for each life prevents policy globals leaking between runs.
// Only load explicit, trusted local code. Node permissions are not a sandbox.
async function controller(path) {
  const { decide, tactic = "Custom strategy", style } = await import(pathToFileURL(path));
  if (!validLabel(tactic) || (style !== undefined && !validStyle(style))
      || (decide !== undefined && typeof decide !== "function")
      || (decide === undefined && !style)) throw Error("Invalid controller exports.");
  process.on("message", async ({ observation, baseline, timing }) => {
    try {
      const action = await decide(observation, baseline, timing);
      if (action === undefined) process.send({ action: null });
      else if (validAction(action)) process.send({ action });
      else process.send({ error: true });
    } catch { process.send({ error: true }); }
  });
  process.send({ tactic: tactic.trim(), style, custom: !!decide });
}

async function policyProcess(path) {
  const child = fork(fileURLToPath(import.meta.url), ["--controller", path], {
    execArgv: ["--experimental-permission", "--allow-fs-read=" + path, "--max-old-space-size=64"],
    env: {}, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  });
  const close = () => child.kill("SIGKILL");
  async function response(input) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const fail = () => reject(Error("Policy failed. Check tactic, style and decide exports."));
    const timer = setTimeout(() => reject(Error(input ? "Policy decision exceeded 250 ms." : "Policy setup timed out.")),
      input ? 250 : 2_000);
    child.once("exit", fail).once("error", fail).once("message", resolve);
    try {
      if (input) child.send(input, error => { if (error) fail(); });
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
        const { action } = await response({ observation, baseline, timing });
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

function snapshot(source, directory, attempt) {
  if (!source || !existsSync(source)) return null;
  const stat = lstatSync(source);
  if (!stat.isFile() || stat.size > 256 * 1024) throw Error("Use a regular .mjs file under 256 KiB.");
  const path = join(directory, "policy-" + attempt + ".mjs");
  const code = readFileSync(source);
  writeFileSync(path, code, privateFile);
  return { path, hash: digest(code) };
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

function checkObservation(observation) {
  const p = observation?.perception;
  if (observation?.contract !== "public-agent-v1" || observation.apiVersion !== 1
    || !Array.isArray(p?.visibleTargets) || typeof p.movementBlocked !== "boolean") {
    throw Error("Public FPS contract mismatch. Copy a new prompt from the selected game.");
  }
}

// Keep saved observations as coarse as the public sights, including logs
// produced while transitioning from an older local build.
function sights(items, targets) {
  return items.slice(0, 16).map(item => ({
    ...(targets ? fields(item, "id") : {}),
    ...(targets && item.callingBackup === true ? { callingBackup: true } : {}),
    ...(targets && ["small", "medium", "large"].includes(item.size) ? { size: item.size } : {}),
    yawOffsetDeg: Math.round(item.yawOffsetDeg * 2) / 2,
    pitchOffsetDeg: Math.round(item.pitchOffsetDeg * 2) / 2,
  }));
}

function sample({ tick, observation: o, action }) {
  if (!countValue(tick) || !validAction(action)) throw Error("Invalid FPS sample.");
  checkObservation(o);
  const p = o.perception;
  return {
    tick, action,
    observation: {
      ...fields(o, "health"),
      ammo: fields(o.ammo, "mag reserve reloading"),
      score: fields(o.score, "current best"),
      assault: fields(o.assault, "stage remainingS enemiesAlive callRemainingS"),
      activeBuffs: list(o.activeBuffs, "name seconds shield shieldCapacity orbProgress orbGoal orbEarned"),
      feedback: { recentEvents: list(o.feedback?.recentEvents, "id type amount direction", 6) },
      perception: {
        movementBlocked: p.movementBlocked,
        visibleTargets: sights(p.visibleTargets, true),
        visibleOrbs: Array.isArray(p.visibleOrbs) ? sights(p.visibleOrbs, false) : undefined,
        nearWall: p.nearWall ? {
          left: p.nearWall.left === true, front: p.nearWall.front === true, right: p.nearWall.right === true,
        } : undefined,
      },
    },
  };
}

function recordFor(result, life) {
  const { attempt, profile, tactic, verified, sharedChampion, standing, applied, changed, metrics, lastRunSummary: s } = result;
  if (attempt !== life.attempt || !validLabel(tactic) || typeof verified !== "boolean"
    || profile?.profileId !== "desktop-agent" || typeof profile.tuningRevision !== "string"
    || typeof profile.balanceSeason !== "string" || !["death", "time-up"].includes(s?.endReason)
    || ![s.finalScore, s.kills, s.headshots, s.shotsFired, s.shotsHit, applied, changed, metrics?.decisions].every(countValue)
    || s.headshots > s.kills || s.shotsHit > s.shotsFired || changed > applied || applied > metrics.decisions
    || !Number.isFinite(s.survivalTimeS) || s.survivalTimeS < 0) {
    throw Error("Incomplete FPS result. Check the selected game and launcher version.");
  }
  return {
    attempt, tactic, verified, applied, changed,
    score: s.finalScore,
    profile: fields(profile, "profileId tuningRevision balanceSeason"),
    lastRunSummary: {
      ...fields(s, "survivalTimeS kills headshots shotsFired shotsHit accuracy finalScore bestScore deathCause endReason"),
      kit: fields(s.kit, "weapon squad rpm bodyDamage headDamage reloadS"),
    },
    metrics: fields(metrics, "peakKillsPer10s damageTaken blockedTicks pickups decisions limitedTurns"),
    sharedChampion: sharedChampion ? fields(sharedChampion, "holderName score rank updatedAt") : null,
    standing: standing ? {
      ...fields(standing, "rank dailyBest personalBest day"),
      top: list(standing.top, "score name tag", 10),
      record: standing.record ? fields(standing.record, "score name tag") : null,
    } : null,
    style: validStyle(result.style) ? result.style : life.style ?? {},
    policyHash: life.hash,
    policyError: life.error,
    samples: (result.samples?.length ? result.samples.slice(-24) : life.samples).map(sample),
  };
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

export async function run(options, startBrowser = launch) {
  const { origin, session, limit, coach, headless } = options;
  const deadlineMs = Date.now() + options.minutes * 60_000;
  const base = resolve("output", "agent");
  const home = join(base, digest(origin).slice(0, 24));
  const directory = join(home, "session-" + session);
  if (options.command) return postCommand(directory, options.command);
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
  // Track a course-specific starting point separately from a season high.
  // Never execute, or send to the page, code from old snapshots.
  const memory = join(home, "best.json");
  const daily = join(home, "daily.json");
  function loadBest(path) {
    const run = existsSync(path) ? read(path) : undefined;
    if (run?.season !== season || !run.verified || !countValue(run.score) || !validLabel(run.tactic)) return;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(run.day) ? run.day : undefined;
    return { day, score: run.score, tactic: run.tactic, style: validStyle(run.style) ? run.style : {} };
  }
  let best = loadBest(memory);
  let previous = loadBest(daily);
  const url = new URL(origin);
  url.search = new URLSearchParams({ autostart: "agent", name: callsign, driver: "1" });
  const controller = new AbortController();
  const done = Promise.withResolvers();
  let browser, game, life, reason, startup;
  let initialized = false, completed = 0, stoppedByGame = false;
  let phase = "starting";
  function status(state) {
    phase = state;
    update(join(directory, "status.json"), {
      state, reason, session, season, origin, name: callsign, completed, limit, deadlineMs, coach, headless,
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
  const timer = setTimeout(() => finish("deadline"), deadlineMs - Date.now());
  const pause = join(directory, "pause");
  let notifying = false;
  const poll = setInterval(() => {
    if (existsSync(join(directory, "stop"))) return stop();
    if (!initialized || reason) return;
    void game.monitor?.();
    if (notifying || phase === "coaching" || !existsSync(pause) || game.page.url() !== url.href) return;
    // A request during recap can still pause before the next life.
    notifying = true;
    void game.page.evaluate(() => !window.dispatchEvent(new Event("clawd:agent-pause", { cancelable: true })))
      .then(queued => { if (queued && existsSync(pause)) unlinkSync(pause); })
      .catch(() => {}) // A pending marker is also consumed at the next save.
      .finally(() => { notifying = false; });
  }, 500);
  process.once("SIGINT", stop).once("SIGTERM", stop);
  console.log(`Clawd Strike · ${callsign} · ${session} · ${limit} attempts or ${options.minutes} min\nEvidence in ${evidence}`);

  function policyFailed(error) {
    life.error = clean(error.message);
    life.policy?.close();
    life.policy = null;
    console.warn(`Attempt ${life.attempt}: ${life.error} Using the starter until the next attempt.`);
  }

  try {
    mkdirSync(directory, { mode: 0o700 });
    status("starting");
    browser = await startBrowser(base, headless, controller.signal);
    browser.once("disconnected", stop);
    controller.signal.throwIfAborted();
    game = await openGame(browser, headless);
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

    await expose("agentSetup", () => {
      if (initialized) throw Error("Game session already started.");
      initialized = true;
      status("loading");
      return { version, playerKey: key, name: callsign, limit, deadlineMs, headless, coach, previous };
    });
    await expose("agentBegin", async attempt => {
      if (!["loading", "recap"].includes(phase) || attempt !== completed + 1 || completed >= limit || life) {
        throw Error("Unexpected FPS attempt.");
      }
      clearTimeout(startup);
      life = { attempt, samples: [], tick: -1, policy: null, hash: null, error: null, busy: false };
      const image = snapshot(options.policy, directory, attempt);
      if (image) {
        life.hash = image.hash;
        try {
          const policy = await policyProcess(image.path);
          if (reason) return policy.close();
          life.tactic = policy.tactic;
          life.style = policy.style;
          if (policy.custom) life.policy = policy;
          else policy.close();
        } catch (e) { policyFailed(e); }
      }
      status("playing");
      void game.monitor?.(true);
      console.log(JSON.stringify({ attempt, tactic: life.tactic ?? "Starter", liveController: !!life.policy }));
      return { custom: !!life.policy, tactic: life.tactic, style: life.style };
    });
    await expose("agentDecide", async (observation, baseline, timing) => {
      const active = life;
      if (!active?.policy || active.busy || phase !== "playing") return null;
      checkObservation(observation);
      if (!validAction(baseline) || !countValue(timing?.tick) || timing.tick <= active.tick) {
        throw Error("Invalid FPS control frame.");
      }
      const { tick, minYawDelta = -180, maxYawDelta = 180 } = timing;
      if (!Number.isFinite(minYawDelta) || minYawDelta > 0 || minYawDelta < -180
        || !Number.isFinite(maxYawDelta) || maxYawDelta < 0 || maxYawDelta > 180) throw Error("Invalid turn allowance.");
      const deltaMs = (active.tick < 0 ? 1 : tick - active.tick) * (1000 / 12);
      active.tick = tick;
      active.busy = true;
      try {
        const action = await active.policy.decide(observation, baseline, { attempt: active.attempt, tick, deltaMs, minYawDelta, maxYawDelta });
        if (active !== life || reason) return null;
        if (tick % 6 === 0) {
          if (active.samples.length === 24) active.samples.shift();
          active.samples.push({ tick, observation, action: action ?? baseline });
        }
        return action;
      } catch (e) {
        if (life === active && !reason) policyFailed(e);
        return null;
      } finally { active.busy = false; }
    });
    await expose("agentSave", result => {
      if (phase !== "playing" || !life || completed >= limit) throw Error("Unexpected FPS finish.");
      const run = recordFor(result, life);
      const record = JSON.stringify(run);
      if (record.length > 256 * 1024 || record.includes(key)) throw Error("Invalid evidence.");
      appendFileSync(evidence, record + "\n", { mode: 0o600 });
      life.policy?.close();
      life = null;
      completed++;
      if (completed === 1 && callsign !== name) update(profile, { origin, name: callsign, key });
      if (run.verified && run.profile.balanceSeason === season) {
        const { score, style, tactic, policyHash, attempt } = run;
        const day = run.standing?.day;
        const route = { day, score, style, tactic, season, verified: true, session, attempt, policyHash };
        if (!best || score > best.score) {
          best = route;
          update(memory, route);
        }
        if (!previous || previous.day !== day || score > previous.score) {
          previous = route;
          update(daily, route);
        }
      }
      status("recap");
      const { kills, headshots, accuracy, survivalTimeS, endReason } = run.lastRunSummary;
      console.log(JSON.stringify({
        attempt: run.attempt, tactic: run.tactic, score: run.score, verified: run.verified, applied: run.applied,
        changed: run.changed, kills, headshots, accuracy, survivalTimeS, endReason, ...run.metrics,
        personalBest: run.standing?.personalBest ?? best?.score, rank: run.standing?.rank,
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
      console.log("Waiting for coaching. Edit the local policy and repeat the command with --resume.");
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
  await controller(process.argv[3]);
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
