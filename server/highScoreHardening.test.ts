import assert from "node:assert/strict";
import test from "node:test";

import { GAMEPLAY_PROFILE_IDENTITIES } from "../apps/shared/gameplayProfile.js";
import { issueHumanTicket } from "./highScoreEvidence.js";
import { handleSharedChampionRequest } from "./highScoreApi.js";
import { handleSharedChampionRunFinishRequest } from "./highScoreRunApi.js";
import {
  MAX_HEADSHOTS_PER_WAVE_ENTRIES,
  normalizeSharedChampionRunSummary,
  validateSharedChampionRunSummary,
} from "../apps/shared/highScore.js";
import type { SharedChampionAuditEvent, SharedChampionStore } from "./highScoreStoreImpl.js";

function validSummary() {
  return {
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
}

/** Records every DB-touching call so tests can assert on unauthenticated writes. */
function createRecordingStore(): {
  store: SharedChampionStore;
  auditEvents: SharedChampionAuditEvent[];
  championReads: number;
} {
  const auditEvents: SharedChampionAuditEvent[] = [];
  const counters = { championReads: 0 };
  const store = {
    async getChampion() {
      counters.championReads += 1;
      return null;
    },
    async consumeRateLimit() {
      return true;
    },
    async issueRunToken() {
      throw new Error("unexpected issueRunToken");
    },
    async finalizeRun() {
      throw new Error("unexpected finalizeRun");
    },
    async recordAuditEvent(event: SharedChampionAuditEvent) {
      auditEvents.push(event);
    },
  } as unknown as SharedChampionStore;
  return {
    store,
    auditEvents,
    get championReads() {
      return counters.championReads;
    },
  };
}

function runFinishRequest(headers: Record<string, string>, body: unknown): Request {
  return new Request("https://example.test/api/run/finish", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

// Regression: transport-level rejections are unauthenticated and fully
// attacker-controlled. Writing an audit row for each one turned a request flood
// into an unbounded write flood against Postgres.
test("a cross-origin run-finish rejection writes no audit row", async () => {
  const recording = createRecordingStore();

  const response = await handleSharedChampionRunFinishRequest(
    runFinishRequest(
      {
        "content-type": "application/json; charset=utf-8",
        origin: "https://attacker.test",
        "user-agent": "flood",
      },
      { runToken: "t", summary: validSummary() },
    ),
    recording.store,
  );

  assert.equal(response.status, 403);
  assert.deepEqual(recording.auditEvents, [], "pre-auth rejections must not write to the database");
  assert.equal(recording.championReads, 0);
});

test("a wrong-content-type run-finish rejection writes no audit row", async () => {
  const recording = createRecordingStore();

  const response = await handleSharedChampionRunFinishRequest(
    runFinishRequest(
      { "content-type": "text/plain", origin: "https://example.test" },
      { runToken: "t", summary: validSummary() },
    ),
    recording.store,
  );

  assert.equal(response.status, 415);
  assert.deepEqual(recording.auditEvents, []);
});

// Regression: /api/run/finish had no size limit, so an oversized body was
// buffered and its summary stored verbatim as JSONB.
test("an oversized run-finish body is rejected before any store access", async () => {
  const recording = createRecordingStore();

  const request = new Request("https://example.test/api/run/finish", {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      origin: "https://example.test",
      "content-length": String(1024 * 1024),
    },
    body: JSON.stringify({ runToken: "t", summary: validSummary() }),
  });

  const response = await handleSharedChampionRunFinishRequest(request, recording.store);

  assert.equal(response.status, 413);
  assert.deepEqual(recording.auditEvents, []);
  assert.equal(recording.championReads, 0, "an oversized body must not reach the database at all");
});

// Regression: headshotsPerWave was copied element-by-element with no length
// cap, so a client could post a multi-megabyte array straight into JSONB.
test("an over-long headshotsPerWave array is rejected outright", () => {
  const oversized = {
    ...validSummary(),
    headshotsPerWave: new Array(MAX_HEADSHOTS_PER_WAVE_ENTRIES + 1).fill(1),
  };
  assert.equal(normalizeSharedChampionRunSummary(oversized), null);
});

test("a headshotsPerWave array at the cap is still accepted", () => {
  const atCap = {
    ...validSummary(),
    headshotsPerWave: new Array(MAX_HEADSHOTS_PER_WAVE_ENTRIES).fill(1),
  };
  const normalized = normalizeSharedChampionRunSummary(atCap);
  assert.ok(normalized, "a run exactly at the cap must still normalize");
  assert.equal(normalized.headshotsPerWave.length, MAX_HEADSHOTS_PER_WAVE_ENTRIES);
});

test("a normal run summary still normalizes unchanged", () => {
  const normalized = normalizeSharedChampionRunSummary(validSummary());
  assert.ok(normalized);
  assert.deepEqual(normalized.headshotsPerWave, [0]);
  assert.equal(normalized.kills, 1);
});

test("multi-kill credit requires a hit, stays in one wave and cannot add headshots", () => {
  const clear = { ...validSummary(), kills: 10, extraKills: 9, finalScore: 50 };
  assert.equal(validateSharedChampionRunSummary(clear, 1_000).ok, true);
  for (const forged of [
    { ...clear, extraKills: 0 },
    { ...clear, extraKills: 10, shotsFired: 0, shotsHit: 0, accuracy: 0 },
    { ...clear, extraKills: 10, kills: 11, headshotsPerWave: [0, 0], finalScore: 57 },
    { ...clear, headshots: 2, headshotsPerWave: [2], finalScore: 60 },
    { ...clear, kills: 11, headshots: 2, headshotsPerWave: [2, 0], shotsFired: 2, shotsHit: 2, finalScore: 67 },
  ]) {
    assert.equal(validateSharedChampionRunSummary(forged, 1_000).ok, false);
  }
  for (const extraKills of [-1, 1.5, "9", null, Infinity]) {
    assert.equal(normalizeSharedChampionRunSummary({ ...clear, extraKills }), null);
  }
});

// Regression: the in-memory limiter is per lambda instance, so the run
// endpoints also consult the database-backed limiter, keyed by namespace.
test("run-finish honours the shared database rate limiter", async () => {
  const recording = createRecordingStore();
  const seenKeys: string[] = [];
  (recording.store as { consumeRateLimit: SharedChampionStore["consumeRateLimit"] }).consumeRateLimit =
    async (key) => {
      seenKeys.push(key);
      return false;
    };

  const response = await handleSharedChampionRunFinishRequest(
    runFinishRequest(
      { "content-type": "application/json", origin: "https://example.test" },
      { runToken: issueHumanTicket(), summary: validSummary(), ...GAMEPLAY_PROFILE_IDENTITIES["desktop-human"] },
    ),
    recording.store,
  );

  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(seenKeys.length, 1);
  assert.match(seenKeys[0]!, /^run-finish:/);
  assert.equal(recording.auditEvents.length, 0);
  assert.equal(recording.championReads, 0);
});

// Direct champion writes are retired. The POST branch only refuses, so it must
// not read or write the database, while keeping its transport status codes.
test("a direct high-score write is refused without touching the database", async () => {
  const recording = createRecordingStore();
  (recording.store as { consumeRateLimit: SharedChampionStore["consumeRateLimit"] }).consumeRateLimit =
    async () => {
      throw new Error("unexpected consumeRateLimit");
    };
  const post = (headers: Record<string, string>) => handleSharedChampionRequest(
    new Request("https://example.test/api/high-score", {
      method: "POST",
      headers,
      body: JSON.stringify({ playerName: "RawWrite", score: 500, controlMode: "agent" }),
    }),
    recording.store,
  );

  const refused = await post({ "content-type": "application/json" });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "Direct shared champion writes are internal-only." });
  assert.equal((await post({ "content-type": "text/plain" })).status, 415);
  assert.equal(
    (await post({ "content-type": "application/json", "content-length": "2048" })).status,
    413,
  );

  assert.deepEqual(recording.auditEvents, []);
  assert.equal(recording.championReads, 0);
});
