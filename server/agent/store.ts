import type { AgentEntry, Standing, VerifiedResult } from "../../apps/shared/agentRanked.js";

export const TTL_MS = 300_000;
export const STARTS_PER_MINUTE = 30;
export const RETAIN_PAST_DAYS = 7;

type Start = { tokenHash: string; playerId: string; name: string; day: string; ipHash: string; seed: number };
type Claim = { tokenHash: string; digest: string; minimumMs: number };
type Status = { status: "missing" | "early" | "conflict" | "pending" };
type Reservation = { day: string; playerId: string; seed: number };
export type AgentStore = {
  start(input: Start): Promise<"started" | "limited">;
  claim(input: Claim): Promise<Status | (Reservation & { status: "claimed" | "cached"; result: VerifiedResult | null })>;
  settle(tokenHash: string, digest: string, result: VerifiedResult | null): Promise<boolean>;
  board(day: string, playerId?: string): Promise<Standing>;
};

type Best = { playerId: string; name: string; score: number; earned: number };
function compare(a: Best, b: Best): number {
  return b.score - a.score || a.earned - b.earned || (a.playerId < b.playerId ? -1 : 1);
}
function entry(best: Best): AgentEntry {
  return { name: best.name, tag: best.playerId.slice(0, 8), score: best.score };
}

// Vite only. A start revokes the previous unfinished ticket for that local
// player. A claimed run is sealed before any expensive CPU work can start.
export function createMemoryAgentStore(now = Date.now): AgentStore {
  type Run = Start & { started: number; digest?: string; result?: VerifiedResult | null };
  const runs = new Map<string, Run>();
  const attempts = new Map<string, number[]>();
  const daily = new Map<string, Map<string, Best>>();
  const season = new Map<string, Best>();
  function record(bests: Map<string, Best>, best: Best) {
    if (best.score > (bests.get(best.playerId)?.score ?? -1)) bests.set(best.playerId, best);
  }
  return {
    async start(input) {
      const time = now();
      const { ipHash, playerId, tokenHash } = input;
      for (const [key, times] of attempts) {
        if (times.at(-1)! <= time - 60_000) attempts.delete(key);
      }
      const times = attempts.get(ipHash) ?? [];
      if (times.length === STARTS_PER_MINUTE && times[0]! > time - 60_000) return "limited";
      attempts.set(ipHash, [...times.slice(1 - STARTS_PER_MINUTE), time]);
      for (const [key, run] of runs) {
        if (time - run.started >= TTL_MS || (run.playerId === playerId && !run.digest)) runs.delete(key);
      }
      if (runs.has(tokenHash)) throw new Error("Duplicate agent ticket.");
      runs.set(tokenHash, { ...input, started: time });
      for (const day of daily.keys()) {
        if (Date.parse(day) < Date.parse(input.day) - RETAIN_PAST_DAYS * 86_400_000) daily.delete(day);
      }
      return "started";
    },
    async claim({ tokenHash, digest, minimumMs }) {
      const run = runs.get(tokenHash);
      if (!run || now() - run.started >= TTL_MS) return { status: "missing" };
      if (now() - run.started < minimumMs) return { status: "early" };
      if (run.digest && run.digest !== digest) return { status: "conflict" };
      if (run.digest && run.result === undefined) return { status: "pending" };
      const status = run.digest ? "cached" : "claimed";
      run.digest = digest;
      return { status, seed: run.seed, playerId: run.playerId, day: run.day, result: run.result ?? null };
    },
    async settle(tokenHash, digest, result) {
      const run = runs.get(tokenHash);
      if (!run || run.digest !== digest || run.result !== undefined) return false;
      run.result = result;
      if (result) {
        const best = { playerId: run.playerId, name: run.name, score: result.score, earned: now() };
        const board = daily.get(run.day) ?? new Map<string, Best>();
        daily.set(run.day, board);
        record(board, best);
        record(season, best);
      }
      return true;
    },
    async board(day, playerId) {
      const leaders = [...(daily.get(day)?.values() ?? [])].sort(compare);
      const champion = [...season.values()].sort(compare)[0];
      const index = leaders.findIndex(row => row.playerId === playerId);
      return {
        day, top: leaders.slice(0, 10).map(entry), record: champion ? entry(champion) : null,
        personalBest: playerId ? season.get(playerId)?.score ?? null : null,
        dailyBest: leaders[index]?.score ?? null, rank: index < 0 ? null : index + 1,
      };
    },
  };
}
