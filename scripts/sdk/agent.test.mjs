import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseOptions, run } from "../../apps/client/public/agent.mjs";


const origin = "http://127.0.0.1:5174";
const opts = (...args) => parseOptions(["--url", origin, "--session", "fixture", "--headless", ...args]);
const json = path => JSON.parse(readFileSync(path, "utf8"));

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
  page.evaluate = async fn => {
    globalThis.window = page.window;
    try { return fn(); }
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
    assert.deepEqual([...query.keys()], ["autostart", "name", "driver"]);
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

const profile = { profileId: "desktop-agent", tuningRevision: "bazaar-fps-v2-r1", balanceSeason: "bazaar-fps-v2" };
const observation = {
  contract: "public-agent-v1", apiVersion: 1, runtimeReady: true, gameplay: { alive: true, gameOverVisible: false },
  health: 72, ammo: { mag: 17, reserve: 77, reloading: false }, score: { current: 30 }, profile,
  perception: {
    movementBlocked: false,
    nearWall: { left: true, front: false, right: false },
    visibleTargets: [{ id: "target-1", yawOffsetDeg: -10, pitchOffsetDeg: 4, size: "small" }],
    visibleOrbs: [{ yawOffsetDeg: 12, pitchOffsetDeg: -4 }],
  },
};
const baseline = { moveX: .23, moveZ: .47, lookYawDelta: -10, lookPitchDelta: 4, fire: true };

function record(attempt, score = 96) {
  return {
    attempt, profile, tactic: "Fixture", style: { precision: .82 }, applied: 0, changed: 0, verified: true,
    metrics: { peakKillsPer10s: 6, damageTaken: 129, blockedTicks: 30, pickups: 4, decisions: 320 },
    sharedChampion: { holderName: "Rook", score: 200 },
    standing: { day: "2026-12-29", top: [{ score, name: "Ace", tag: "abcd1312" }], rank: 2, personalBest: score },
    lastRunSummary: {
      endReason: "death", deathCause: "enemy-fire", survivalTimeS: 28.1,
      kills: 12, headshots: 5, finalScore: score, shotsFired: 88, shotsHit: 44, accuracy: 50,
    },
  };
}

async function attempt(api, number, score) {
  assert.equal((await api.agentBegin(number)).custom, false);
  return api.agentSave(record(number, score));
}

test("the SDK requires a deployment origin, keeps paths local and cannot stretch the budget", () => {
  const options = opts();
  assert.equal(options.limit, 15);
  assert.equal(options.minutes, 20);
  assert.equal(opts("--coach", "--minutes", "2").coach, true);
  for (const url of ["https://site.invalid", "http://localhost", "http://[::1]:3000"]) {
    assert.equal(parseOptions(["--url", url, "--session", "x"]).origin, url);
  }
  for (const url of ["http://site.invalid", "https://site.invalid/a", "https://x@site.invalid", "file:///tmp",
    "https://site.invalid/#fragment", "https://site.invalid/?q=1", "https://site.invalid/?", "http://localhost.invalid"]) {
    assert.throws(() => parseOptions(["--url", url, "--session", "x"]));
  }
  for (const args of [["--attempts", "0"], ["--attempts", "16"], ["--minutes", "21"], ["--minutes", "NaN"],
    ["--minutes", "1.5"], ["--policy", "bad.js"], ["--name", "<b>x"], ["--stop", "--resume"]]) {
    assert.throws(() => opts(...args));
  }
  assert.throws(() => parseOptions(["--url", origin, "--session", "../other"]));
});

test("only the selected top frame gets this origin's saved identity and best completed run", async t => {
  const paths = sandbox(t);
  const options = opts("--attempts", "2", "--name", "Ace");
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
    identity = setup.playerKey;
    assert.ok(/^[a-f0-9]{64}$/.test(identity));
    assert.equal(setup.version, 1);
    assert.equal(setup.name, "Ace");
    assert.equal(setup.previous, undefined);
    assert.equal((await attempt(api, 1)).more, true);
    assert.equal((await attempt(api, 2, 73)).more, false);
    await api.agentStop("completed");
  });
  const { home, session } = paths();
  const evidence = readFileSync(join(session, "episodes.jsonl"), "utf8");
  assert.equal(evidence.trim().split("\n").length, 2);
  assert.ok(!evidence.includes(identity));
  assert.ok(!JSON.stringify(console.log.mock.calls.map(call => call.arguments)).includes(identity));
  assert.ok(!readFileSync(join(session, "status.json"), "utf8").includes(identity));
  if (process.platform !== "win32") assert.equal(statSync(join(home, "player.json")).mode & 0o077, 0);
  await assert.rejects(run(options), /already used/);
  await drive({ ...options, name: undefined, session: "again" }, async api => {
    const setup = await api.agentSetup();
    assert.equal(setup.name, "Ace");
    assert.ok(setup.playerKey === identity);
    assert.equal(setup.previous.score, 96);
    assert.deepEqual(setup.previous.style, { precision: .82 });
    await api.agentStop("stopped");
  });
  await drive({ ...options, origin: "https://different.invalid" }, async api => {
    const setup = await api.agentSetup();
    assert.ok(setup.playerKey !== identity);
    assert.equal(setup.previous, undefined);
  });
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
      assert.deepEqual(await api.agentDecide(observation, baseline, { tick: 0 }),
        { ...baseline, moveZ: i === 2 ? -.6 : -.3, lookPitchDelta: 2 });
      assert.equal(await api.agentDecide(observation, baseline, { tick: 1 }), null);
      await api.agentSave({ ...record(i), tactic: plan.tactic, applied: 1, changed: 1 });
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
  await drive(opts(), async api => {
    await api.agentSetup();
    await attempt(api, 1, 120);
    await api.agentBegin(2);
    const result = record(2, 41);
    result.style = {};
    result.standing.day = "2026-12-30";
    await api.agentSave(result);
    await api.agentStop("completed");
  });
  const { home } = paths();
  assert.equal(json(join(home, "best.json")).score, 120);
  assert.equal(json(join(home, "daily.json")).score, 41);
  await drive({ ...opts(), session: "next" }, async api => {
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

test("unconfirmed local results preserve public evidence but cannot displace verified best", async t => {
  const paths = sandbox(t);
  await drive(opts(), async api => {
    const { playerKey } = await api.agentSetup();
    await attempt(api, 1);
    await api.agentBegin(2);
    const result = { ...record(2, 100), verified: false, sharedChampion: null, playerKey };
    result.samples = Array.from({ length: 36 }, (_, tick) => ({
      tick, action: baseline, observation: {
        ...observation, privateState: playerKey, token: "test-token",
        perception: {
          ...observation.perception, clearance: 15, elevationDeg: 6,
          nearWall: { ...observation.perception.nearWall, distanceM: 1.3 },
          visibleTargets: [{ ...observation.perception.visibleTargets[0], pitchOffsetDeg: 4.02, headOnly: true, sizeDeg: 4.1 }],
          visibleOrbs: [{ ...observation.perception.visibleOrbs[0], yawOffsetDeg: 12.1, name: "Bloodlust", sizeDeg: 5 }],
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
      await api.agentBegin(index + 1);
      assert.equal(await api.agentDecide(observation, baseline, { tick: 0 }), null);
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
