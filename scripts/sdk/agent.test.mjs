import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseOptions, run } from "../../apps/client/public/agent.mjs";


const origin = "http://127.0.0.1:5174";
const opts = (...args) => parseOptions(["--url", origin, "--session", "fixture", "--headless", ...args]);
const json = path => JSON.parse(readFileSync(path, "utf8"));
const lines = path => readFileSync(path, "utf8").trim().split("\n").map(row => JSON.parse(row));

function sandbox(t) {
  t.mock.method(console, "log", () => {});
  const old = process.cwd();
  const path = mkdtempSync(join(tmpdir(), "agent-sdk-"));
  process.chdir(path);
  t.after(() => { process.chdir(old); rmSync(path, { recursive: true, force: true }); });
  const root = join(path, "output", "agent");
  return () => {
    const home = join(root, readdirSync(root).find(n => /^[a-f0-9]{24}$/.test(n)));
    return { home, session: join(home, "session-fixture") };
  };
}

// Exercise the real bindings and local policy process without a browser download
// during the test job. Browser smoke separately exercises the installed game.
async function drive(options, perform) {
  const browser = new EventEmitter(), page = new EventEmitter();
  let current;
  const frame = { url: () => current };
  const api = {}, calls = {};
  let closed = false, connected = false;
  browser.newContext = async settings => {
    assert.deepEqual(settings.viewport, { width: 1280, height: 720 });
    return { newPage: async () => page };
  };
  browser.close = async () => { closed = true; };
  browser.isConnected = () => connected;
  page.url = frame.url;
  page.isClosed = () => closed;
  page.close = async options => {
    assert.deepEqual(options, { runBeforeUnload: false });
    closed = true;
  };
  page.waitForSelector = async () => { throw Error("Not in name entry"); };
  page.evaluate = async (fn, arg) => {
    globalThis.window = page.window;
    try { return fn(arg); }
    finally { delete globalThis.window; }
  };
  page.mainFrame = () => frame;
  page.exposeBinding = async (name, callback) => {
    calls[name] = callback;
    api[name] = (...args) => callback({ frame, page }, ...args);
  };
  let check;
  page.goto = async url => {
    const query = new URL(url).searchParams;
    assert.ok(query.get("name"));
    assert.equal(query.get("autostart"), "agent");
    assert.equal(query.get("driver"), "1");
    assert.deepEqual([...query.keys()], options.adaptive ? ["autostart", "name", "driver", "dynres"] : ["autostart", "name", "driver"]);
    assert.equal(query.get("dynres"), options.adaptive ? "1" : null);
    assert.equal(new URL(url).origin, options.origin);
    current = url;
    check = perform(api, { frame, page, calls, connect() { connected = true; } }).finally(() => page.emit("close"));
    // Surface assertion errors in the test runner, even if the browser closes.
    void check.catch(() => {});
    return { ok: () => true };
  };
  try { await run(options, async () => browser); }
  finally { await check; }
  assert.ok(closed);
}

const profile = { profileId: "desktop-agent", tuningRevision: "bazaar-fps-v5-r1", balanceSeason: "bazaar-fps-v5" };
const observation = {
  contract: "public-agent-v1", apiVersion: 1, runtimeReady: true, gameplay: { alive: true, gameOverVisible: false },
  health: 72, ammo: { mag: 17, reserve: 77, reloading: false }, score: { current: 30 }, profile,
  perception: {
    movementBlocked: false,
    nearWall: { left: true, front: false, right: false },
    view: [" .:-=+*#%@", "@%#*+=-:. "],
  },
};
const baseline = { moveX: .23, moveZ: .47, lookYawDelta: -10, lookPitchDelta: 4, fire: false };

function rankedOpts(...args) {
  writeFileSync("ranked-controller.mjs", "export function decide() { return { fire: false }; }");
  return opts("--ranked", "--policy", "ranked-controller.mjs", ...args);
}

function record(attempt, score = 96, ranked = false) {
  return {
    attempt, profile, tactic: "Fixture", style: { precision: .82 }, applied: 0, changed: 0, verified: ranked,
    training: !ranked, day: "2026-12-29",
    metrics: { peakKillsPer10s: 6, damageTaken: 129, blockedTicks: 30, pickups: 4, decisions: 320 },
    sharedChampion: { holderName: "Rook", score: 200 },
    standing: { day: "2026-12-29", top: [{ score, name: "Ace", tag: "abcd1312" }], rank: 2, personalBest: score },
    lastRunSummary: {
      endReason: "death", deathCause: "enemy-fire", survivalTimeS: 28.1,
      kills: 12, headshots: 5, finalScore: score, shotsFired: 88, shotsHit: 44, accuracy: 50,
    },
  };
}

async function attempt(api, number, score, ranked = false, custom = ranked) {
  assert.equal((await api.agentBegin(number)).custom, custom);
  return api.agentSave(record(number, score, ranked));
}

test("the SDK requires a deployment origin, keeps paths local and cannot stretch the budget", () => {
  const options = opts();
  assert.equal(options.limit, 15);
  assert.equal(options.minutes, 20);
  assert.equal(options.ranked, false);
  assert.equal(options.continuous, false);
  assert.equal(options.adaptive, false);
  assert.equal(opts("--adaptive").adaptive, true);
  assert.equal(opts("--ranked").limit, 1);
  assert.equal(opts("--ranked", "--attempts", "3").limit, 3);
  assert.equal(opts("--continuous").continuous, true);
  assert.equal(opts("--coach", "--minutes", "2").coach, true);
  for (const url of ["https://site.invalid", "http://localhost", "http://[::1]:3000"]) {
    assert.equal(parseOptions(["--url", url, "--session", "x"]).origin, url);
  }
  for (const url of ["http://site.invalid", "https://site.invalid/a", "https://x@site.invalid", "file:///tmp",
    "https://site.invalid/#fragment", "https://site.invalid/?q=1", "https://site.invalid/?", "http://localhost.invalid"]) {
    assert.throws(() => parseOptions(["--url", url, "--session", "x"]));
  }
  for (const args of [["--attempts", "0"], ["--attempts", "16"], ["--minutes", "21"], ["--minutes", "NaN"],
    ["--minutes", "1.5"], ["--policy", "bad.js"], ["--name", "<b>x"], ["--stop", "--resume"],
    ["--continuous", "--ranked"], ["--continuous", "--minutes", "2"], ["--continuous", "--attempts", "15"]]) {
    assert.throws(() => opts(...args));
  }
  assert.throws(() => parseOptions(["--url", origin, "--session", "../other"]));
});

test("desktop training opens visibly by default and only a missing display triggers automatic headless", async t => {
  sandbox(t);
  const args = ["--url", origin, "--session", "watch"];
  assert.equal(parseOptions(args).headless, false);
  assert.equal(parseOptions([...args, "--headless"]).headless, true);
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  const original = { DISPLAY: process.env.DISPLAY, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY };
  t.after(() => {
    Object.defineProperty(process, "platform", descriptor);
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const cases = [
    ["darwin", "", "", false], ["linux", ":0", "", false], ["linux", "", "wayland-1", false], ["linux", "", "", true],
  ];
  for (const [i, [platform, DISPLAY, WAYLAND_DISPLAY, expected]] of cases.entries()) {
    Object.defineProperty(process, "platform", { ...descriptor, value: platform });
    Object.assign(process.env, { DISPLAY, WAYLAND_DISPLAY });
    let actual;
    await assert.rejects(run({ ...parseOptions(args), session: "launch-" + i }, async (_, headless) => {
      actual = headless;
      throw Error("Probe ended before opening a window.");
    }), /Probe ended/);
    assert.equal(actual, expected);
  }
  assert.equal(console.log.mock.calls.filter(call => String(call.arguments[0]).includes("No desktop display")).length, 1);
});

test("the continuous launch deadline lasts until gameplay is active and windowless SDK hints repeat", async t => {
  const paths = sandbox(t);
  let startup, cleared = false;
  const schedule = globalThis.setTimeout;
  const cancel = globalThis.clearTimeout;
  t.mock.method(globalThis, "setTimeout", (task, ms, ...args) => {
    const timer = schedule(task, ms, ...args);
    if (ms === 130_000) startup = timer;
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", timer => {
    if (timer && timer === startup) cleared = true;
    return cancel(timer);
  });
  await drive(opts("--continuous"), async (api, { page }) => {
    const hints = [];
    page.window = new EventTarget();
    page.window.addEventListener("clawd:agent-minimized", event => hints.push(event.detail));
    await api.agentSetup();
    await api.agentBegin(1);
    assert.ok(startup);
    assert.equal(cleared, false);
    await api.agentStarted();
    assert.equal(cleared, true);
    for (let i = 0; i < 20 && hints.length < 2; i++) await new Promise(resolve => schedule(resolve, 100));
    assert.deepEqual(hints.slice(0, 2), [true, true]);
    await api.agentStop("stopped");
  });
  assert.equal(json(join(paths().session, "status.json")).state, "closed");
});

test("model attribution is optional, bounded and scoped to one launch", async t => {
  const paths = sandbox(t);
  assert.equal(opts("--model", "A".repeat(40)).model, "A".repeat(40));
  for (const model of ["", "   ", "_", "A".repeat(41), "A\n", "A\tB", "<b>", "tool/model"]) {
    assert.throws(() => opts("--model", model), /--model/);
  }
  await drive(rankedOpts("--model", " Nova-3.1   Pro+ "), async api => {
    assert.equal((await api.agentSetup()).model, "Nova-3.1 Pro+");
    await api.agentBegin(1);
    const result = record(1, 96, true);
    result.standing.top[0].model = "Nova-3.1 Pro+";
    await api.agentSave(result);
    await api.agentStop("completed");
  });
  const { session } = paths();
  assert.equal(json(join(session, "episodes.jsonl")).standing.top[0].model, "Nova-3.1 Pro+");
  await drive({ ...rankedOpts(), session: "again" }, async api => {
    assert.equal((await api.agentSetup()).model, undefined);
    await api.agentStop("stopped");
  });
});

test("only the selected top frame can request a ticket and the saved identity stays in the launcher", async t => {
  const paths = sandbox(t);
  const options = rankedOpts("--attempts", "2", "--name", "Ace", "--adaptive");
  // A stray policy file is never imported without an explicit --policy.
  writeFileSync("policy.mjs", "throw Error('wrong file')");
  let identity;
  await drive(options, async (api, { calls, frame, page }) => {
    await assert.rejects(calls.agentSetup({ frame: { ...frame }, page }), /Inactive/);
    const actual = frame.url;
    frame.url = () => "https://other.invalid/agent?driver=1";
    await assert.rejects(api.agentSetup(), /Inactive/);
    frame.url = actual;
    const setup = await api.agentSetup();
    identity = json(join(paths().home, "player.json")).key;
    assert.equal(setup.playerKey, null);
    assert.ok(!JSON.stringify(setup).includes(identity));
    assert.ok(/^[a-f0-9]{64}$/.test(identity));
    assert.equal(setup.version, 3);
    assert.equal(setup.name, "Ace");
    assert.equal(setup.previous, undefined);
    assert.equal(setup.ranked, true);
    assert.equal((await attempt(api, 1, 96, true)).more, true);
    assert.equal((await attempt(api, 2, 73, false, true)).more, false);
    await api.agentStop("completed");
  });
  const { home, session } = paths();
  const evidence = readFileSync(join(session, "episodes.jsonl"), "utf8");
  assert.equal(evidence.trim().split("\n").length, 2);
  assert.deepEqual(evidence.trim().split("\n").map(s => JSON.parse(s).training), [false, true]);
  assert.equal(json(join(home, "training.json")).score, 73);
  assert.equal(json(join(home, "best.json")).score, 96);
  assert.ok(!evidence.includes(identity));
  assert.ok(!JSON.stringify(console.log.mock.calls.map(call => call.arguments)).includes(identity));
  assert.ok(!readFileSync(join(session, "status.json"), "utf8").includes(identity));
  if (process.platform !== "win32") assert.equal(statSync(join(home, "player.json")).mode & 0o077, 0);
  await assert.rejects(run(options), /already used/);
  await drive({ ...options, name: undefined, session: "again" }, async api => {
    const setup = await api.agentSetup();
    assert.equal(setup.name, "Ace");
    assert.equal(setup.playerKey, null);
    assert.equal(json(join(home, "player.json")).key, identity);
    assert.equal(setup.previous.score, 96);
    assert.deepEqual(setup.previous.style, { precision: .82 });
    await api.agentStop("stopped");
  });
  await drive({ ...options, origin: "https://different.invalid" }, async api => {
    const setup = await api.agentSetup();
    assert.equal(setup.playerKey, null);
    const other = join(home, "..");
    const identities = readdirSync(other).filter(n => /^[a-f0-9]{24}$/.test(n)).map(n=>json(join(other,n,"player.json")).key);
    assert.equal(new Set(identities).size, 2);
    assert.equal(setup.previous, undefined);
  });
});

test("continuous training runs past the bounded session, rotates evidence and keeps the winning local policy", async t => {
  const paths = sandbox(t);
  const source = 'export const style = { precision: .82 };';
  writeFileSync("trial.mjs", source);
  await drive(opts("--continuous", "--policy", "trial.mjs"), async api => {
    const setup = await api.agentSetup();
    assert.equal(setup.playerKey, null);
    assert.equal(setup.continuous, true);
    assert.equal(setup.ranked, false);
    assert.equal(setup.deadlineMs, Number.MAX_SAFE_INTEGER);
    assert.equal(setup.limit, Number.MAX_SAFE_INTEGER);
    await assert.rejects(run({ ...opts("--ranked"), session: "collision" }), /already playing/);
    for (let i = 1; i <= 66; i++) {
      if (i === 2) renameSync("trial.mjs", "paused.mjs");
      if (i === 65) renameSync("paused.mjs", "trial.mjs");
      assert.equal((await attempt(api, i, i === 1 ? 900 : 300)).more, true);
    }
    await api.agentStop("stopped");
  });
  const { home, session } = paths();
  assert.equal(json(join(session, "status.json")).completed, 66);
  assert.equal(json(join(session, "status.json")).deadlineMs, null);
  assert.equal(existsSync(join(session, "policy-1.mjs")), false);
  assert.equal(readFileSync(join(session, "policy-66.mjs"), "utf8"), source);
  assert.equal(readFileSync(join(session, "training-best.mjs"), "utf8"), source);
  const batch = path => readFileSync(join(session, path), "utf8").trim().split("\n").map(row => JSON.parse(row));
  const latest = batch("episodes.jsonl");
  const prior = batch("episodes.previous.jsonl");
  assert.deepEqual(latest.map(r => r.attempt), [65, 66]);
  assert.equal(prior.length, 32);
  assert.equal(prior[0].attempt, 33);
  assert.deepEqual(batch("strategies.jsonl").map(r => r.attempt), [65, 66]);
  assert.deepEqual(batch("strategies.previous.jsonl").map(r => r.attempt), prior.map(r => r.attempt));
  assert.ok([...prior, ...latest].every(r => r.training && !r.verified && !r.standing && !r.sharedChampion));
  assert.equal(json(join(home, "training.json")).score, 900);
  assert.equal(json(join(home, "training.json")).verified, false);
  for (const file of ["best.json", "daily.json", "active.json"]) assert.equal(existsSync(join(home, file)), false);
  await drive({ ...opts(), session: "again" }, async api => {
    assert.equal((await api.agentSetup()).previous.score, 900);
    await api.agentBegin(1);
    await api.agentSave({ ...record(1, 50), day: "2026-12-30" });
    await api.agentStop("completed");
  });
  assert.equal(json(join(home, "training.json")).score, 50);
  await drive({ ...opts(), session: "offline" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await api.agentSave({ ...record(1, 600), day: "2026-12-30", offline: true });
    await api.agentStop("completed");
  });
  assert.equal(json(join(home, "session-offline", "episodes.jsonl")).offline, true);
  assert.equal(json(join(home, "training.json")).score, 50);
  await drive({ ...opts("--ranked"), session: "ranked" }, async api => {
    assert.equal((await api.agentSetup()).previous, undefined);
    await api.agentStop("stopped");
  });
});

test("a full ranked day falls back to local training with a clear reason and no personal rank", async t => {
  const paths = sandbox(t);
  await drive(rankedOpts(), async api => {
    const setup = await api.agentSetup();
    assert.equal(setup.ranked, true);
    await api.agentBegin(1);
    const result = await api.agentSave({ ...record(1, 123), rankedUnavailable: "daily_limit" });
    assert.equal(result.more, false);
    await api.agentStop("completed");
  });
  const { session, home } = paths();
  const entry = json(join(session, "episodes.jsonl"));
  assert.equal(entry.rankedUnavailable, "daily_limit");
  assert.equal(entry.training, true);
  assert.equal(entry.verified, false);
  assert.equal(entry.standing, null);
  assert.equal(json(join(home, "training.json")).score, 123);
  assert.equal(existsSync(join(home, "best.json")), false);
});

test("ranked preflight requires a working decision export before the game may request a ticket", async t => {
  const paths = sandbox(t);
  writeFileSync("demo.mjs", "export const style = { aggression: .8 };");
  writeFileSync("broken.mjs", "export const decide = false;");
  for (const [i, policy] of [undefined, "missing.mjs", "demo.mjs", "broken.mjs"].entries()) {
    const args = policy ? ["--policy", policy] : [];
    const session = "ranked-" + i;
    await assert.rejects(drive({ ...opts("--ranked", ...args), session }, async api => {
      assert.equal((await api.agentSetup()).ranked, true);
      await assert.rejects(api.agentBegin(1), /SDK request failed/);
    }), /Ranked.*decide/);
    const dir = join(paths().home, "session-" + session);
    assert.equal(json(join(dir, "status.json")).completed, 0);
    assert.equal(existsSync(join(dir, "episodes.jsonl")), false);
  }
});

test("a prepared file replaces the first demo with one clean attempt and the exact validated bytes", async t => {
  const paths = sandbox(t);
  t.mock.method(console, "warn", () => {});
  const file = "trial.mjs";
  const source = `let calls = 0;
    export const tactic = "Fresh";
    export function decide(o, b, t) {
      return { jump: ++calls === 1 && t.attempt === 1 && t.tick === 0 && typeof process === "undefined" };
    }`;
  await drive(opts("--policy", file, "--attempts", "1"), async (api, { calls, frame, page }) => {
    assert.equal(await api.agentReady(1), false);
    await api.agentSetup();
    const demo = await api.agentBegin(1);
    assert.equal(demo.custom, false);
    assert.equal(demo.warmup, true);
    await api.agentStarted();
    const { home, session } = paths();
    assert.equal(json(join(session, "status.json")).warmup, true);
    await assert.rejects(calls.agentReady({ frame: { ...frame }, page }, 1), /Inactive/);
    assert.equal(await api.agentReady(1), false);
    for (const contents of ["export ?", "export const style = { evasion: .4 };", "export const decide = 3;",
      'import "node:fs"; export function decide() {}', " ".repeat(256 * 1024 + 1)]) {
      writeFileSync(file, contents);
      assert.equal(await api.agentReady(1), false);
      assert.equal(await api.agentDecide(observation, baseline, { tick: 0 }), null);
    }
    writeFileSync(file, source);
    assert.equal(await api.agentReady(2), false);
    assert.deepEqual(await Promise.all([api.agentReady(1), api.agentReady(1)]), [true, false]);
    writeFileSync(file, "export ?");
    assert.equal(await api.agentReady(1), true);
    assert.equal(existsSync(join(home, "training.json")), false);
    for (const name of ["episodes.jsonl", "strategies.jsonl", "policy-1.mjs"]) {
      assert.equal(existsSync(join(session, name)), false);
    }
    const plan = await api.agentBegin(1);
    assert.equal(plan.custom, true);
    assert.equal(plan.tactic, "Fresh");
    assert.equal(plan.warmup, undefined);
    await api.agentStarted();
    assert.equal(await api.agentReady(1), false);
    assert.equal(json(join(session, "status.json")).completed, 0);
    assert.equal(readFileSync(join(session, "policy-1.mjs"), "utf8"), source);
    const action = await api.agentDecide(observation, baseline, { tick: 0 });
    assert.equal(action.jump, true);
    const saved = await api.agentSave({ ...record(1), applied: 1, changed: 1, tactic: plan.tactic });
    assert.deepEqual(saved, { more: false, coach: false });
    await api.agentStop("completed");
  });
  const { session } = paths();
  assert.equal(json(join(session, "status.json")).completed, 1);
  assert.equal(json(join(session, "episodes.jsonl")).attempt, 1);
  assert.equal(json(join(session, "strategies.jsonl")).attempt, 1);
  assert.equal(readFileSync(join(session, "best-total.mjs"), "utf8"), source);
  assert.equal(readFileSync(join(session, "best-sprint.mjs"), "utf8"), source);
});

test("a warmup cannot replay a launch without approval or save a replaced demo", async t => {
  const paths = sandbox(t);
  await assert.rejects(drive(opts("--policy", "later.mjs"), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    assert.equal(await api.agentReady(1), false);
    await assert.rejects(api.agentBegin(1), /SDK request failed/);
  }), /Unexpected FPS attempt/);
  assert.equal(json(join(paths().session, "status.json")).completed, 0);
  await assert.rejects(drive({ ...opts("--policy", "later.mjs"), session: "claimed" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    writeFileSync("later.mjs", "export function decide() {}");
    assert.equal(await api.agentReady(1), true);
    await assert.rejects(api.agentSave(record(1)), /SDK request failed/);
  }), /Unexpected FPS finish/);
  assert.equal(existsSync(join(paths().home, "session-claimed", "episodes.jsonl")), false);
  await drive({ ...rankedOpts(), session: "ranked" }, async api => {
    await api.agentSetup();
    assert.equal((await api.agentBegin(1)).warmup, undefined);
    assert.equal(await api.agentReady(1), false);
    await api.agentStop("stopped");
  });
});

test("starter and style demos give one ordinary observation without contacts or control labels", async t => {
  const paths = sandbox(t);
  await drive(opts("--policy", "demo.mjs"), async api => {
    await api.agentSetup();
    for (const attempt of [1, 2]) {
      if (attempt === 2) writeFileSync("demo.mjs", "export const style = { precision: .8 };");
      assert.equal((await api.agentBegin(attempt)).custom, false);
      const samples = Array.from({ length: 31 }, (_, tick) => ({
        tick, action: { ...baseline, fire: true, lookYawDelta: 34, lookPitchDelta: -2.5 },
        observation: { ...observation, perception: {
          ...observation.perception, screen: { hiddenOrigin: 1234, verticalFovDeg: 75 },
          visibleTargets: [{ id: "target-" + tick, x: 43, y: 31, callingBackup: true, size: "small", pitchOffsetDeg: -2.5 }],
          visibleOrbs: [{ x: 58, y: 29, yawOffsetDeg: 27, name: "Iron Skin" }],
        } },
      }));
      await api.agentSave({ ...record(attempt), contacts: samples, samples });
    }
    await api.agentStop("completed");
  });
  const log = readFileSync(join(paths().session, "episodes.jsonl"), "utf8");
  const episodes = log.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(episodes.length, 2);
  for (const episode of episodes) {
    assert.equal(episode.samples.length, 1);
    assert.equal(episode.samples[0].tick, 30);
    assert.equal("contacts" in episode, false);
    assert.equal("action" in episode.samples[0], false);
    assert.deepEqual(episode.samples[0].observation.perception, observation.perception);
  }
  assert.doesNotMatch(log, /visibleTargets|visibleOrbs|screen|OffsetDeg|callingBackup|target-|contact/i);
  assert.equal(existsSync(join(paths().session, "best-policies.json")), false);
});

test("a live policy sees unlabelled luminance and public objectives, and owns every shot and pursuit", async t => {
  const paths = sandbox(t);
  writeFileSync("live.mjs", `export function decide(o, b, t) {
    const p = o.perception;
    if (/private|pitchDeg|visible|screen|OffsetDeg|FovDeg|callingBackup/.test(JSON.stringify(o)) || b.fire
      || Object.keys(p).length !== 3 || p.view[0] !== " .:-=+*#%@" || p.view[1] !== "@%#*+=-:. "
      || !o.navigation.map[0].exits.length || o.feedback.episodeId !== 4 || o.score.lastRun !== null
      || o.navigation.headingDeg !== 89 || o.assault.hunt.zone !== "PORT" || o.assault.cache.walkS !== 10
      || o.assault.pursuit.state !== "open" || o.feedback.recentEvents[0].direction !== "front-right"
      || "direction" in o.feedback.recentEvents[1] || "direction" in o.feedback.recentEvents[2]) throw Error();
    return t.tick ? { fire: true, lookYawDelta: -61, pursuit: true } : { moveZ: -.2 };
  }`);
  await drive(opts("--policy", "live.mjs"), async api => {
    await api.agentSetup();
    assert.equal((await api.agentBegin(1)).custom, true);
    const view = {
      ...observation, privateScore: 200, score: { ...observation.score, lastRun: null },
      navigation: { zone: "PORT", pitchDeg: 10, headingDeg: 89, map: [{ id: "PORT", privateSeed: 7, exits: [{ to: "Gate", privatePosition: 22 }] }] },
      assault: { hunt: { zone: "PORT", privateAim: 25 },
        cache: { zone: "Gate", label: "Gate", remainingS: 3, shootS: 4, walkS: 10, privatePosition: 1 },
        pursuit: { state: "open", leftZone: false, remainingS: 2, remainingM: 5, privateBearing: 33 },
      },
      feedback: { episodeId: 4, recentEvents: [
        { id: 1, type: "gunshot", direction: "front-right", privateBearing: 15 },
        { id: 2, type: "footstep", direction: 23 }, { id: 3, type: "kill", direction: "front" },
      ] },
      perception: { ...observation.perception, screen: { verticalFovDeg: 45 },
        visibleTargets: [{ callingBackup: true, yawOffsetDeg: 12, size: "small" }],
        visibleOrbs: [{ pitchOffsetDeg: 3, name: "Iron Skin" }],
      },
    };
    const first = await api.agentDecide(view, baseline, { tick: 0 });
    assert.deepEqual(first, { ...baseline, moveZ: -.2, fire: false });
    const shot = await api.agentDecide(view, baseline, { tick: 1 });
    assert.deepEqual(shot, { ...baseline, lookYawDelta: -61, fire: true, pursuit: true });
    await api.agentSave({ ...record(1), applied: 2, changed: 2, contacts: [{ tick: 1, action: shot, observation: view }],
      samples: [first, shot].map((action, tick) => ({ tick, action, observation: view })) });
    await api.agentStop("completed");
  });
  const entry = json(join(paths().session, "episodes.jsonl"));
  assert.equal(entry.samples[0].action.fire, false);
  assert.equal(entry.samples[1].action.fire, true);
  assert.equal(entry.samples[1].action.pursuit, true);
  assert.deepEqual(entry.samples[0].observation.perception, observation.perception);
  assert.doesNotMatch(JSON.stringify(entry), /contacts|visibleTargets|visibleOrbs|screen|OffsetDeg|pitchDeg|callingBackup|private/);
});

test("a controller never receives an automatic trigger or fine-grained, invalid, or stale sights", async t => {
  sandbox(t);
  writeFileSync("live.mjs", "export function decide() { return { fire: true }; }");
  const bad = [undefined, null, [], [""], ["+", "++"], ["\n"], ["enemy"], [42], [".".repeat(161)], Array(65).fill(" ")];
  for (const [index, change] of bad.entries()) {
    await assert.rejects(drive({ ...opts("--policy", "live.mjs"), session: "bad-" + index }, async api => {
      await api.agentSetup();
      await api.agentBegin(1);
      const invalid = { ...observation, perception: { ...observation.perception, view: change } };
      await assert.rejects(api.agentDecide(invalid, baseline, { tick: 0 }), /SDK request failed/);
    }), /Public FPS contract mismatch/);
  }
  for (const control of ["fire", "pursuit"]) {
    await assert.rejects(drive({ ...opts("--policy", "live.mjs"), session: control }, async api => {
      await api.agentSetup();
      await api.agentBegin(1);
      await assert.rejects(api.agentDecide(observation, { ...baseline, [control]: true }, { tick: 0 }), /SDK request failed/);
    }), /Invalid FPS control frame/);
  }
});

test("offline evidence can include a dead, empty view with no ammo", async t => {
  const paths = sandbox(t);
  await drive(opts(), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    const dead = { ...observation, health: null, ammo: null, gameplay: { alive: false, gameOverVisible: true },
      perception: { movementBlocked: false, view: ["###"] } };
    await api.agentSave({ ...record(1), offline: true, samples: [{ tick: 10, observation: dead, action: baseline }] });
    await api.agentStop("completed");
  });
  const saved = json(join(paths().session, "episodes.jsonl")).samples[0].observation;
  assert.equal(saved.ammo, null);
  assert.equal(saved.health, null);
  assert.deepEqual(saved.perception.view, []);
  assert.equal("screen" in saved.perception, false);
});

test("training cannot report a verified sprint, final score or second ranked life", async t => {
  const paths = sandbox(t);
  await assert.rejects(drive(opts(), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await assert.rejects(api.agentSprint({ attempt: 1, score: 3400, day: "2026-12-29", tactic: "Fake" }), /SDK request failed/);
  }), /Invalid sprint checkpoint/);
  await assert.rejects(drive({ ...opts(), session: "unranked" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await assert.rejects(api.agentSave(record(1, 200, true)), /SDK request failed/);
  }), /Incomplete FPS result/);
  assert.equal(existsSync(join(paths().home, "best.json")), false);
  await assert.rejects(drive({ ...rankedOpts("--attempts", "2"), session: "ranked" }, async api => {
    await api.agentSetup();
    await attempt(api, 1, 120, true);
    await api.agentBegin(2);
    await assert.rejects(api.agentSave(record(2, 300, true)), /SDK request failed/);
  }), /Incomplete FPS result/);
  assert.equal(json(join(paths().home, "best.json")).score, 120);
});

test("pause waits until the current result, resume keeps the session, and stop cancels a partial attempt", async t => {
  const paths = sandbox(t);
  let stopSeen = false;
  await drive(opts(), async (api, { connect, page }) => {
    connect();
    page.window = new EventTarget();
    page.window.addEventListener("clawd:agent-stop", () => { stopSeen = true; });
    await api.agentSetup();
    await assert.rejects(run(opts("--resume")), /not waiting/);
    await run(opts("--pause"));
    assert.deepEqual(await attempt(api, 1), { more: true, coach: true });
    const waiting = api.agentCoach();
    assert.equal(json(join(paths().session, "status.json")).state, "coaching");
    await run(opts("--pause")); // Already coaching. Do not queue a second break.
    await run(opts("--resume"));
    await waiting;
    assert.equal(json(join(paths().session, "status.json")).state, "recap");
    assert.equal((await attempt(api, 2)).coach, false);
    await api.agentBegin(3);
    assert.equal(json(join(paths().session, "status.json")).state, "playing");
    await run(opts("--stop"));
    for (let waits = 0; waits < 80 && !stopSeen; waits++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  });
  assert.ok(stopSeen);
  const { session } = paths();
  assert.equal(json(join(session, "status.json")).completed, 2);
  assert.equal(readFileSync(join(session, "episodes.jsonl"), "utf8").trim().split("\n").length, 2);
  await assert.rejects(run(opts("--stop")), /not running/);
});

test("a pause during the recap is delivered before the next run and stays cancellable", async t => {
  const paths = sandbox(t);
  await drive(opts(), async (api, { page }) => {
    page.window = new EventTarget();
    await api.agentSetup();
    assert.equal((await attempt(api, 1)).coach, false);
    page.window.addEventListener("clawd:agent-pause", event => event.preventDefault());
    const queued = once(page.window, "clawd:agent-pause", { signal: AbortSignal.timeout(4000) });
    await run(opts("--pause"));
    await queued;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(existsSync(join(paths().session, "pause")), false);
    // The visible queue can now be cancelled. The SDK no longer forces a break.
    assert.equal((await attempt(api, 2)).coach, false);
    await api.agentStop("completed");
  });
});

test("new local code is snapshotted per life and changes real movement without losing other controls", async t => {
  const paths = sandbox(t);
  const file = "trial.mjs";
  const source = speed => `export const tactic = "Dodge";
    export const style = { evasion: .8 };
    let calls = 0;
    export function decide(o, b, timing) {
      if (o.health < 80 && timing.tick === 0 && ++calls === 1) return { moveZ: ${speed}, lookPitchDelta: b.lookPitchDelta / 2 };
    }`;
  await drive(opts("--policy", file), async api => {
    await api.agentSetup();
    assert.equal((await api.agentBegin(1)).custom, false);
    writeFileSync(file, source(-.6));
    assert.equal(await api.agentDecide(observation, baseline, { tick: 0 }), null);
    await api.agentSave(record(1));
    for (const i of [2, 3]) {
      const plan = await api.agentBegin(i);
      assert.deepEqual(plan, { custom: true, tactic: "Dodge", style: { evasion: .8 } });
      writeFileSync(file, source(-.3));
      const action = await api.agentDecide(observation, baseline, { tick: 0 });
      assert.deepEqual(action, { ...baseline, moveZ: i === 2 ? -.6 : -.3, lookPitchDelta: 2 });
      assert.equal(await api.agentDecide(observation, baseline, { tick: 1 }), null);
      await api.agentSave({ ...record(i), tactic: plan.tactic, applied: 1, changed: 1,
        samples: [{ tick: 0, observation, action }] });
    }
    await api.agentStop("completed");
  });
  const { session } = paths();
  const history = readFileSync(join(session, "episodes.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(history.map(row => row.changed), [0, 1, 1]);
  assert.equal(history[1].samples[0].action.moveZ, -.6);
  assert.equal(history[2].samples[0].action.moveZ, -.3);
  assert.equal(readFileSync(join(session, "policy-2.mjs"), "utf8"), source(-.6));
  assert.equal(readFileSync(join(session, "policy-3.mjs"), "utf8"), source(-.3));
});

test("independent winners survive file edits, failed or offline attempts, ties and continuous rotation", async t => {
  const paths = sandbox(t);
  t.mock.method(console, "warn", () => {});
  const code = n => `export const tactic = "Try ${n}"; export function decide() { return { jump: ${n === 5 ? "0" : "true"} }; }`;
  await drive(opts("--continuous", "--policy", "trial.mjs"), async api => {
    await api.agentSetup();
    for (const [i, [score, sprintScore]] of [[3450, 2600], [3110, 3000], [3450, 3000],
      [3990, 3200], [4100, 3210], [4900, 3230]].entries()) {
      const n = i + 1;
      writeFileSync("trial.mjs", code(n));
      const plan = await api.agentBegin(n);
      const action = await api.agentDecide(observation, baseline, { tick: 0 });
      assert.equal(!!action, n !== 5);
      const result = record(n, score);
      result.tactic = plan.tactic;
      result.applied = n === 6 ? 0 : 1;
      result.changed = result.applied;
      result.lastRunSummary.sprintScore = sprintScore;
      if (n === 4) result.offline = true;
      // The launcher keeps the exact bytes it validated, even after the
      // author replaces both the source file and its working snapshot.
      writeFileSync("trial.mjs", "export ?");
      writeFileSync(join(paths().session, "policy-" + n + ".mjs"), "tampered");
      await api.agentSave(result);
    }
    const log = lines(join(paths().session, "strategies.jsonl"));
    assert.deepEqual(log.map(r => r.saved), [["sprint", "total"], ["sprint"], [], [], [], []]);
    assert.equal(log[1].previousPolicyHash, log[0].policyHash);
    assert.equal(log[1].scoreDelta, -340);
    assert.equal(log[1].sprintDelta, 400);
    assert.equal(log[3].scoreDelta, undefined);
    assert.match(log[4].policyError, /Policy error/);
    renameSync("trial.mjs", "moved.mjs");
    for (let n = 7; n <= 65; n++) await attempt(api, n, 5100);
    await api.agentStop("stopped");
  });
  const { session } = paths();
  const saved = json(join(session, "best-policies.json"));
  for (const [kind, n, score] of [["sprint", 2, 3000], ["total", 1, 3450]]) {
    assert.equal(saved[kind].attempt, n);
    assert.equal(saved[kind].score, score);
    assert.equal(saved[kind].verified, false);
    assert.equal(saved[kind].file, "best-" + kind + ".mjs");
    assert.equal(saved[kind].policyHash, createHash("sha256").update(code(n)).digest("hex"));
    assert.equal(readFileSync(join(session, saved[kind].file), "utf8"), code(n));
    assert.equal(existsSync(join(session, "policy-" + n + ".mjs")), false);
  }
  for (const name of ["best-policies.json", "strategies.jsonl", "best-total.mjs", "best-sprint.mjs"]) {
    if (process.platform !== "win32") assert.equal(statSync(join(session, name)).mode & 0o077, 0);
  }
});

test("large rasters keep recent whole frames under the private episode limit and filter diagnostics", async t => {
  const paths = sandbox(t);
  writeFileSync("trial.mjs", "export function decide(){return {moveX: .1}}");
  await drive(opts("--policy", "trial.mjs"), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    const result = record(1);
    const extra = { longestQuietS: 4, longestBlockedS: 3, longestMissStreak: 5, maxCombo: 2, bestBurst: 40, huntMisses: 3 };
    const summary = { overtimeKills: 3, overtimeGoal: 10, pursuitsWon: 1, pursuitsTried: 2, cacheShots: 1, cacheWalks: 0 };
    Object.assign(result.lastRunSummary, summary, { privateTrace: "hidden" });
    Object.assign(result.metrics, extra, { privateTrace: "hidden" });
    const full = { ...observation, perception: { ...observation.perception, view: Array(64).fill(" ".repeat(160)) },
      feedback: { episodeId: 1, recentEvents: Array.from({ length: 6 }, (_, id) => ({ id, type: "gunshot", direction: "front-left" })) },
      activeBuffs: [{ name: "Bloodlust", seconds: 12 }, { name: "Berserker", seconds: 8 }] };
    result.samples = Array.from({ length: 24 }, (_, tick) => ({ tick, action: baseline, observation: full }));
    await api.agentSave(result);
    const path = join(paths().session, "episodes.jsonl");
    const saved = json(path);
    assert.ok(statSync(path).size <= 256 * 1024);
    assert.ok(saved.samples.length > 0 && saved.samples.length < 24);
    assert.equal(saved.samples.at(-1).tick, 23);
    assert.deepEqual(saved.samples[0].observation.perception, full.perception);
    assert.equal(saved.samples.at(-1).action.fire, false);
    for (const [key, value] of Object.entries(extra)) assert.equal(saved.metrics[key], value);
    for (const [key, value] of Object.entries(summary)) assert.equal(saved.lastRunSummary[key], value);
    assert.doesNotMatch(JSON.stringify(saved), /privateTrace|hidden/);
    await api.agentStop("stopped");
  });
});

test("only bounded monotone pace for today reaches the next session", async t => {
  const paths = sandbox(t);
  const day = new Date().toISOString().slice(0, 10);
  const pace = Array.from({ length: 521 }, (_, i) => i);
  await drive(opts(), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    const result = record(1, 550);
    result.lastRunSummary.pace = pace;
    await api.agentSave({ ...result, day });
    await api.agentStop("stopped");
  });
  const { home, session } = paths();
  const local = json(join(home, "training.json"));
  assert.deepEqual(local.pace, pace);
  assert.deepEqual(json(join(session, "episodes.jsonl")).lastRunSummary.pace, pace);
  for (const [i, candidate] of [pace, [3, 1], [-1], [0.2], [551], [0, "secret"], [...pace, 521], []].entries()) {
    writeFileSync(join(home, "training.json"), JSON.stringify({ ...local, pace: candidate }));
    await drive({ ...opts(), session: "retry-" + i }, async api => {
      assert.deepEqual((await api.agentSetup()).previous.pace, i === 0 ? pace : undefined);
      await api.agentStop("stopped");
    });
  }
  writeFileSync(join(home, "training.json"), JSON.stringify({ ...local, day: "2001-01-01" }));
  await drive({ ...opts(), session: "stale" }, async api => {
    assert.equal((await api.agentSetup()).previous.pace, undefined);
    await api.agentStop("stopped");
  });
});

test("a policy can plan its next flick and see how many turns were limited", async t => {
  const paths = sandbox(t);
  writeFileSync("turn.mjs", "export function decide(o, b, t) { return { lookYawDelta: t.tick ? t.minYawDelta : t.maxYawDelta }; }");
  await assert.rejects(drive({ ...opts("--policy", "turn.mjs"), session: "invalid" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await assert.rejects(api.agentDecide(observation, baseline, { tick: 0, maxYawDelta: 181 }), /SDK request failed/);
  }), /Invalid turn allowance/);
  await drive(opts("--policy", "turn.mjs"), async api => {
    await api.agentSetup();
    assert.equal((await api.agentBegin(1)).custom, true);
    const input = await api.agentDecide(observation, baseline, { tick: 0, maxYawDelta: 35.42 });
    assert.deepEqual(input, { ...baseline, lookYawDelta: 35.42 });
    const left = await api.agentDecide(observation, baseline, { tick: 1, minYawDelta: -.25 });
    assert.deepEqual(left, { ...baseline, lookYawDelta: -.25 });
    const row = record(1);
    row.metrics.limitedTurns = 17;
    await api.agentSave(row);
    await api.agentStop("completed");
  });
  const episode = JSON.parse(readFileSync(join(paths().session, "episodes.jsonl"), "utf8"));
  assert.equal(episode.metrics.limitedTurns, 17);
});

test("a fresh daily course keeps the season record and a neutral starter style remains usable", async t => {
  const paths = sandbox(t);
  await drive(rankedOpts(), async api => {
    await api.agentSetup();
    await attempt(api, 1, 120, true);
    await api.agentStop("completed");
  });
  await drive({ ...rankedOpts(), session: "tomorrow" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    const result = record(1, 41, true);
    result.style = {};
    result.day = result.standing.day = "2026-12-30";
    await api.agentSave(result);
    await api.agentStop("completed");
  });
  const { home } = paths();
  assert.equal(json(join(home, "best.json")).score, 120);
  assert.equal(json(join(home, "daily.json")).score, 41);
  await drive({ ...opts("--ranked"), session: "next" }, async api => {
    const setup = await api.agentSetup();
    assert.deepEqual(setup.previous, { day: "2026-12-30", score: 41, style: {}, tactic: "Fixture" });
    await api.agentStop("stopped");
  });
});

test("duplicate launches cannot interrupt play, and expired markers release an installation", async t => {
  const paths = sandbox(t);
  const another = { ...opts(), session: "another" };
  await drive(opts(), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await assert.rejects(run(another), /already playing/);
    assert.equal(existsSync(join(paths().home, "session-another")), false);
    await api.agentSave(record(1));
    await api.agentStop("completed");
  });
  const active = join(paths().home, "active.json");
  assert.equal(existsSync(active), false);
  writeFileSync(active, JSON.stringify({ deadlineMs: 0, pid: process.pid }));
  await drive(another, async api => {
    await api.agentSetup();
    await api.agentStop("stopped");
  });
  assert.equal(existsSync(active), false);
});

test("style-only edits configure the native pilot with no per-decision process", async t => {
  sandbox(t);
  writeFileSync("style.mjs", 'export const tactic = "Aim"; export const style = { precision: 1, loot: .2 };');
  await drive(opts("--policy", "style.mjs"), async api => {
    await api.agentSetup();
    assert.deepEqual(await api.agentBegin(1), { custom: false, tactic: "Aim", style: { precision: 1, loot: .2 } });
    assert.equal(await api.agentDecide(observation, baseline, { tick: 0 }), null);
    await api.agentSave(record(1));
    await api.agentStop("completed");
  });
});

test("a sprint receipt survives a closed window without recording a second completed attempt", async t => {
  const paths = sandbox(t);
  await drive(rankedOpts(), async api => {
    assert.equal((await api.agentSetup()).playerKey, null);
    const playerKey = json(join(paths().home, "player.json")).key;
    await api.agentBegin(1);
    await api.agentSprint({ attempt: 1, score: 2830, day: "2026-12-29", tactic: "Test", applied: 722, private: playerKey });
    const { home, session } = paths();
    const checkpoint = json(join(session, "sprint-1.json"));
    assert.equal(checkpoint.score, 2830);
    assert.deepEqual(checkpoint.style, {});
    assert.equal(checkpoint.verified, true);
    assert.ok(!JSON.stringify(checkpoint).includes(playerKey));
    assert.equal(json(join(session, "status.json")).completed, 0);
    assert.equal(json(join(home, "best.json")).score, 2830);
    assert.equal(json(join(home, "daily.json")).score, 2830);
    const policies = json(join(session, "best-policies.json"));
    assert.equal(policies.sprint.score, 2830);
    assert.equal(policies.sprint.verified, true);
    assert.equal(policies.total, undefined);
    assert.equal(readFileSync(join(session, policies.sprint.file), "utf8"), readFileSync("ranked-controller.mjs", "utf8"));
    assert.equal(existsSync(join(session, "strategies.jsonl")), false);
    await api.agentStop("stopped");
  });
});

test("only public navigation and objectives are saved and overtime supersedes its own sprint", async t => {
  const paths = sandbox(t);
  await drive(rankedOpts(), async api => {
    assert.equal((await api.agentSetup()).playerKey, null);
    const playerKey = json(join(paths().home, "player.json")).key;
    const gate = { to: "GATE", x: 4, z: 3 };
    const zone = { id: "PORT", label: "Port", x: 4, z: 5, lane: "west" };
    const exit = { ...gate, bearingDeg: 0, distance: 2 };
    const hunt = { zone: "GATE", label: "Gate", x: 4, z: 1, bearingDeg: 0, remainingS: 4, inside: false, kills: 1, goal: 3, reward: 200 };
    await api.agentBegin(1);
    await api.agentSprint({ attempt: 1, score: 2830, day: "2026-12-29", tactic: "Test" });
    const result = record(1, 3210, true);
    Object.assign(result.lastRunSummary, { sprintScore: 2830, hunts: 2, overtime: 1 });
    await api.agentSave({ ...result,
      map: [{ ...zone, enemies: [playerKey], exits: [{ ...gate, secret: playerKey }] }],
      samples: [{ tick: 0, action: baseline, observation: {
        ...observation, navigation: { zone: "PORT", seed: playerKey, exits: [{ ...exit, target: playerKey }] },
        assault: { overtime: 1, hunt: { ...hunt, path: playerKey } },
      } }],
    });
    const { home, session } = paths();
    assert.equal(json(join(home, "best.json")).score, 3210);
    assert.equal(json(join(session, "status.json")).completed, 1);
    const saved = json(join(session, "episodes.jsonl"));
    assert.equal(saved.verifiedSprint, 2830);
    assert.deepEqual(saved.map, [{ ...zone, exits: [gate] }]);
    assert.deepEqual(saved.samples[0].observation.navigation, { zone: "PORT", exits: [exit] });
    assert.deepEqual(saved.samples[0].observation.assault, { overtime: 1, hunt });
    assert.ok(!JSON.stringify(saved).includes(playerKey));
    await api.agentStop("completed");
  });
});

test("unconfirmed local results preserve public evidence but cannot displace verified best", async t => {
  const paths = sandbox(t);
  await drive({ ...rankedOpts(), session: "verified" }, async api => {
    await api.agentSetup();
    await attempt(api, 1, 96, true);
    await api.agentStop("completed");
  });
  await drive(rankedOpts(), async api => {
    assert.equal((await api.agentSetup()).playerKey, null);
    const playerKey = json(join(paths().home, "player.json")).key;
    await api.agentBegin(1);
    const result = { ...record(1, 100, true), verified: false, sharedChampion: null, playerKey };
    result.samples = Array.from({ length: 36 }, (_, tick) => ({
      tick, action: baseline, observation: {
        ...observation, privateState: playerKey, token: "test-token",
        perception: {
          ...observation.perception, clearance: 15, elevationDeg: 6,
          nearWall: { ...observation.perception.nearWall, distanceM: 1.3 },
          visibleTargets: [{ pitchOffsetDeg: 4.02, headOnly: true, sizeDeg: 4.1 }],
          visibleOrbs: [{ yawOffsetDeg: 12.1, name: "Bloodlust", sizeDeg: 5 }],
        },
      },
    }));
    result.standing.top[0].secret = playerKey;
    await api.agentSave(result);
    await api.agentStop("completed");
    const { home, session } = paths();
    assert.equal(json(join(home, "best.json")).score, 96);
    const log = readFileSync(join(session, "episodes.jsonl"), "utf8");
    assert.ok(!log.includes(playerKey) && !log.includes("test-token"));
    const last = JSON.parse(log.trim().split("\n").at(-1));
    assert.equal(last.verified, false);
    assert.equal(last.samples.length, 24);
    assert.equal(last.samples.at(-1).tick, 35);
    assert.deepEqual(last.samples[0].observation.perception, observation.perception);
    assert.equal(last.score, 100);
  });
});

test("a failed edit falls back for one life and allows a correction on the next one", async t => {
  const paths = sandbox(t);
  t.mock.method(console, "warn", () => {});
  const bad = [
    "export ?",
    "export const style = { precision: 2 };",
    "export function decide() { return { targetId: 1 }; }",
    "export function decide() { return { fire: 123 }; }",
    "export function decide() { return { lookYawDelta: 185 }; }",
    "export function decide() { return new Promise(() => {}) }",
  ];
  await drive(opts("--policy", "trial.mjs"), async api => {
    await api.agentSetup();
    for (const [index, code] of bad.entries()) {
      writeFileSync("trial.mjs", code);
      assert.equal((await api.agentBegin(index + 1)).custom, true);
      assert.equal(await api.agentDecide(observation, baseline, { tick: 0 }), null);
      assert.equal(await api.agentDecide(observation, baseline, { tick: 1 }), null);
      await api.agentSave(record(index + 1));
    }
    writeFileSync("trial.mjs", "export function decide() { return { moveZ: .9 }; }");
    assert.equal((await api.agentBegin(bad.length + 1)).custom, true);
    assert.equal((await api.agentDecide(observation, baseline, { tick: 0 })).moveZ, .9);
    await api.agentSave(record(bad.length + 1));
    await api.agentStop("completed");
  });
  const history = readFileSync(join(paths().session, "episodes.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(history.length, bad.length + 1);
  assert.ok(history.slice(0, -1).every(row => row.policyError));
  assert.equal(history.at(-1).policyError, null);
});

test("a stuck decision drops busy frames, restarts the same snapshot once and never spends another attempt", async t => {
  const paths = sandbox(t);
  t.mock.method(console, "warn", () => {});
  writeFileSync("slow.mjs", `export function decide(o,b,t) {
    if (t.tick === 0 || t.tick >= 1000) return new Promise(() => {});
    return { moveZ: .1 };
  }`);
  await drive(opts("--policy", "slow.mjs", "--attempts", "1"), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    const stalled = api.agentDecide(observation, baseline, { tick: 0 });
    assert.equal(await api.agentDecide(observation, baseline, { tick: 1 }), null);
    writeFileSync("slow.mjs", "export function decide(){ return {moveZ: .8} }");
    assert.equal(await stalled, null);
    let recovered;
    for (let tick = 2; !recovered && tick < 110; tick++) {
      await new Promise(resolve => setTimeout(resolve, 25));
      recovered = await api.agentDecide(observation, baseline, { tick });
    }
    assert.equal(recovered?.moveZ, .1);
    assert.equal(await api.agentDecide(observation, baseline, { tick: 1000 }), null);
    assert.equal(await api.agentDecide(observation, baseline, { tick: 1001 }), null);
    assert.equal((await api.agentSave({ ...record(1), applied: 1, changed: 1 })).more, false);
    await api.agentStop("completed");
  });
  const { session } = paths();
  const episode = json(join(session, "episodes.jsonl"));
  assert.match(episode.policyError, /250 ms/);
  assert.equal(episode.metrics.controllerBusy, 1);
  assert.equal(episode.metrics.controllerTimeouts, 2);
  assert.equal(episode.metrics.controllerRestarts, 1);
  assert.equal(existsSync(join(session, "best-policies.json")), false);
  assert.equal(json(join(session, "status.json")).completed, 1);
});

test("incomplete, invalid or duplicate results never become evidence", async t => {
  const paths = sandbox(t);
  await assert.rejects(drive(opts(), async api => {
    await api.agentSetup();
    await assert.rejects(api.agentSave(record(1)), /SDK request failed/);
  }), /Unexpected FPS finish/);
  assert.equal(existsSync(join(paths().session, "episodes.jsonl")), false);
  await assert.rejects(drive({ ...opts(), session: "invalid" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await assert.rejects(api.agentSave({ ...record(1), lastRunSummary: { finalScore: 1 } }), /SDK request failed/);
  }), /Incomplete FPS result/);
  await assert.rejects(drive({ ...opts(), session: "repeat" }, async api => {
    await api.agentSetup();
    await attempt(api, 1);
    await assert.rejects(api.agentSave(record(1)), /SDK request failed/);
  }), /Unexpected FPS finish/);
});

test("only an initialized ranked controller can reserve one ticket, without sending its identity to the page", async t => {
  const paths = sandbox(t);
  const sent = [];
  const request = t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return Response.json({
      token: "b".repeat(128), seed: 738, day: "2026-12-30", tag: "abcd1234", standing: { top: [] }, ignored: "not a ticket",
    });
  });
  await drive(rankedOpts("--model", "Claude Opus 4.6"), async (api, { calls, frame, page }) => {
    const setup = await api.agentSetup();
    const identity = json(join(paths().home, "player.json")).key;
    assert.equal(setup.playerKey, null);
    assert(!JSON.stringify(setup).includes(identity));
    await api.agentBegin(1);
    await assert.rejects(calls.agentTicket({ page, frame: { ...frame } }), /Inactive/);
    assert.equal(request.mock.callCount(), 0);
    const ticket = await api.agentTicket();
    assert.equal(ticket.seed, 738);
    assert(!JSON.stringify(ticket).includes(identity));
    assert(!("ignored" in ticket));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, origin + "/api/agent");
    assert.equal(sent[0].init.headers.origin, origin);
    assert.equal(sent[0].init.redirect, "error");
    assert.equal(sent[0].body.name, setup.name);
    assert.equal(sent[0].body.model, "Claude Opus 4.6");
    assert.ok(sent[0].body.key === identity);
    await api.agentStop("stopped");
  });
  await assert.rejects(drive({ ...rankedOpts(), session: "repeated" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await api.agentTicket();
    await assert.rejects(api.agentTicket(), /SDK request failed/);
  }), /No ranked admission/);
  assert.equal(request.mock.callCount(), 2);
  await assert.rejects(drive({ ...opts(), session: "local" }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    await assert.rejects(api.agentTicket(), /SDK request failed/);
  }), /No ranked admission/);
  assert.equal(request.mock.callCount(), 2);
});

test("only an explicit full day suppresses repeated SDK starts, never beyond midnight or across sites", async t => {
  const paths = sandbox(t);
  const launch = async (session, expected, site = origin) => drive({ ...rankedOpts(), session, origin: site }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    assert.equal(await api.agentTicket(), expected);
    await api.agentStop("stopped");
  });
  let now = Date.parse("2026-12-30T23:59:40Z");
  t.mock.method(Date, "now", () => now);
  let code = "limited", seconds = "60";
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ code }, {
    status: 429, headers: { "retry-after": seconds },
  }));
  await launch("temporary", "unavailable");
  code = "daily_limit";
  seconds = "invalid";
  await launch("invalid", "daily_limit");
  seconds = "60";
  await launch("full", "daily_limit");
  const path = join(paths().home, "ranked-full.json");
  assert.deepEqual(json(path), { season: profile.balanceSeason, until: Date.parse("2026-12-31T00:00:00Z") });
  await launch("again", "daily_limit");
  assert.equal(request.mock.callCount(), 3);
  await launch("other", "daily_limit", "https://other.invalid");
  assert.equal(request.mock.callCount(), 4);
  now += 20_000;
  await launch("newday", "daily_limit");
  assert.equal(request.mock.callCount(), 5);
  now += 60_000;
  await launch("recheck", "daily_limit");
  writeFileSync(path, "{");
  await launch("damaged", "daily_limit");
  assert.equal(request.mock.callCount(), 7);
});

test("the SDK reuses only the current origin and day's public course across browser launches", async t => {
  const paths = sandbox(t);
  const requested = [];
  let time = Date.parse("2026-12-30T20:00:00Z");
  t.mock.method(Date, "now", () => time);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requested.push({ url, init });
    return Response.json({ day: new Date(time).toISOString().slice(0,10), seed: 738, season: profile.balanceSeason, junk: "drop" });
  });
  const launch = async (session, site = origin) => drive({ ...opts(), session, origin: site }, async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    const [a,b] = await Promise.all([api.agentCourse(), api.agentCourse()]);
    assert.deepEqual(a, b);
    assert.equal(a.seed, 738);
    assert.equal(a.day, new Date(time).toISOString().slice(0, 10));
    assert.deepEqual(Object.keys(a).sort(), ["day","season","seed"]);
    await api.agentStop("stopped");
  });
  await launch("one");
  await launch("two");
  assert.equal(requested.length, 1);
  assert.equal(requested[0].url, origin + "/api/agent/course");
  assert.equal(requested[0].init.body, undefined);
  assert.equal(requested[0].init.redirect, "error");
  assert.equal(Object.hasOwn(json(join(paths().home, "course.json")), "junk"), false);
  time += 86400000;
  await launch("three");
  await launch("four", "https://other.invalid");
  assert.equal(requested.length, 3);
});

test("a policy runs without Node, driver APIs, network globals or module imports", async t => {
  sandbox(t);
  writeFileSync("private.mjs", `export function decide(o) {
    const isolated = [typeof process, typeof Buffer, typeof fetch, typeof require, typeof WebSocket, typeof window]
      .every(type => type === "undefined");
    return { fire: isolated && o.gameplay.alive, lookYawDelta: 0 };
  }`);
  await drive(opts("--policy","private.mjs"), async api => {
    await api.agentSetup();
    await api.agentBegin(1);
    assert.equal((await api.agentDecide(observation, baseline, { tick: 0 })).fire, true);
    await api.agentStop("stopped");
  });
  writeFileSync("private.mjs", 'import * as fs from "node:fs"; export function decide(){return {fire:!!fs}}');
  await assert.rejects(drive({ ...opts("--policy","private.mjs","--ranked"), session: "native" }, async api => {
    await api.agentSetup();
    await assert.rejects(api.agentBegin(1), /SDK request failed/);
  }), /Ranked policy could not load/);
});
