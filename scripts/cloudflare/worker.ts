/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from "cloudflare:workers";
import { agentDay, unpackControl, type Control, type Standing } from "../../apps/shared/agentRanked.js";
import { finishAgentRun, handleAgentRequest, issueAgentTicket } from "../../server/agent/api.js";
import { createAgentReplay } from "../../server/agent/simulation.js";
import { createAgentStore, type AgentStore } from "../../server/agent/store.js";
import type { PlayEnv } from "./config.js";
import { handleCloudflareApi } from "../../server/cloudflareApi.js";
import { fingerprintValue } from "../../server/highScoreSecurity.js";
import { errorResponse, jsonResponse } from "../../server/http.js";
import { responseHeaders } from "./headers.js";
import { serveDemo } from "./demo.js";
import { PublicBoards } from "./publicBoards.js";
import { ApiHealth, operation } from "./apiHealth.js";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./worker.js");
      durableNamespaces: "AgentLeague" | "AgentReplay";
    }
  }
}

// One serial writer for this game's daily allowance and verified standings.
// Only short storage operations run here. No input tapes are persisted.
export class AgentLeague extends DurableObject<PlayEnv> implements AgentStore {
  private readonly records = createAgentStore(this.ctx.storage, Date.now, this.env.CLAWD_RELEASE_SHA);
  start(input: Parameters<AgentStore["start"]>[0]) { return this.records.start(input); }
  claim(input: Parameters<AgentStore["claim"]>[0]) { return this.records.claim(input); }
  settle(...args: Parameters<AgentStore["settle"]>) { return this.records.settle(...args); }
  board(day: string, playerId?: string) { return this.records.board(day, playerId); }
  // Keep private readbacks on the same object as each write. Neither the
  // allowance nor score ordering depends on an edge cache.
  admit(input: Parameters<typeof issueAgentTicket>[1]) { return issueAgentTicket(this.records, input); }
  async confirm(args: Parameters<AgentStore["settle"]>, day: string, playerId: string) {
    return await this.settle(...args) ? this.board(day, playerId) : null;
  }
  // No public HTTP route. Only private, operator-controlled namespace access.
  review(day: string, page?: number, season?: string) { return this.records.review(day, page, season); }
  history(page: number, season?: string) { return this.records.history(page, season); }
}

// Independent objects let simultaneous finishes verify in parallel. The
// optional warm world is only an optimization and can be evicted at any time.
export class AgentReplay extends DurableObject {
  private readonly run = createAgentReplay();
  verify(seed: number, controls: Control[]) {
    return this.run(seed, controls.map(unpackControl));
  }

  async finish(hash: string, encoded: string) {
    const league = this.ctx.exports.AgentLeague.getByName("global");
    return finishAgentRun(hash, JSON.parse(encoded), league, (seed, controls) => this.verify(seed, controls),
      (args, day, playerId) => league.confirm(args, day, playerId));
  }
}

let publicBoard: { standing: Standing; expires: number } | undefined;
let exhaustedDay: string | undefined;
async function agentApi(request: Request, ctx: ExecutionContext): Promise<Response> {
  const now = Date.now();
  const league = ctx.exports.AgentLeague.getByName("global");
  if (request.method === "GET") {
    // Only the anonymous leaderboard can be shared. Keep request-scoped RPC
    // handles and promises out of the cache, including during day rollover.
    const day = agentDay(now);
    if (!publicBoard || publicBoard.standing.day !== day || publicBoard.expires <= now) {
      publicBoard = { standing: await league.board(day), expires: now + 30_000 };
    }
    return jsonResponse(publicBoard.standing);
  }
  const pending = handleAgentRequest(request, {
    async admit(input) {
      // Cache only a definitive refusal. Remaining slots and each successful
      // reservation always come from the same durable authority.
      if (exhaustedDay === input.day) return "daily_limit";
      const status = await league.admit(input);
      if (status === "daily_limit") exhaustedDay = input.day;
      return status;
    },
    async finish(hash, encoded) {
      const reply = await ctx.exports.AgentReplay.getByName(hash).finish(hash, encoded);
      if (reply.ok) publicBoard = undefined;
      return new Response(reply.body, reply);
    },
    board: (day, player) => league.board(day, player),
  }, now);
  // A disconnect during verification must not interrupt settlement after the
  // claim was sealed. The HTTP reply and waitUntil share the same invocation.
  ctx.waitUntil(pending.then(() => {}, () => {}));
  return pending;
}

const publicChampions = new PublicBoards();
const health = new ApiHealth();

// Per-location, per-route protection before global checks. Public reads,
// reports and Human starts cannot spend the quota for Human finishes.
async function route(request: Request, env: PlayEnv, ctx: ExecutionContext, path: string, action: ReturnType<typeof operation>) {
  if (action === "other") return errorResponse(404, "Not found.");
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  if (!ip || ip.includes(",")) return errorResponse(400, "Missing client address.");
  try {
    const key = fingerprintValue("edge:" + action, ip);
    const allowed = await env.AGENT_LIMIT.limit({ key });
    if (!allowed.success) return jsonResponse({ error: "Too many requests. Try again shortly." },
      { status: 429, headers: { "retry-after": "10" } });
  } catch {
    return errorResponse(503, "Service unavailable.");
  }
  const human = path === "/api/high-score" || path === "/api/run/start" || path === "/api/run/finish";
  const dispatch = () => handleCloudflareApi(request, human ? env.SCORES.connectionString : "", task => ctx.waitUntil(task),
    prepared => agentApi(prepared, ctx));
  if (path === "/api/high-score" && request.method === "GET") return publicChampions.read(request, dispatch);
  if (action !== "human-finish" || request.method !== "POST") return dispatch();
  // A closed tab can drop the HTTP response after Postgres has claimed the
  // ticket. Keep that same transaction alive through receipt persistence.
  const pending = dispatch().then(async response => {
    await publicChampions.invalidateWinner(response);
    return response;
  });
  ctx.waitUntil(pending.then(() => {}, () => {}));
  return pending;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const started = Date.now();
    const url = new URL(request.url);
    const demo = env.DEMOS?.[url.pathname];
    if (demo && env.DEMO_MEDIA && url.protocol === "https:") {
      return serveDemo(request, env.DEMO_MEDIA, demo, env.CLAWD_RELEASE_SHA);
    }
    const action = operation(url.pathname, request);
    const response = url.protocol !== "https:" ? errorResponse(403, "HTTPS required.")
      : await route(request, env, ctx, url.pathname, action);
    health.observe(action, response.status, Date.now() - started);
    for (const [key, value] of responseHeaders(env.CLAWD_RELEASE_SHA)) {
      response.headers.set(key, value);
    }
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
} satisfies ExportedHandler<PlayEnv>;
