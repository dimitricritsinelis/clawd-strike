import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../api/performance.js";
import { PLAY_ORIGIN } from "../apps/shared/playPerformance.js";

function request(body: string, headers: Record<string, string> = {}, query = "") {
  return new Request(PLAY_ORIGIN + "/api/performance" + query, {
    method: "POST", body, headers: {
      origin: PLAY_ORIGIN, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers,
    },
  });
}

test("performance logs only approved aggregate buckets and ignores client metadata", async t => {
  const log = t.mock.method(console, "info", () => {});
  const ready = '["ready","3-5s","<1s","55-89"]';
  assert.equal((await POST(request(ready, { "user-agent": "Private", cookie: "Private" }))).status, 204);
  assert.equal((await POST(request('["failed","webgl"]'))).status, 204);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ["[play-performance] ready preparation=3-5s submit=<1s fps=55-89"],
    ["[play-performance] failed stage=webgl"],
  ]);
});

test("invalid, oversize, cross-origin, and opted-out reports never reach logs", async t => {
  const log = t.mock.method(console, "info", () => {});
  const body = '["failed","webgl"]';
  for (const headers of [{ origin: "" }, { origin: "https://example.com" }, { dnt: "1" }, { "sec-gpc": "1" },
    { dnt: "yes" }, { dnt: "0, YES" }, { "sec-gpc": "0, 1" }]) {
    assert.equal((await POST(request(body, headers))).status, 403);
  }
  assert.equal((await POST(request(body, {}, "?name=Private"))).status, 403);
  assert.equal((await POST(request(body, { "content-type": "text/plain" }))).status, 415);
  assert.equal((await POST(request("a".repeat(129)))).status, 413);
  assert.equal((await POST(request("a".repeat(129), { "content-length": "1" }))).status, 413);
  for (const raw of ["{}", "null", "bad", '["failed","Private"]', '["failed","webgl","Private"]', '["ready","<1s","<1s",44]']) {
    assert.equal((await POST(request(raw))).status, 400);
  }
  assert.equal(log.mock.callCount(), 0);
});

test("caps log volume per instance without client identifiers", async t => {
  t.mock.method(Date, "now", () => 60000);
  const log = t.mock.method(console, "info", () => {});
  const send = () => POST(request('["failed","timeout"]'));
  for (let i = 0; i < 120; i++) assert.equal((await send()).status, 204);
  assert.equal((await send()).status, 429);
  assert.equal(log.mock.callCount(), 120);
});

test("a stopped game loop is a fixed failure category without an exception payload", async t => {
  const log = t.mock.method(console, "info", () => {});
  assert.equal((await POST(request('["failed","loop-stopped","mobile"]'))).status, 204);
  assert.equal((await POST(request('["failed","loop-stopped","mobile","stack trace"]'))).status, 400);
  assert.deepEqual(log.mock.calls.map(c => c.arguments), [["[play-performance] failed stage=loop-stopped device=mobile"]]);
});

test("tail latency metrics accept only consistent anonymous buckets and never arbitrary labels", async t => {
  const log = t.mock.method(console, "info", () => {});
  const valid = '["ready","3-5s","<1s","55-89","mobile","<=17","51-100","1-2","above1x"]';
  assert.equal((await POST(request(valid))).status, 204);
  assert.equal((await POST(request('["failed","timeout","desktop"]'))).status, 204);
  for (const invalid of [valid.replace("mobile", "Private"), valid.replace("51-100", "short"),
    valid.replace("<=17", "101+"), valid.replace("1-2", "unknown"), valid.replace("55-89", "short"),
    '["failed","timeout","private"]', '["failed","timeout","desktop",1]', valid.replace("above1x", "private")]) {
    assert.equal((await POST(request(invalid))).status, 400);
  }
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ["[play-performance] ready preparation=3-5s submit=<1s fps=55-89 device=mobile p95ms=<=17 p99ms=51-100 stalls=1-2 scale=above1x"],
    ["[play-performance] failed stage=timeout device=desktop"],
  ]);
});
