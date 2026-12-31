import { AGENT_COURSE_ENDPOINT, AGENT_ENDPOINT } from "../../apps/shared/agentRanked.js";

// Fixed labels only. No URL, address, name or token in the log or map keys.
// The same labels separate edge quotas.
export function operation(path: string, request: Request) {
  switch (path) {
    case AGENT_ENDPOINT:
      if (request.method === "GET") return "agent-board";
      return request.headers.get("x-clawd-finish") === "1" ? "agent-finish" : "agent";
    case AGENT_COURSE_ENDPOINT: return "course";
    case "/api/high-score": return "human-board";
    case "/api/run/start": return "human-start";
    case "/api/run/checkpoint": return "human-checkpoint";
    case "/api/run/finish": return "human-finish";
    case "/api/performance": return "performance";
    default: return "other";
  }
}

type Operation = ReturnType<typeof operation>;
const counters = (minute: number) => ({
  minute, total: 0, errors: 0, rejected: 0, limited: 0, unverified: 0, retry: 0, slow: 0, warned: false,
});

// Best-effort signals per warm isolate, with no tracking endpoint, timer,
// external collector or database write. Provider counters remain authoritative.
export class ApiHealth {
  private readonly windows = new Map<Operation, ReturnType<typeof counters>>();

  observe(key: Operation, status: number, elapsedMs: number, now = Date.now()) {
    const minute = Math.floor(now / 60_000);
    let w = this.windows.get(key);
    if (!w || w.minute !== minute) {
      if (w && w.total >= 10) console.info("[api-health]", key, w);
      w = counters(minute);
      this.windows.set(key, w);
    }
    w.total++;
    if (status >= 500) w.errors++;
    else if (status === 429) w.limited++;
    else if (status === 425) w.retry++;
    else if (status === 422) w.unverified++;
    else if (status >= 400) w.rejected++;
    if (elapsedMs >= (key === "agent-finish" ? 10_000 : 2_000)) w.slow++;
    if (w.warned) return;
    const unhealthy = w.errors > 0 || w.total >= 250 || (w.total >= 20 && (
      w.unverified >= w.total / 10 || w.slow >= w.total / 5 ||
      w.retry >= w.total / 5 || w.limited + w.rejected >= w.total / 4
    ));
    if (unhealthy) {
      w.warned = true;
      console.warn("[api-alert]", key, { ...w });
    }
  }
}
