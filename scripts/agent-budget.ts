// Exercise the production league store with a synthetic clock and outcomes.
// This measures KV operations only. Replay CPU and billing are outside its scope.
import assert from "node:assert/strict";
import {
  AGENT_DAILY_LIMIT, OVERTIME_SECONDS, SPRINT_SECONDS, agentDay, type VerifiedResult,
} from "../apps/shared/agentRanked.js";
import { createAgentStore, type AgentStorage } from "../server/agent/store.js";

const players = 1_000;
const starts = 5_000;
const budget = 75_000;
const midnight = Date.parse("2026-12-12T00:00:00Z");
const sprintMs = SPRINT_SECONDS * 1_000;
const finalMs = sprintMs + 3 * OVERTIME_SECONDS * 1_000;
const staggerMs = 200;

function counts(time: number) {
  return { day: agentDay(time), admitted: 0, denied: 0, sprints: 0, overtime: 0, reads: 0, puts: 0, deletes: 0 };
}

async function rehearse(schedule: "staggered" | "synchronized") {
  const burst = schedule === "synchronized";
  const qualifiers = burst ? players : 525;
  const days = [counts(midnight - 1), counts(midnight)] as const;
  let today = days[0], now = 0;
  // Copy on read and write so only explicit puts change durable state.
  const data = new Map<string, unknown>();
  const storage: AgentStorage = {
    transactionSync: fn => fn(),
    kv: {
      get<T>(key: string) { today.reads++; return structuredClone(data.get(key)) as T | undefined; },
      put(key, value) { today.puts++; data.set(key, structuredClone(value)); },
      delete(key) { today.deletes++; return data.delete(key); },
      *list<T>({ start, end, limit }: { start: string; end: string; limit: number }) {
        const keys: string[] = [];
        for (const key of data.keys()) if (key >= start && key < end) keys.push(key);
        for (const key of keys.sort().slice(0, limit)) {
          today.reads++;
          yield [key, structuredClone(data.get(key)) as T] as [string, T];
        }
      },
    },
  };
  const league = createAgentStore(storage, () => now, "budget");
  const events: { at: number; run: () => Promise<void> }[] = [];
  for (const d of [0, 1]) for (let i = 0; i < starts; i++) {
    const player = i % players, wave = Math.floor(i / players);
    const playerId = String(player).padStart(64, "0"), tokenHash = "ticket-" + (d * starts + i);
    // Day one ends with either five starts per second or five waves of
    // 1,000. Day two leaves time for the same players to finish across UTC.
    const beforeMidnight = burst ? (starts / players - 1 - wave) * (finalMs + 1) + 1 : (starts - i) * staggerMs;
    const afterMidnight = (burst ? finalMs + 1_000 : 0) + i * 17_000;
    const at = midnight + (d ? afterMidnight : -beforeMidnight);
    const day = agentDay(at);
    const input = { day, playerId, tokenHash, ipHash: playerId, name: "Run", seed: 738 };
    events.push({ at, async run() {
      assert.equal(await league.start(input), "started");
      today.admitted++;
      await league.board(day, playerId);
      if (i === starts - 1) {
        const writes = today.puts + today.deletes;
        assert.equal(await league.start({ ...input, tokenHash: "overflow-" + day }), "daily_limit");
        assert.equal(today.puts + today.deletes, writes, "A denial must not write");
        today.denied++;
      }
    } });

    // Distribute extensions across each wave. Both phases improve each
    // player's prior scores to exercise ranking, receipt and history writes.
    const qualified = (player * 73) % players < qualifiers;
    const sprintScore = 2500 + wave * 500 + player % 80 + d * 5000;
    async function finish(extra: boolean) {
      const minimumMs = extra ? finalMs : sprintMs;
      const digest = extra ? "overtime" : "sprint";
      const claim = await league.claim({ tokenHash, digest, minimumMs, ...(extra && { sprintDigest: "sprint" }) });
      assert.equal(claim.status, "claimed");
      assert.equal(claim.day, day);
      const ticks = minimumMs * 60 / 1_000;
      const result: VerifiedResult = {
        qualified, sprintScore, score: sprintScore + (extra ? 200 : 0), overtime: extra ? 3 : 0,
        kills: 111, headshots: 72, shotsFired: 250, shotsHit: 145, pace: [0, 5],
        ticks: qualified ? ticks : ticks - 1, endReason: qualified ? "time-up" : "death",
      };
      assert(await league.settle(tokenHash, digest, result, extra ? "sprint" : undefined, claim.generation));
      assert.equal((await league.board(day, playerId)).dailyBest, result.score);
      if (extra) today.overtime++;
      else today.sprints++;
    }
    events.push({ at: at + sprintMs, run: () => finish(false) });
    if (qualified) events.push({ at: at + finalMs, run: () => finish(true) });
  }
  for (const event of events.sort((a, b) => a.at - b.at)) {
    now = event.at;
    today = now < midnight ? days[0] : days[1];
    assert.equal(today.day, agentDay(now));
    await event.run();
  }
  const results = days.map(row => ({ ...row, writes: row.puts + row.deletes }));
  console.log(JSON.stringify({ schedule, players, overtimePercent: 100 * qualifiers / players, budget, days: results }));
  for (const row of results) {
    assert.equal(row.admitted, starts);
    assert.equal(row.denied, 1);
    assert(row.writes <= budget, schedule + " exceeded " + budget + " writes on " + row.day);
  }
  assert.equal(days[0].sprints + days[1].sprints, 2 * starts);
  assert.equal(days[0].overtime + days[1].overtime, 2 * starts * qualifiers / players);
  assert.equal(days[1].sprints, starts + (burst ? players : sprintMs / staggerMs));
  assert(days[1].overtime > starts * qualifiers / players);
}

assert.equal(AGENT_DAILY_LIMIT, starts);
await rehearse("staggered");
await rehearse("synchronized");
