import { AGENT_DAILY_LIMIT, agentDay } from "../../apps/shared/agentRanked.js";
import type { AgentStorage } from "./store.js";

type IndexEntry = {
  tokenHash: string;
  playerId: string;
  ipHash: string;
  started: number;
};

type Page = { day: string; entries: (IndexEntry & { order: number })[] };
type Kv = AgentStorage["kv"];
const PAGE = 64;
const DAY_MS = 86_400_000;
const prefix = "admit/";
const pageKey = (day: string, page: number) => prefix + day + "/" + String(page).padStart(4, "0");

// One page per 64 grants instead of three secondary rows per ticket. Only
// metadata is loaded on cold start. Expiration never scans score history.
// The page name is derived from the same transaction's UTC counter.
export class Admissions {
  private readonly active = new Map<string, string>();
  private readonly addresses = new Map<string, number[]>();
  private order = 0;

  static pages(issued: number) { return Math.ceil(issued / PAGE); }

  static tickets(kv: Kv, day: string, page: number) {
    const record = kv.get<Page>(pageKey(day, page));
    return record?.entries.map(e => e.tokenHash) ?? [];
  }

  constructor(private readonly kv: Kv, day: string, time: number, private readonly ttl: number) {
    // A live ticket can cross one UTC boundary in either direction relative
    // to its first lookup. Include both neighbours for in-flight requests.
    const midnight = Date.parse(day);
    const start = prefix + agentDay(midnight - DAY_MS);
    const end = prefix + agentDay(midnight + 2 * DAY_MS);
    const limit = 3 * Admissions.pages(AGENT_DAILY_LIMIT);
    // Adjacent UTC days can arrive out of order at the authority. Preserve
    // its actual commit order even for two requests in the same millisecond.
    const current = [...kv.list<Page>({ start, end, limit })].flatMap(([, page]) =>
      page.entries.filter(entry => time - entry.started < ttl));
    for (const entry of current.sort((a, b) => a.order - b.order)) {
      this.remember(entry, time);
      this.order = entry.order;
    }
  }

  private remember(entry: IndexEntry, time: number) {
    const { tokenHash, playerId, ipHash, started } = entry;
    this.active.set(playerId, tokenHash);
    if (started > time - 60_000) {
      const times = this.addresses.get(ipHash) ?? [];
      times.push(started);
      this.addresses.set(ipHash, times);
    }
  }

  current(playerId: string) {
    // Preserve tickets from the previous single-row index through cutover.
    return this.active.get(playerId) ?? this.kv.get<string>("active/" + playerId);
  }

  limited(ipHash: string, time: number, limit: number) {
    const cutoff = time - 60_000;
    const recent = (this.addresses.get(ipHash) ?? []).filter(t => t > cutoff);
    this.addresses.set(ipHash, recent);
    const old = this.kv.get<number[]>("ip/" + ipHash) ?? [];
    return recent.length + old.filter(t => t > cutoff).length >= limit;
  }

  append(day: string, slot: number, entry: IndexEntry) {
    const key = pageKey(day, Math.floor((slot - 1) / PAGE));
    const page = this.kv.get<Page>(key) ?? { day, entries: [] };
    page.entries.push({ ...entry, order: ++this.order });
    this.kv.put(key, page);
    this.remember(entry, entry.started);
  }

  // Sweep at most one full page per successful start. A partially filled page
  // can also expire. Cleanup must wait for its newest ticket to expire.
  sweep(time: number, retire: (day: string, hashes: string[]) => void) {
    const oldest = [...this.kv.list<Page>({ start: prefix, end: "admit0", limit: 1 })][0];
    if (oldest) {
      const [key, page] = oldest;
      if (page.entries.every(entry => time - entry.started >= this.ttl)) {
        retire(page.day, page.entries.map(e => e.tokenHash));
        for (const { playerId, tokenHash, ipHash } of page.entries) {
          if (this.active.get(playerId) === tokenHash) this.active.delete(playerId);
          if ((this.addresses.get(ipHash)?.at(-1) ?? 0) <= time - 60_000) this.addresses.delete(ipHash);
        }
        this.kv.delete(key);
      }
    }
  }
}
