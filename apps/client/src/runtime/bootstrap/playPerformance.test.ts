import assert from "node:assert/strict";
import test from "node:test";
import { PLAY_ORIGIN } from "../../../../shared/playPerformance";
import { GRAPHICS_FAILED, GRAPHICS_LOST, GRAPHICS_UNAVAILABLE, LaunchError, STARTUP_TIMEOUT } from "./launchError";
import { canReportPlay, PlayPerformance } from "./playPerformance";

test("only normal production menu visits are eligible, with both privacy signals honored", () => {
  const empty = new URLSearchParams();
  assert.equal(canReportPlay("https://play.clawdstrike.workers.dev", empty, {}), true);
  for (const origin of [
    "http://localhost:5174", "https://preview.vercel.app", "https://clawd-strike.vercel.app",
    "https://preview.clawdstrike.workers.dev", PLAY_ORIGIN + ".example.org",
  ]) {
    assert.equal(canReportPlay(origin, empty, {}), false);
  }
  for (const browser of [{ globalPrivacyControl: true }, { doNotTrack: "1" }, { doNotTrack: " Yes " },
    { doNotTrack: "0, 1" }, { webdriver: true }, { userAgent: "Claude/1" }]) {
    assert.equal(canReportPlay(PLAY_ORIGIN, empty, browser), false);
  }
  for (const query of ["mode=agent", "autostart=human", "qa=1", "qaProfile=a", "shot=a", "perf=1", "debug=1", "gfx=high"]) {
    assert.equal(canReportPlay(PLAY_ORIGIN, new URLSearchParams(query), {}), false);
  }
  assert.equal(canReportPlay(PLAY_ORIGIN, new URLSearchParams("mode=human&name=Private"), {}), true);
});

test("one anonymous combined report after five active seconds, including slow frames but excluding pauses", t => {
  const post = t.mock.method(globalThis, "fetch", async () => new Response());
  const page = new PlayPerformance();
  page.prepared(40000);
  page.prepared(12340); // Previous preparation discarded by a mode switch.
  page.revealed(600);
  for (let i = 0; i <= 100; i++) page.frame(i * 20);
  page.frame(null);
  page.frame(90000);
  assert.equal(post.mock.callCount(), 0);
  for (let i = 1; i <= 180; i++) page.frame(90000 + i * 20);
  page.flush();
  assert.equal(post.mock.callCount(), 1);
  const [url, init] = post.mock.calls[0]!.arguments;
  assert.equal(url, "/api/performance");
  assert.deepEqual(init, {
    method: "POST", mode: "same-origin", credentials: "omit", redirect: "error",
    referrer: "", keepalive: true, headers: { "Content-Type": "application/json" },
    body: JSON.stringify(["ready", "10-20s", "<1s", "45-54"]),
  });
});

test("short play and context loss are bounded across retries even if reporting is blocked", t => {
  const post = t.mock.method(globalThis, "fetch", async () => { throw new Error("blocked"); });
  const page = new PlayPerformance();
  page.flush();
  for (let i = 0; i < 10; i++) {
    page.prepared(60000);
    page.revealed(5100);
    page.frame(0);
    page.frame(4000);
    page.failure(new LaunchError(GRAPHICS_LOST, "Private"));
    page.flush();
  }
  assert.deepEqual(post.mock.calls.map(call => call.arguments[1]?.body), [
    '["ready","40s+","5-10s","short"]', '["failed","context-lost"]',
  ]);
});

test("failures use fixed categories and never send driver or error details", t => {
  const post = t.mock.method(globalThis, "fetch", async () => new Response());
  for (const banner of [GRAPHICS_UNAVAILABLE, GRAPHICS_FAILED, STARTUP_TIMEOUT, "Private"]) {
    new PlayPerformance().failure(new LaunchError(banner, "Driver"));
  }
  assert.deepEqual(post.mock.calls.map(call => call.arguments[1]?.body), [
    '["failed","webgl"]', '["failed","first-draw"]', '["failed","timeout"]', '["failed","startup"]',
  ]);
});

test("a fatal game loop stop shares the single failure allowance with graphics and launch errors", t => {
  const post = t.mock.method(globalThis, "fetch", async () => new Response());
  const page = new PlayPerformance("desktop");
  page.loopStopped();
  page.loopStopped();
  page.failure(new LaunchError(GRAPHICS_LOST, "Private"));
  assert.deepEqual(post.mock.calls.map(c => c.arguments[1]?.body), ['["failed","loop-stopped","desktop"]']);
});

test("mobile and desktop report bounded tail latency and stalls once with no hidden intervals", t => {
  const post = t.mock.method(globalThis, "fetch", async () => new Response());
  const page = new PlayPerformance("mobile");
  page.prepared(3600);
  page.revealed(1400);
  for (let i = 0; i <= 200; i++) page.frame(i * 20);
  page.frame(null);
  page.frame(27000);
  for (let i = 1; i <= 10; i++) page.frame(27000 + i * 100, 0.9);
  page.flush();
  page.failure(new LaunchError(GRAPHICS_LOST));
  const early = new PlayPerformance("desktop");
  early.revealed(10);
  early.flush();
  assert.deepEqual(post.mock.calls.map(c => c.arguments[1]?.body), [
    '["ready","3-5s","1-3s","30-44","mobile","18-25","51-100","6+","below1x"]',
    '["failed","context-lost","mobile"]',
    '["ready","<1s","<1s","short","desktop","short","short","short","unknown"]',
  ]);
});
