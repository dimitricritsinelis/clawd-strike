import assert from "node:assert/strict";
import test from "node:test";

import {
  SHARED_CHAMPION_SCORE_RULESET,
  createSharedChampion,
  deriveSharedChampionBoardKey,
} from "../../../shared/highScore.js";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../../../shared/gameplayProfile.js";
import {
  getSharedChampionSnapshot,
  loadSharedChampionWithMeta,
  startSharedChampionRunSession,
  submitSharedChampionRunSession,
} from "./sharedChampionClient.js";

test("client caches, starts, and finishes shared champion runs by immutable profile board", async () => {
  const originalFetch = globalThis.fetch;
  const desktopIdentity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const mobileIdentity = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
  const agentIdentity = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const desktopChampion = createSharedChampion({
    holderName: "Desktop Ace",
    score: 100,
    controlMode: "human",
    updatedAt: "2026-08-16T12:00:00.000Z",
    identity: desktopIdentity,
  });
  const mobileChampion = createSharedChampion({
    holderName: "Mobile Ace",
    score: 40,
    controlMode: "human",
    updatedAt: "2026-08-16T12:00:00.000Z",
    identity: mobileIdentity,
  });
  const agentChampion = createSharedChampion({
    holderName: "Agent Ace",
    score: 75,
    controlMode: "agent",
    updatedAt: "2026-08-16T12:01:00.000Z",
    identity: agentIdentity,
  });
  const requestBodies: unknown[] = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url, "https://example.test");
    if (init?.method === "GET") {
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(init.referrerPolicy, "no-referrer");
      assert.ok(init.signal);
      const profileId = url.searchParams.get("profileId");
      return Response.json({
        champion: profileId === desktopIdentity.profileId ? desktopChampion : mobileChampion,
      });
    }

    requestBodies.push(JSON.parse(String(init?.body)) as unknown);
    if (url.pathname.endsWith("/start")) {
      return Response.json({
        runToken: "profile-bound-token",
        issuedAt: "2026-08-16T12:00:00.000Z",
        expiresAt: "2026-08-16T12:30:00.000Z",
        ruleset: SHARED_CHAMPION_SCORE_RULESET,
        boardKey: deriveSharedChampionBoardKey(agentIdentity),
        ...agentIdentity,
      });
    }
    return Response.json({
      accepted: true,
      updated: true,
      champion: agentChampion,
      reason: null,
    });
  };

  try {
    await Promise.all([
      loadSharedChampionWithMeta({ force: true, profileIdentity: desktopIdentity }),
      loadSharedChampionWithMeta({ force: true, profileIdentity: mobileIdentity }),
    ]);
    assert.equal(getSharedChampionSnapshot(desktopIdentity).champion?.holderName, "Desktop Ace");
    assert.equal(getSharedChampionSnapshot(mobileIdentity).champion?.holderName, "Mobile Ace");

    const session = await startSharedChampionRunSession({
      playerName: "Agent Ace",
      controlMode: "agent",
      mapId: "bazaar-map",
      ...agentIdentity,
    });
    assert.ok(session);
    assert.equal(session.boardKey, deriveSharedChampionBoardKey(agentIdentity));

    const summary = {
      survivalTimeS: 1,
      kills: 1,
      headshots: 0,
      headshotsPerWave: [0],
      shotsFired: 1,
      shotsHit: 1,
      accuracy: 100,
      finalScore: 5,
      deathCause: "enemy-fire" as const,
    };
    const finished = await submitSharedChampionRunSession(session, summary);
    assert.equal(finished.accepted, true);
    assert.equal(finished.snapshot.champion?.holderName, "Agent Ace");
    assert.deepEqual(requestBodies[1], {
      runToken: "profile-bound-token",
      summary,
      profileId: agentIdentity.profileId,
      tuningRevision: agentIdentity.tuningRevision,
      balanceSeason: agentIdentity.balanceSeason,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("one Human checkpoint and an identical retry recover a lost finish reply without another ticket", async t => {
  const { requestSharedChampionCheckpoint } = await import("./sharedChampionClient.js");
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const champion = createSharedChampion({
    holderName: "Later", score: 300, controlMode: "human", updatedAt: "2026-12-30T12:08:00.000Z", identity,
  });
  const original = createSharedChampion({
    holderName: "First", score: 50, controlMode: "human", updatedAt: "2026-12-30T12:05:00.000Z", identity,
  });
  const submitted: string[] = [];
  const calls: string[] = [];
  const split: [number, number, number, number, number, number] = [10_000, 10, 0, 10, 10, 0];
  const checkpoint = { split, observedAt: 1_800_000_000_000, signature: "9".repeat(64) };
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    const url = new URL(path, "https://test.example");
    calls.push(url.pathname);
    if (init.method === "GET") return Response.json({ champion });
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert(init.signal);
    if (url.pathname === "/api/run/start") {
      return Response.json({ runToken: "h1.local", issuedAt: "2026-12-30T12:00:00.000Z",
        expiresAt: "2026-12-30T18:00:00.000Z", ruleset: SHARED_CHAMPION_SCORE_RULESET,
        boardKey: deriveSharedChampionBoardKey(identity), ...identity });
    }
    if (url.pathname === "/api/run/checkpoint") {
      assert.deepEqual(JSON.parse(String(init.body)), { runToken: "h1.local", split });
      return Response.json(checkpoint);
    }
    submitted.push(String(init.body));
    if (submitted.length === 1) throw Error("Lost reply");
    return Response.json({ accepted: true, updated: true, reason: null, champion: original });
  });
  const session = await startSharedChampionRunSession({ ...identity, mapId: "bazaar-map", playerName: "First", controlMode: "human" });
  assert(session);
  requestSharedChampionCheckpoint(session, split);
  requestSharedChampionCheckpoint(session, split);
  await loadSharedChampionWithMeta({ profileIdentity: identity, force: true });
  const response = await submitSharedChampionRunSession(session, {
    survivalTimeS: 10, kills: 10, headshots: 0, shotsFired: 10, shotsHit: 10, accuracy: 100,
    finalScore: 50, extraKills: 0, headshotsPerWave: [0], splits: [split],
  });
  assert(response.accepted);
  assert.deepEqual(response.snapshot.champion, champion);
  assert.deepEqual(calls, ["/api/run/start","/api/run/checkpoint","/api/high-score","/api/run/finish","/api/run/finish"]);
  assert.equal(submitted[0], submitted[1]);
  assert.deepEqual(JSON.parse(submitted[0]!).checkpoint, checkpoint);
});

test("Human finish retries a truncated success once, and never retries a definitive denial", async t => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
  const session = { runToken: "h1.fixture", issuedAt: "2026-12-30T00:00:00Z", expiresAt: "2026-12-30T06:00:00Z",
    boardKey: deriveSharedChampionBoardKey(identity), ...identity, ruleset: SHARED_CHAMPION_SCORE_RULESET } as const;
  const summary = { survivalTimeS: 2, kills: 1, headshots: 0, shotsFired: 1, shotsHit: 1, accuracy: 100,
    finalScore: 5, headshotsPerWave: [0] };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) return new Response("{");
    return Response.json({ accepted: false, updated: false, champion: null, reason: "used" }, { status: 409 });
  });
  assert.equal((await submitSharedChampionRunSession(session, summary)).reason, "used");
  assert.equal(calls, 2);
  assert.equal((await submitSharedChampionRunSession(session, summary)).reason, "used");
  assert.equal(calls, 3);
});

test("one throttled Human finish follows a bounded retry delay without renewing the ticket", async t => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const session = { runToken: "h1.local", issuedAt: "2026-12-30T00:00:00Z", expiresAt: "2026-12-30T06:00:00Z",
    boardKey: deriveSharedChampionBoardKey(identity), ...identity, ruleset: SHARED_CHAMPION_SCORE_RULESET } as const;
  const summary = { survivalTimeS: 2, kills: 1, headshots: 0, shotsFired: 1, shotsHit: 1, accuracy: 100,
    finalScore: 5, headshotsPerWave: [0] };
  const payloads: string[] = [];
  let seconds = "1";
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/run/finish");
    payloads.push(String(init.body));
    return Response.json({ accepted: false, updated: false, champion: null, reason: "shared-rate-limited" },
      { status: 429, headers: { "retry-after": seconds } });
  });
  const start = performance.now();
  assert.equal((await submitSharedChampionRunSession(session, summary)).reason, "shared-rate-limited");
  assert.ok(performance.now() - start >= 1000);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0], payloads[1]);
  seconds = "86400";
  assert.equal((await submitSharedChampionRunSession(session, summary)).reason, "shared-rate-limited");
  assert.equal(payloads.length, 3);
});
