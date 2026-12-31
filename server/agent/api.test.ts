import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { AGENT_SEASON, SPRINT_ACTIONS, type Receipt, packControl, unpackControl, type Ticket, type Control } from "../../apps/shared/agentRanked.js";
import { finishAgentRun, handleAgentCourse, handleAgentRequest, AGENT_MAX_BYTES } from "./api.js";
import { createMemoryAgentStore, TTL_MS, type AgentStore } from "./store.js";
import { handleCloudflareApi } from "../cloudflareApi.js";
import { replayAgentRun } from "./simulation.js";
import { handleSharedChampionRunStartRequest, handleSharedChampionRunFinishRequest } from "../highScoreRunApi.js";
import { createInMemorySharedChampionStore } from "../highScoreStoreImpl.js";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../../apps/shared/gameplayProfile.js";
import extended from "./fixtures/seed-738-overtime.json" with { type: "json" };
import fixture from "./fixtures/seed-738.json" with { type: "json" };

const origin = "https://game.example";
const url = origin + "/api/agent";
const headers = { origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2.2" };
const key = randomBytes(32).toString("hex");
const start = { op: "start", key, name: "Rook" };
const post = (data: object) => new Request(url, { method: "POST", headers, body: JSON.stringify(data) });

function game() {
  let now = Date.parse("2026-12-01T23:59:45Z");
  const store = createMemoryAgentStore(() => now);
  // Only the disposable store uses the synthetic v5 fixture seed.
  const captured = { ...store, start: (input: Parameters<typeof store.start>[0]) => store.start({ ...input, seed: 738 }) };
  return {
    send: (cmd: object) => handleAgentRequest(post({ season: AGENT_SEASON, ...cmd }), captured, now),
    board: () => handleAgentRequest(new Request(url), captured, now),
    advance: (ms: number) => { now += ms; },
  };
}

test("all held controls and edge commands round-trip at the precision used by both simulators", () => {
  const command = { moveX: -.25, moveZ: .37, lookPitchDelta: -.1498, lookYawDelta: 29.2345,
    jump: true, crouch: false, fire: true, reload: false };
  assert.deepEqual(unpackControl(packControl(command)), command);
  assert.deepEqual(packControl({}), [0, 0, 0, 0, 0]);
});

test("the server alone scores a full recorded FPS assault and preserves its day over midnight", async () => {
  const { send, board, advance } = game();
  const begin = await send(start);
  assert.equal(begin.status, 200);
  assert.equal(begin.headers.get("cache-control"), "no-store");
  const { token, tag, standing } = await begin.json() as Ticket;
  assert.equal(standing.personalBest, null);
  const submit = { op: "finish", token, tape: fixture };
  assert.equal((await send(submit)).status, 425);
  advance(120_000);
  for (const extra of [{ score: 1 }, { kills: 1 }, { elapsedMs: 1000 }, { seed: 1 }, { key }, { model: "Changed" }]) {
    assert.equal((await send({ ...submit, ...extra })).status, 400);
  }
  for (const invalid of [[0,0,0,0,32], [0,0,0,0,16.5], [0,0,0,0,-1], [null,0,0,0,0], [1.1,0,0,0,0], [0,0,1800001,0,0],
    [10001,0,0,0,0], [0,0,0,0,0,0], [], null]) {
    assert.equal((await send({ ...submit, tape: [invalid] })).status, 400);
  }
  const response = await send(submit);
  assert.equal(response.status, 200);
  const confirmed = await response.json() as Receipt;
  const row = { name: "Rook", tag, score: 2059 };
  assert.equal(confirmed.result.score, row.score);
  assert.equal(confirmed.result.pace?.length, 121);
  assert.equal(confirmed.result.pace?.at(-1), row.score);
  assert.equal(confirmed.result.qualified, false);
  assert.equal((await send({ op: "overtime", token, tape: [...fixture, extended.at(-1)] })).status, 409);
  assert.deepEqual(confirmed.standing, {
    day: "2026-12-01", top: [row], rank: 1, personalBest: 2059, dailyBest: 2059, record: row,
    personalPace: confirmed.result.pace, sprintBest: 2059, sprintRecord: row,
  });
  assert.deepEqual(await (await send(submit)).json(), confirmed);
  assert.equal((await send({ ...submit, tape: fixture.slice(1) })).status, 409);
  assert.deepEqual(await (await board()).json(), {
    day: "2026-12-02", top: [], rank: null, personalBest: null, dailyBest: null, record: row,
    sprintBest: null, sprintRecord: row,
  });
});

test("only an exact qualified sprint can be extended on the original ticket and day", async () => {
  const { send, board, advance } = game();
  const { token, tag } = await (await send({ ...start, model: " Claude  Sonnet 4.6 " })).json() as Ticket;
  const sprint = { op: "finish", token, tape: extended.slice(0, SPRINT_ACTIONS) };
  const whole = { op: "overtime", token, tape: extended };
  advance(120_000);
  assert.equal((await send(whole)).status, 409);
  assert.equal((await send({ ...sprint, op: "overtime" })).status, 400);
  assert.equal((await send({ ...whole, op: "finish" })).status, 400);
  const bank = await (await send(sprint)).json() as Receipt;
  const row = { name: "Rook", tag, score: 5626, model: "Claude Sonnet 4.6" };
  assert.equal(bank.result.qualified, true);
  assert.equal(bank.result.score, row.score);
  assert.deepEqual(bank.standing.record, row);
  assert.deepEqual(bank.standing.sprintRecord, row);
  assert.equal((await send({ ...whole, model: "Changed" })).status, 400);
  assert.equal((await send(whole)).status, 425);
  advance(60_000);
  const altered = structuredClone(extended);
  altered[0]![0] = 1;
  assert.equal((await send({ ...whole, tape: altered })).status, 409);
  assert.deepEqual((await (await board()).json() as Receipt["standing"]).record, row);
  const final = await (await send(whole)).json() as Receipt;
  const record = { ...row, score: 9924 };
  assert.equal(final.result.score, record.score);
  assert.equal(final.result.sprintScore, row.score);
  assert.equal(final.result.overtime, 3);
  assert.deepEqual(final.standing, {
    day: "2026-12-01", top: [record], rank: 1, dailyBest: 9924, personalBest: 9924, record,
    personalPace: bank.result.pace, sprintBest: 5626, sprintRecord: row,
  });
  assert.deepEqual(await (await send(whole)).json(), final);
  assert.deepEqual((await (await send(sprint)).json() as Receipt).result, bank.result);
  assert.equal((await send({ ...whole, tape: extended.slice(0, -1) })).status, 409);
  const publicBoard = await (await board()).json() as Receipt["standing"];
  assert.deepEqual(publicBoard, {
    day: "2026-12-02", top: [], rank: null, dailyBest: null, personalBest: null, record,
    sprintBest: null, sprintRecord: row,
  });
});

test("only a bounded, moderated public model label is allowed on ranked starts", async () => {
  const { send } = game();
  for (const model of [null, 123, {}, "", "  ", "-hidden", "bad\nlabel", "<tag>", "a".repeat(41), "LongModelLabelHere+shit"]) {
    assert.equal((await send({ ...start, model })).status, 400);
  }
  assert.equal((await send({ ...start, model: "Gemini 3 Pro", seed: 1 })).status, 400);
  for (const model of ["GPT-5.3 Codex", "Gemini 3 Pro", "a".repeat(40)]) {
    assert.equal((await send({ ...start, model })).status, 200);
  }
});

test("an incomplete overtime recording can never erase the banked sprint or be retried with new inputs", async () => {
  const { send, advance } = game();
  const { token } = await (await send(start)).json() as Ticket;
  advance(180_000);
  const sprint = { op: "finish", token, tape: extended.slice(0, SPRINT_ACTIONS) };
  const extra = { op: "overtime", token, tape: extended.slice(0, -1) };
  const bank = await (await send(sprint)).json() as Receipt;
  assert.equal((await send(extra)).status, 422);
  assert.equal((await send(extra)).status, 422);
  assert.equal((await send({ ...extra, tape: extended })).status, 409);
  assert.deepEqual(await (await send(sprint)).json(), bank);
  const { standing } = await (await send(start)).json() as Ticket;
  assert.equal(standing.personalBest, 5626);
  assert.equal(standing.sprintBest, 5626);
  assert.deepEqual(standing.personalPace, bank.result.pace);
});

test("ranked replay refuses sustained turns even when each individual yaw and fire flag is legal", async () => {
  const { send, board, advance } = game();
  for (const signs of [[1, 1, 1, 1], [-1, -1, -1, -1], [1, -1, 1, -1]]) {
    const { token } = await (await send(start)).json() as Ticket;
    const tape = fixture.map((row, i) => i < signs.length ? [0, 0, 675000 * signs[i]!, 0, 1] : row);
    advance(120_000);
    assert.equal((await send({ op: "finish", token, tape })).status, 422);
    assert.equal((await (await board()).json() as { record: unknown }).record, null);
  }
});

test("incomplete runs, revoked tickets and invalid identities leave no rank", async () => {
  const { send, board, advance } = game();
  for (const extra of [{ name: " " }, { name: "R".repeat(16) }, { key: "short" }, { season: "stale" }, { seed: 1 }]) {
    assert.equal((await send({ ...start, ...extra })).status, 400);
  }
  const open = async () => (await (await send(start)).json() as Ticket).token;
  const first = await open();
  const token = await open();
  const body = { op: "finish", token, tape: fixture.slice(0, 2) };
  advance(10_000);
  assert.equal((await send({ ...body, token: "a".repeat(128) })).status, 400);
  assert.equal((await send({ ...body, token: first })).status, 410);
  assert.equal((await send(body)).status, 422);
  assert.equal((await send(body)).status, 422);
  advance(TTL_MS + 1);
  assert.equal((await send(body)).status, 410);
  assert.equal((await (await board()).json() as { record: unknown }).record, null);
});

test("marked finishes survive a full start bucket without allowing extra starts", async () => {
  let now = Date.parse("2026-12-31T00:00:00Z");
  const db = createMemoryAgentStore(() => now);
  let starts = 0;
  const recorded: AgentStore = { ...db, start(input) { starts++; return db.start({ ...input, seed: 738 }); } };
  const send = (body: object, marker?: string) => {
    const req = post({ season: AGENT_SEASON, ...body });
    req.headers.set("x-forwarded-for", "192.0.2.218");
    if (marker !== undefined) req.headers.set("x-clawd-finish", marker);
    return handleAgentRequest(req, recorded, now);
  };
  for (const marker of ["1", "0", "", "1, 1"]) assert.equal((await send(start, marker)).status, 400);
  assert.equal(starts, 0);
  const { token } = await (await send(start)).json() as Ticket;
  for (let i = 1; i < 120; i++) assert.equal((await send({})).status, 400);
  assert.equal((await send(start)).status, 429);
  assert.equal((await send(start, "1")).status, 400);
  now += 180_000;
  const sprint = { op: "finish", token, tape: extended.slice(0, SPRINT_ACTIONS) };
  assert.equal((await send(sprint)).status, 429);
  assert.equal((await send(sprint, "1")).status, 200);
  const overtime = await send({ op: "overtime", token, tape: extended }, "1");
  assert.equal(overtime.status, 200);
  assert.equal((await overtime.json() as Receipt).result.score, 9924);
  assert.equal(starts, 1);
});

test("the deployed API requires HTTPS, same origin, a real edge address, bounded JSON and configured storage", async () => {
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  const refuse = (r: Request, db = "postgres://localhost:1/clawdstrike_test") =>
    handleCloudflareApi(r, db, () => assert.fail("Unexpected database pool"));
  const send = (changes: Record<string, string>, body = "{}") =>
    refuse(new Request(url, { method: "POST", headers: { ...headers, ...changes }, body }));
  assert.equal((await refuse(new Request("http://game.example/api/agent"))).status, 403);
  assert.equal((await refuse(new Request(url), "")).status, 503);
  assert.equal((await refuse(new Request(url, { method: "PUT" }))).status, 405);
  assert.equal((await send({ origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await send({ "cf-connecting-ip": "" })).status, 400);
  assert.equal((await send({ "content-type": "application/jsonp" })).status, 415);
  assert.equal((await send({}, "a".repeat(AGENT_MAX_BYTES + 1))).status, 413);
  assert.equal((await send({ "content-length": String(AGENT_MAX_BYTES + 1) })).status, 413);
});

test("legacy public production submissions can no longer issue or settle assault scores", async () => {
  const old = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
    const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
    const store = createInMemorySharedChampionStore();
    const response = await handleSharedChampionRunStartRequest(post({
      ...identity, controlMode: "agent", playerName: "Bot", mapId: "bazaar-map",
    }), store);
    assert.equal(response.status, 400);
    const result = await handleSharedChampionRunFinishRequest(post({
      ...identity, runToken: "test", summary: {
        survivalTimeS: 1, kills: 1, headshots: 0, headshotsPerWave: [0], shotsFired: 1, shotsHit: 1,
        accuracy: 100, finalScore: 5, deathCause: "enemy-fire",
      },
    }), store);
    assert.equal(result.status, 400);
    assert.equal(await store.getChampion(identity), null);
  } finally {
    if (old === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = old;
  }
});

test("the browser keeps its record in a host-only HttpOnly cookie, and SDK identities stay separate", async () => {
  const store = createMemoryAgentStore();
  const browser = () => post({ ...start, key: null, season: AGENT_SEASON });
  const opened = await handleAgentRequest(browser(), store);
  const cookie = opened.headers.get("set-cookie")!;
  assert.ok(/^__Host-clawd-agent=[a-f0-9]{64}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000$/.test(cookie));
  const first = await opened.json() as Ticket;
  assert.ok(!JSON.stringify(first).includes(cookie.slice(19, 75)));
  const next = browser();
  next.headers.set("cookie", "other=x; " + cookie.split(";")[0]);
  assert.equal((await (await handleAgentRequest(next, store)).json() as Ticket).tag, first.tag);
  const sdk = post({ ...start, season: AGENT_SEASON });
  sdk.headers.set("cookie", cookie);
  const separate = await handleAgentRequest(sdk, store);
  assert.equal(separate.headers.has("set-cookie"), false);
  assert.notEqual((await separate.json() as Ticket).tag, first.tag);
});

test("the public course is anonymous and read-only, with the same UTC seed as competition", async () => {
  const now = Date.parse("2026-12-01T23:59:45Z");
  const req = new Request(url + "/course?day=2099-01-01");
  const res = handleAgentCourse(req, now);
  assert.equal(res.headers.get("set-cookie"), null);
  const first = await res.json() as { seed: number };
  const ticket = await (await game().send(start)).json() as Ticket;
  assert.deepEqual(first, { seed: ticket.seed, day: ticket.day, season: AGENT_SEASON });
  assert.deepEqual(await handleAgentCourse(req, now + 12_000).json(), first);
  const tomorrow = await handleAgentCourse(req, now + 16_000).json() as { day: string; seed: number };
  assert.equal(tomorrow.day, "2026-12-02");
  assert.notEqual(tomorrow.seed, first.seed);
  assert.equal(handleAgentCourse(post({})).status, 405);
  // Even without an Agent store or a connection to Postgres, courses work.
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  const response = await handleCloudflareApi(req, "", () => assert.fail("Unexpected database pool"));
  assert.equal(response.status, 200);
});

test("a full day rejects starts without a new identity, board lookup, or retry before UTC midnight", async () => {
  const store: AgentStore = {
    ...createMemoryAgentStore(),
    async start() { return "daily_limit"; },
    async board() { return assert.fail("No board read for denied requests"); },
  };
  const res = await handleAgentRequest(post({ ...start, key: null, season: AGENT_SEASON }), store,
    Date.parse("2026-12-31T23:59:58.500Z"));
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "2");
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal((await res.json() as { code: string }).code, "daily_limit");
});

test("a sealed in-flight replay runs once, rejects changed controls and supports an exact retry", async () => {
  let now = Date.parse("2026-12-30T20:00:00Z");
  const store = createMemoryAgentStore(() => now);
  const ticket = await (await handleAgentRequest(post({ ...start, season: AGENT_SEASON }), store, now)).json() as Ticket;
  now += 120_000;
  let verifications = 0;
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const finish = (tape: number[][]) => handleAgentRequest(
    post({ season: AGENT_SEASON, op: "finish", token: ticket.token, tape }), {
      ...store,
      finish: (hash, encoded) => finishAgentRun(hash, JSON.parse(encoded), store, async (seed, controls) => {
        verifications++;
        assert.equal(seed, ticket.seed);
        assert.deepEqual(controls, fixture);
        await gate;
        return replayAgentRun(738, controls.map(unpackControl));
      }),
    }, now);
  const original = finish(fixture);
  const pending = await finish(fixture);
  assert.equal(pending.status, 425);
  assert.equal(pending.headers.get("retry-after"), "6");
  assert.equal((await finish(fixture.slice(1))).status, 409);
  resume();
  const saved = await original;
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), await (await finish(fixture)).json());
  assert.equal(verifications, 1);
});

test("an interrupted verifier recovers the sealed tape once over HTTP with no new ticket", async () => {
  let now = Date.parse("2026-12-30T23:57:50Z");
  const store = createMemoryAgentStore(() => now);
  const ticket = await (await handleAgentRequest(post({ ...start, season: AGENT_SEASON }), store, now)).json() as Ticket;
  now += 120_000;
  let replays = 0;
  const send = (tape: number[][]) => handleAgentRequest(
    post({ op: "finish", token: ticket.token, season: AGENT_SEASON, tape }), {
      ...store,
      finish: (hash, encoded) => finishAgentRun(hash, JSON.parse(encoded), store, async () => {
        if (++replays === 1) throw Error("Lost process");
        return replayAgentRun(738, (fixture as Control[]).map(unpackControl));
      }),
    }, now);
  await assert.rejects(send(fixture), /Lost process/);
  const pending = await send(fixture);
  assert.equal(pending.status, 425);
  assert.equal(pending.headers.get("x-clawd-reclaim-after"), "40");
  now += 40_000;
  assert.equal((await send(fixture.slice(1))).status, 409);
  const winners = await Promise.all(Array.from({ length: 8 }, () => send(fixture)));
  assert(winners.some(r => r.status === 200));
  assert(winners.every(r => r.status === 425 || r.status === 200));
  const confirmed = await send(fixture);
  assert.equal(confirmed.status, 200);
  const receipt = await confirmed.json() as Receipt;
  assert.equal(receipt.standing.day, ticket.day);
  assert.equal(receipt.result.score, 2059);
  assert.equal((await store.board("2026-12-31")).top.length, 0);
  assert.equal(replays, 2);
});
