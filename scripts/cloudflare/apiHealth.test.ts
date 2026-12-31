import assert from "node:assert/strict";
import test from "node:test";
import { ApiHealth, operation } from "./apiHealth.js";

test("separate quotas for timed submissions, reads and admissions use only fixed labels", () => {
  const request = new Request("https://local.test/?private", { method: "POST" });
  assert.equal(operation("/api/agent", request), "agent");
  assert.equal(operation("/api/agent", new Request(request.url)), "agent-board");
  request.headers.set("x-clawd-finish", "1");
  assert.equal(operation("/api/agent", request), "agent-finish");
  assert.equal(operation("/api/agent/course", request), "course");
  assert.equal(operation("/api/not-public", request), "other");
  assert.notEqual(operation("/api/run/finish", request), operation("/api/run/start", request));
});

test("health alerts are bounded per operation per minute and identify slow and invalid runs separately", t => {
  const log = t.mock.method(console, "info", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const status = new ApiHealth();
  for (let i = 0; i < 20; i++) {
    status.observe("human-finish", i < 2 ? 422 : 200, 10, 0);
    status.observe("agent-finish", 200, i < 4 ? 10000 : 2500, 0);
  }
  assert.equal(warn.mock.callCount(), 2);
  assert.equal(warn.mock.calls[0]!.arguments[2].unverified, 2);
  assert.equal(warn.mock.calls[1]!.arguments[2].slow, 4);
  for (let i = 0; i < 500; i++) status.observe("human-finish", 503, 20, 0);
  assert.equal(warn.mock.callCount(), 2);
  status.observe("human-finish", 503, 20, 60000);
  assert.equal(warn.mock.callCount(), 3);
  assert.equal(log.mock.calls[0]!.arguments[2].errors, 500);
  for (let i = 0; i < 800; i++) status.observe("course", 200, 5, 60000);
  assert.equal(warn.mock.callCount(), 4);
  assert.equal(warn.mock.calls[3]!.arguments[2].total, 250);
});
