import { AGENT_DAILY_LIMIT, AGENT_SEASON, agentDay, type AgentEntry, type Standing, type VerifiedResult } from "../../apps/shared/agentRanked.js";
import { Admissions } from "./admissions.js";

// Includes the longest overtime recording plus a margin for replay and retries.
export const TTL_MS = 720_000;
// Longer than a normal replay and the HTTP client timeout. A crashed verifier
// can be replaced once, and only with exactly the same sealed controls.
export const CLAIM_LEASE_MS = 40_000;
export const STARTS_PER_MINUTE = 30;
export const RETAIN_PAST_DAYS = 7;

type Start = { tokenHash: string; playerId: string; name: string; model?: string; day: string; ipHash: string; seed: number };
export type StartStatus = "started" | "limited" | "daily_limit";
type Claim = { tokenHash: string; digest: string; minimumMs: number; sprintDigest?: string };
type Status = { status: "missing" | "early" | "conflict" | "exhausted" }
  | { status: "pending"; reclaimAfter?: number };
type Reservation = { day: string; playerId: string; seed: number };
type ClaimResult = Status
  | (Reservation & { status: "claimed"; generation: number; result: null })
  | (Reservation & { status: "cached"; result: VerifiedResult | null });
export type AgentStore = {
  start(input: Start): Promise<StartStatus>;
  claim(input: Claim): Promise<ClaimResult>;
  settle(tokenHash: string, digest: string, result: VerifiedResult | null, sprintDigest?: string, generation?: number): Promise<boolean>;
  board(day: string, playerId?: string): Promise<Standing>;
};

// Pace always follows the original sprint, even when overtime becomes the PB.
// Keep storage bounded and never let another run supply that score history.
export function checkPace(result: VerifiedResult | null): void {
  const pace = result?.pace;
  if (!result || pace === undefined) return;
  if (!Array.isArray(pace) || pace.length > 121 || pace[0] !== 0 ||
      pace.some((s, i) => !Number.isSafeInteger(s) || s > (result.sprintScore ?? result.score) ||
        (i > 0 && s < pace[i - 1]!))) throw Error("Invalid agent score history.");
}

// Synchronous SQLite-backed key/value entries on Cloudflare. The transaction
// boundary is a single admission, claim or settlement. Never await a replay in
// that boundary. Local development exercises the same rules on a private Map.
export type AgentStorage = {
  kv: {
    get<T>(key: string): T | undefined;
    put<T>(key: string, value: T): void;
    delete(key: string): boolean;
    list<T>(options: { start: string; end: string; limit: number }): Iterable<[string, T]>;
  };
  transactionSync<T>(fn: () => T): T;
};

type Leg = {
  digest?: string; result?: VerifiedResult | null; claimedAt?: number; generation?: number;
  personalBest?: boolean; dailyBest?: boolean; worldBest?: boolean; sprintWorldBest?: boolean;
};
type Run = Start & { started: number; slot: number; sprint: Leg; overtime: Leg };
type Personal = { score: number; sprint: number; pace?: number[]; slots: Record<string, number> };
// The public AgentEntry is deliberately separate. Nothing in an operator
// receipt should appear in a public leaderboard or a player's score response.
type Evidence = {
  revision: string; day: string; digest: string; sprintDigest?: string;
  earnedAt: number; generation: number; ticks: number; kills: number; headshots: number;
  shotsFired: number; shotsHit: number; hunts: number; overtime: number;
};
const RECORD_PAGE_SIZE = 16;
type RecordChange = Evidence & { score: number; overall: boolean; sprint: boolean };
type Records = {
  overall: AgentEntry; sprint: AgentEntry;
  overallProof?: Evidence; sprintProof?: Evidence;
  sealedPages?: number;
  changes?: RecordChange[];
};
type Rankings = {
  // These parallel arrays contain only small integers, at most one pair per
  // daily ticket. No rank COUNT(*) scans or cascading rank updates on a win.
  slots: number[];
  scores: number[];
  top: AgentEntry[];
  proofs?: (Evidence | null)[];
};

const totals = () => ({
  expired: 0, open: 0, abandoned: 0, verified: 0, invalid: 0, qualified: 0,
  overtime: 0, invalidOvertime: 0, interrupted: 0, recovered: 0,
  score: 0, ticks: 0, kills: 0, headshots: 0, shotsFired: 0, shotsHit: 0, hunts: 0,
  personalBests: 0, dailyBests: 0, worldBests: 0, sprintWorldBests: 0,
  limited: 0, full: 0, early: 0, conflict: 0, missing: 0, pending: 0, cached: 0,
});
type Totals = ReturnType<typeof totals>;
type Signal = "limited" | "full" | "early" | "conflict" | "missing" | "pending" | "cached";

const stamp = (time: number) => String(time).padStart(15, "0");
const dayKey = (day: string, season: string = AGENT_SEASON) => "day/" + day + "/" + season;
type Archive = { starts: number; counts: Totals };
const archiveKey = (day: string) => "summary/" + day;
const recordPage = (page: number, season: string = AGENT_SEASON) => "history/" + season + "/" + page;
function recordKey(season: string) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(season)) throw Error("Invalid season");
  return "records/" + season;
}

export function createAgentStore(storage: AgentStorage, now = Date.now, revision = "local") {
  const { kv } = storage;
  const recordsKey = recordKey(AGENT_SEASON);
  let admissions: Admissions | undefined;
  const index = (day: string, time: number) => admissions ??= new Admissions(kv, day, time, TTL_MS);

  // Reconcile every retired ticket exactly once. Transport counters are
  // best-effort: the next accepted write batch checkpoints them. Denials or
  // retries alone must never cause an unbounded stream of metadata writes.
  const signals = new Map<string, Totals>();
  function note(day: string, reason: Signal) {
    const current = signals.get(day) ?? totals();
    current[reason]++;
    signals.set(day, current);
    if (signals.size > RETAIN_PAST_DAYS + 1) signals.delete(signals.keys().next().value!);
  }

  function summary(day: string): Archive {
    const stored = kv.get<Archive>(archiveKey(day)) ?? { starts: 0, counts: totals() };
    stored.starts = kv.get<number>("day/" + day + "/starts") ?? stored.starts;
    const pending = signals.get(day);
    if (pending) for (const k of Object.keys(pending) as (keyof Totals)[]) stored.counts[k] += pending[k];
    return stored;
  }

  function tally(counts: Totals, run: Run, expired: boolean) {
    if (expired) counts.expired++;
    else counts.open++;
    if (expired && !run.sprint.digest) counts.abandoned++;
    if (run.sprint.result) {
      counts.verified++;
      if (run.sprint.result.qualified) counts.qualified++;
    } else if (run.sprint.result === null) counts.invalid++;
    if (run.overtime.result) counts.overtime++;
    else if (run.overtime.result === null) counts.invalidOvertime++;
    // Count the accepted total exactly once. A failed extension leaves the
    // sprint as the best valid outcome for this ticket.
    const final = run.overtime.result ?? run.sprint.result;
    if (final) {
      for (const k of ["score", "ticks", "kills", "headshots", "shotsFired", "shotsHit", "hunts"] as const) {
        counts[k] += final[k] ?? 0;
      }
    }
    for (const leg of [run.sprint, run.overtime]) {
      if (leg.personalBest) counts.personalBests++;
      if (leg.dailyBest) counts.dailyBests++;
      if (leg.worldBest) counts.worldBests++;
      if (leg.sprintWorldBest) counts.sprintWorldBests++;
      if (leg.digest && leg.result === undefined) {
        if (expired) counts.interrupted++;
      } else if (leg.generation === 2) counts.recovered++;
    }
  }

  function retire(day: string, hashes: string[]) {
    const aggregate = summary(day);
    for (const hash of hashes) {
      const run = kv.get<Run>("run/" + hash);
      if (!run) continue;
      tally(aggregate.counts, run, true);
      kv.delete("run/" + hash);
    }
    kv.put(archiveKey(day), aggregate);
    signals.delete(day);
  }

  // Expiry is also checked on every access. Range scans touch only bounded
  // batches of expired keys and never delete the current UTC allowance.
  function sweep(time: number, day: string) {
    index(day, time).sweep(time, retire);
    // Roll out without abandoning the previous index's live tickets.
    if (time >= TTL_MS) {
      const expired = [...kv.list<string>({ start: "expire/", end: "expire/" + stamp(time - TTL_MS + 1), limit: 8 })];
      for (const [key, hash] of expired) {
        const run = kv.get<Run>("run/" + hash);
        if (run) {
          retire(run.day, [hash]);
          if (kv.get("active/" + run.playerId) === hash) kv.delete("active/" + run.playerId);
          const ip = "ip/" + run.ipHash;
          const lastStart = kv.get<number[]>(ip)?.at(-1);
          if (lastStart !== undefined && lastStart <= time - 60_000) kv.delete(ip);
        }
        kv.delete(key);
      }
    }
    const cutoff = agentDay(Date.parse(day) - RETAIN_PAST_DAYS * 86_400_000);
    for (const [key] of [...kv.list({ start: "day/", end: "day/" + cutoff, limit: 8 })]) {
      if (key.endsWith("/starts")) {
        // Preserve the final admission count even after long inactivity,
        // when some pages may still be waiting for their bounded sweep.
        const expiredDay = key.split("/")[1]!;
        kv.put(archiveKey(expiredDay), summary(expiredDay));
        signals.delete(expiredDay);
      }
      kv.delete(key);
    }
  }

  function promote(run: Run, result: VerifiedResult, overtime: boolean) {
    const { score } = result;
    const { playerId, name, model } = run;
    const record = { score, name, ...(model && { model }), tag: playerId.slice(0, 8) };
    const leg = overtime ? run.overtime : run.sprint;
    const proof: Evidence = {
      revision, day: run.day, digest: leg.digest!,
      ...(overtime && { sprintDigest: run.sprint.digest! }),
      earnedAt: now(), generation: leg.generation ?? 1, ticks: result.ticks, kills: result.kills,
      headshots: result.headshots, shotsFired: result.shotsFired, shotsHit: result.shotsHit,
      hunts: result.hunts ?? 0, overtime: result.overtime ?? 0,
    };
    const personalKey = "best/" + AGENT_SEASON + "/" + playerId;
    const previous = kv.get<Personal>(personalKey);
    leg.personalBest = !previous || score > previous.score;
    // The first accepted score assigns a small, unique slot for that day.
    // Store only its number alongside the PB. A late overtime receipt from
    // yesterday must address yesterday's slot without changing today's rank.
    const assigned = previous?.slots[run.day];
    const slot = assigned ?? run.slot;
    if (!previous || !assigned || score > previous.score || (!overtime && score > previous.sprint)) {
      const slots = { ...previous?.slots, [run.day]: slot };
      for (const day of Object.keys(slots).sort().slice(0, -(RETAIN_PAST_DAYS + 1))) delete slots[day];
      const pace = !previous || score > previous.score ? run.sprint.result?.pace : previous.pace;
      kv.put<Personal>(personalKey, {
        slots,
        score: Math.max(score, previous?.score ?? 0),
        sprint: Math.max(run.sprint.result!.score, previous?.sprint ?? 0),
        ...(pace && { pace }),
      });
    }

    const records = kv.get<Records>(recordsKey);
    leg.worldBest = !records || score > records.overall.score;
    leg.sprintWorldBest = !overtime && (!records || score > records.sprint.score);
    if (leg.worldBest || leg.sprintWorldBest) {
      const next = records ?? { overall: record, sprint: record };
      if (leg.worldBest) {
        next.overall = record;
        next.overallProof = proof;
      }
      if (leg.sprintWorldBest) {
        next.sprint = record;
        next.sprintProof = proof;
      }
      // Keep a short tail in the record write itself. Completed pages are
      // immutable and contain no name, tag, player ID, IP, ticket or tape.
      const changes = next.changes ??= [];
      changes.push({ ...proof, score, overall: leg.worldBest, sprint: leg.sprintWorldBest });
      if (changes.length === RECORD_PAGE_SIZE) {
        const page = next.sealedPages ?? 0;
        kv.put(recordPage(page), changes);
        next.sealedPages = page + 1;
        next.changes = [];
      }
      kv.put(recordsKey, next);
    }

    const key = dayKey(run.day);
    const rankings: Rankings = kv.get<Rankings>(key) ?? { slots: [], scores: [], top: [] };
    const { slots, scores, top } = rankings;
    const proofs = rankings.proofs ??= top.map(() => null);
    const old = slots.indexOf(slot);
    if (old >= 0) {
      if (scores[old]! >= score) return;
      scores.splice(old, 1);
      slots.splice(old, 1);
      if (old < 10) { top.splice(old, 1); proofs.splice(old, 1); }
    }
    // A strict improvement always moves forward. Equal scores keep their
    // original order of verification, including within the same millisecond.
    leg.dailyBest = true;
    const next = scores.findIndex(n => n < score);
    const position = next < 0 ? scores.length : next;
    scores.splice(position, 0, score);
    slots.splice(position, 0, slot);
    if (position < 10) {
      top.splice(position, 0, record);
      proofs.splice(position, 0, proof);
      if (top.length > 10) { top.pop(); proofs.pop(); }
    }
    kv.put(key, rankings);
  }

  function admit(input: Start): number | Exclude<StartStatus, "started"> {
    const { ipHash, tokenHash, day } = input;
    const time = now();
    const counter = "day/" + day + "/starts";
    const used = kv.get<number>(counter) ?? 0;
    if (used >= AGENT_DAILY_LIMIT) { note(day, "full"); return "daily_limit"; }
    if (kv.get("run/" + tokenHash)) throw new Error("Duplicate agent ticket.");
    const recent = index(day, time);
    if (recent.limited(ipHash, time, STARTS_PER_MINUTE)) { note(day, "limited"); return "limited"; }
    sweep(time, day);
    kv.put(counter, used + 1);
    kv.put<Run>("run/" + tokenHash, { ...input, slot: used + 1, started: time, sprint: {}, overtime: {} });
    recent.append(day, used + 1, { tokenHash, ipHash, playerId: input.playerId, started: time });
    return used + 1;
  }

  function claim({ tokenHash, digest, minimumMs, sprintDigest }: Claim): ClaimResult {
    const run = kv.get<Run>("run/" + tokenHash);
    const time = now();
    const reject = (status: "missing" | "pending" | "early" | "conflict"): Status => {
      note(run?.day ?? agentDay(time), status);
      return { status };
    };
    if (!run || time - run.started >= TTL_MS) return reject("missing");
    const overtime = sprintDigest !== undefined;
    const leg = overtime ? run.overtime : run.sprint;
    if (overtime) {
      if (run.sprint.digest !== sprintDigest) return reject("conflict");
      if (run.sprint.result === undefined) return reject("pending");
      if (!run.sprint.result?.qualified) return reject("conflict");
    }
    if (leg.result === undefined && (overtime || !leg.digest) &&
        index(run.day, time).current(run.playerId) !== tokenHash) return reject("missing");
    if (leg.digest && leg.digest !== digest) return reject("conflict");
    if (time - run.started < minimumMs) return reject("early");
    const { seed, playerId, day } = run;
    if (leg.result !== undefined) {
      note(day, "cached");
      return { status: "cached", seed, playerId, day, result: leg.result };
    }
    if (leg.digest) {
      const remaining = CLAIM_LEASE_MS - (time - (leg.claimedAt ?? run.started));
      if (remaining > 0) {
        note(day, "pending");
        return { status: "pending", reclaimAfter: Math.max(2, Math.ceil(Math.min(CLAIM_LEASE_MS, remaining) / 1000)) };
      }
      if (leg.generation === 2) return { status: "exhausted" };
    }
    leg.generation = leg.digest ? 2 : 1;
    leg.digest = digest;
    leg.claimedAt = time;
    kv.put("run/" + tokenHash, run);
    return { status: "claimed", generation: leg.generation, seed, playerId, day, result: null };
  }

  const store: AgentStore = {
    async start(input) {
      let slot: ReturnType<typeof admit>;
      try {
        slot = storage.transactionSync(() => admit(input));
      } catch (error) {
        // Rebuild volatile indexes from committed pages after a rollback.
        admissions = undefined;
        throw error;
      }
      if (typeof slot !== "number") return slot;
      // One signal per threshold after commit. Retries, refusals and cold
      // starts cannot repeat the alert or cause a separate storage write.
      if (slot === Math.ceil(AGENT_DAILY_LIMIT * .75) || slot === Math.ceil(AGENT_DAILY_LIMIT * .9)
          || slot === AGENT_DAILY_LIMIT) {
        console.warn("[ranked-capacity]", { day: input.day, starts: slot, limit: AGENT_DAILY_LIMIT });
      }
      return "started";
    },
    async claim(input) {
      return storage.transactionSync(() => claim(input));
    },
    async settle(tokenHash, digest, result, sprintDigest, generation = 1) {
      return storage.transactionSync(() => {
        const run = kv.get<Run>("run/" + tokenHash);
        const time = now();
        if (!run || time - run.started >= TTL_MS) return false;
        const overtime = sprintDigest !== undefined;
        const leg = overtime ? run.overtime : run.sprint;
        if (leg.digest !== digest || leg.result !== undefined || (leg.generation ?? 1) !== generation ||
            (leg.claimedAt !== undefined && time - leg.claimedAt >= CLAIM_LEASE_MS)) return false;
        if (overtime && (index(run.day, time).current(run.playerId) !== tokenHash ||
            run.sprint.digest !== sprintDigest || !run.sprint.result?.qualified ||
            (result && (result.sprintScore !== run.sprint.result.score || result.score < run.sprint.result.score)))) return false;
        checkPace(result);
        leg.result = result;
        if (result) promote(run, result, overtime);
        kv.put("run/" + tokenHash, run);
        return true;
      });
    },
    async board(day, playerId) {
      const key = dayKey(day);
      const rankings = kv.get<Rankings>(key);
      const world = kv.get<Records>(recordsKey);
      const best = playerId ? kv.get<Personal>("best/" + AGENT_SEASON + "/" + playerId) : undefined;
      const slot = best?.slots[day];
      const index = slot && rankings ? rankings.slots.indexOf(slot) : -1;
      return {
        day, top: rankings?.top ?? [], record: world?.overall ?? null,
        personalBest: best?.score ?? null, ...(best?.pace && { personalPace: best.pace }),
        sprintBest: best?.sprint ?? null, sprintRecord: world?.sprint ?? null,
        dailyBest: index < 0 ? null : rankings!.scores[index]!, rank: index < 0 ? null : index + 1,
      };
    },
  };

  return {
    ...store,
    // Internal operator inspection only. Never include in board() or HTTP.
    review(day: string, page?: number, season: string = AGENT_SEASON) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || agentDay(Date.parse(day)) !== day) throw Error("Invalid UTC day");
      const world = kv.get<Records>(recordKey(season));
      const rankings = kv.get<Rankings>(dayKey(day, season));
      const { starts, counts } = summary(day);
      const pages = Admissions.pages(starts);
      const recent = totals();
      if (page !== undefined) {
        if (!Number.isInteger(page) || page < 0 || page >= pages) throw Error("Invalid summary page");
        for (const hash of Admissions.tickets(kv, day, page)) {
          const run = kv.get<Run>("run/" + hash);
          if (run) tally(recent, run, now() - run.started >= TTL_MS);
        }
      }
      return {
        day, season, starts, pages, totals: counts,
        historyPages: (world?.sealedPages ?? 0) + Number(!!world?.changes?.length),
        ...(page !== undefined && { page, recent }),
        top: rankings?.top.map((entry, i) => ({ entry, proof: rankings.proofs?.[i] ?? null })) ?? [],
        overall: world ? { entry: world.overall, proof: world.overallProof ?? null } : null,
        sprint: world ? { entry: world.sprint, proof: world.sprintProof ?? null } : null,
      };
    },
    history(page: number, season: string = AGENT_SEASON): RecordChange[] {
      if (!Number.isSafeInteger(page) || page < 0) throw Error("Invalid history page");
      const key = recordKey(season);
      const archived = kv.get<RecordChange[]>(recordPage(page, season));
      if (archived) return archived;
      const world = kv.get<Records>(key);
      if (!world?.changes?.length || page !== (world.sealedPages ?? 0)) throw Error("Invalid history page");
      return world.changes;
    },
  };
}

export function createMemoryAgentStore(now = Date.now): AgentStore {
  const entries = new Map<string, unknown>();
  return createAgentStore({
    kv: {
      get<T>(key: string) { return structuredClone(entries.get(key)) as T | undefined; },
      put(key, value) { entries.set(key, structuredClone(value)); },
      delete(key) { return entries.delete(key); },
      *list<T>({ start, end, limit }: { start: string; end: string; limit: number }) {
        for (const [key, value] of entries) {
          if (key >= start && key < end) {
            yield [key, value as T] as [string, T];
            if (--limit === 0) break;
          }
        }
      },
    },
    transactionSync: fn => fn(),
  }, now);
}
