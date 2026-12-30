import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { AGENT_SEASON, packControl, unpackControl, type Ticket } from "../../apps/shared/agentRanked.js";
import { handleAgentRequest, AGENT_MAX_BYTES } from "./api.js";
import { createMemoryAgentStore } from "./store.js";
import { handleCloudflareApi } from "../cloudflareApi.js";
import { handleSharedChampionRunStartRequest, handleSharedChampionRunFinishRequest } from "../highScoreRunApi.js";
import { createInMemorySharedChampionStore } from "../highScoreStoreImpl.js";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../../apps/shared/gameplayProfile.js";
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
  // Only the disposable store uses the seed that produced this browser recording.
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
  for (const extra of [{ score: 1 }, { kills: 1 }, { elapsedMs: 1000 }, { seed: 1 }, { key }]) {
    assert.equal((await send({ ...submit, ...extra })).status, 400);
  }
  for (const invalid of [[0,0,0,0,16], [0,0,0,0,-1], [null,0,0,0,0], [1.1,0,0,0,0], [0,0,1800001,0,0],
    [10001,0,0,0,0], [0,0,0,0,0,0], [], null]) {
    assert.equal((await send({ ...submit, tape: [invalid] })).status, 400);
  }
  const response = await send(submit);
  assert.equal(response.status, 200);
  const confirmed = await response.json() as { result: { score: number }; standing: object };
  const row = { name: "Rook", tag, score: 1642 };
  assert.equal(confirmed.result.score, row.score);
  assert.deepEqual(confirmed.standing, {
    day: "2026-12-01", top: [row], rank: 1, personalBest: 1642, dailyBest: 1642, record: row,
  });
  assert.deepEqual(await (await send(submit)).json(), confirmed);
  assert.equal((await send({ ...submit, tape: fixture.slice(1) })).status, 409);
  assert.deepEqual(await (await board()).json(), {
    day: "2026-12-02", top: [], rank: null, personalBest: null, dailyBest: null, record: row,
  });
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
  advance(301_000);
  assert.equal((await send(body)).status, 410);
  assert.equal((await (await board()).json() as { record: unknown }).record, null);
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
