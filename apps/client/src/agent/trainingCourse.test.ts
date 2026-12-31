import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_COURSE_ENDPOINT, AGENT_SEASON } from "../../../shared/agentRanked";
import { trainingCourse } from "./trainingCourse";

test("one training agent can repeat 720 two-minute lives without per-life traffic", async t => {
  // One long-running browser, one lookup even with concurrent callers.
  let now = Date.parse("2026-12-30T00:00:00Z");
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    assert.equal(url, AGENT_COURSE_ENDPOINT);
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.body, undefined);
    calls++;
    if (calls > 1) throw Error("offline");
    return Response.json({ day: "2026-12-30", season: AGENT_SEASON, seed: 738 });
  });
  await Promise.all([trainingCourse(), trainingCourse()]);
  for (let life = 0; life < 720; life++) {
    assert.deepEqual(await trainingCourse(), { day: "2026-12-30", seed: 738 });
    now += 120_000;
  }
  assert.equal(calls, 1);
  const tomorrow = await trainingCourse();
  assert.equal(tomorrow.day, "2026-12-31");
  assert.ok(tomorrow.seed > 0 && tomorrow.seed !== 738);
  for (let i = 0; i < 720; i++) assert.deepEqual(await trainingCourse(), tomorrow);
  assert.equal(calls, 2);
});
