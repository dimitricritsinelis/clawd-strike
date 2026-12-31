import { AGENT_ENDPOINT, AGENT_SEASON, type Standing } from "../../../shared/agentRanked";

// A reference for the spectator only. No session, name, cookies or score
// claims. A ranked attempt always uses the authoritative start response.
// null means an empty board. undefined means no usable reference.
type Reference = number | null | undefined;
let snapshot: { day: string; value: Promise<Reference> } | undefined;
const key = "clawd-strike:" + AGENT_SEASON + ":world";

function score(value: unknown): Reference {
  if (value === null) return null;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function rememberWorld(board: Standing): void {
  if (!board || typeof board.day !== "string") return;
  const value = score(board.record === null ? null : board.record?.score);
  if (value === undefined) return;
  snapshot = { day: board.day, value: Promise.resolve(value) };
  // The lobby can navigate into a fresh runtime. Reuse its anonymous lookup.
  try { sessionStorage.setItem(key, JSON.stringify({ day: board.day, score: value, at: Date.now() })); }
  catch { /* Memory is sufficient for retries. */ }
}

export function worldReference(day: string): Promise<Reference> {
  if (snapshot?.day === day) return snapshot.value;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (cached?.day === day && cached.at <= Date.now() && cached.at >= Date.now() - 60_000) {
      snapshot = { day, value: Promise.resolve(score(cached.score)) };
      return snapshot.value;
    }
  } catch { /* Optional storage. */ }
  const value = fetch(AGENT_ENDPOINT, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(4_500),
  }).then(async response => {
    if (!response.ok) return undefined;
    const board: Standing = await response.json();
    return board.day === day ? score(board.record === null ? null : board.record?.score) : undefined;
  }).catch(() => undefined);
  snapshot = { day, value };
  return value;
}
