/// <reference types="@cloudflare/workers-types" />
import type { PlayEnv } from "./config.js";
import { handleCloudflareApi } from "../../server/cloudflareApi.js";
import { fingerprintValue } from "../../server/highScoreSecurity.js";
import { errorResponse } from "../../server/http.js";
import { responseHeaders } from "./headers.js";

// A coarse per-location guard in front of expensive SQL, including anonymous
// reads. Correctness relies on the database clock and atomic limits.
async function route(request: Request, env: PlayEnv, ctx: ExecutionContext) {
  if (new URL(request.url).pathname === "/api/agent") {
    const ip = request.headers.get("cf-connecting-ip")?.trim();
    if (!ip || ip.includes(",")) return errorResponse(400, "Missing client address.");
    try {
      const key = fingerprintValue("agent-edge", ip);
      const allowed = await env.AGENT_LIMIT.limit({ key });
      if (!allowed.success) return errorResponse(429, "Too many requests. Try again shortly.");
    } catch {
      return errorResponse(503, "Scores are unavailable.");
    }
  }
  return handleCloudflareApi(request, env.SCORES.connectionString, task => ctx.waitUntil(task));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const response = await route(request, env, ctx);
    for (const [key, value] of responseHeaders(env.CLAWD_RELEASE_SHA)) {
      response.headers.set(key, value);
    }
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
} satisfies ExportedHandler<PlayEnv>;
