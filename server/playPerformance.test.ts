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
  for (const headers of [{ origin: "" }, { origin: "https://example.com" }, { dnt: "1" }, { "sec-gpc": "1" }]) {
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
