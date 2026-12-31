import { AGENT_MAX_BYTES, handleAgentCourse } from "./agent/api.js";
import { AGENT_COURSE_ENDPOINT, AGENT_ENDPOINT } from "../apps/shared/agentRanked.js";
import { Pool } from "pg";
import { POST as postPerformance } from "../api/performance.js";
import { handleSharedChampionRequest } from "./highScoreApi.js";
import {
  handleSharedChampionRunCheckpointRequest, MAX_CHECKPOINT_BODY_BYTES,
  handleSharedChampionRunFinishRequest,
  handleSharedChampionRunStartRequest,
  MAX_RUN_BODY_BYTES, MAX_START_BODY_BYTES,
} from "./highScoreRunApi.js";
import { databaseErrorCode, errorResponse } from "./http.js";
import { createPostgresStore } from "./store/postgres.js";

// Bound chunked bodies as well as requests with a declared size. Only Cloudflare's
// own client IP may feed the shared handler's fingerprint and database limiter.
async function prepareRunRequest(request: Request, maxBytes: number): Promise<Request | Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return errorResponse(403, "Same-origin requests required.");
  }
  if (!request.headers.get("content-type")?.toLowerCase().match(/^application\/json(?:\s*;|$)/)) {
    return errorResponse(415, "Expected application/json request body.");
  }
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  if (!ip || ip.includes(",")) return errorResponse(400, "Missing client address.");
  if (Number(request.headers.get("content-length")) > maxBytes) {
    return errorResponse(413, "Payload too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) return errorResponse(400, "Missing JSON body.");
  // A start or a short finish usually fits into one transport chunk. Grow
  // only on demand. Never trust the declared length as the actual bound.
  let bytes = new Uint8Array(Math.min(maxBytes, 2048));
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      void reader.cancel().catch(() => {});
      return errorResponse(413, "Payload too large.");
    }
    if (size + value.byteLength > bytes.byteLength) {
      const next = new Uint8Array(Math.min(maxBytes, Math.max(size + value.byteLength, bytes.byteLength * 2)));
      next.set(bytes);
      bytes = next;
    }
    bytes.set(value, size);
    size += value.byteLength;
  }
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-for", ip);
  headers.delete("x-real-ip");
  headers.delete("content-length");
  return new Request(request.url, { method: "POST", headers, body: bytes.subarray(0, size) });
}

export async function handleCloudflareApi(
  request: Request,
  connectionString: string,
  waitUntil: (promise: Promise<unknown>) => void,
  agent?: (request: Request) => Promise<Response>,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api/performance") {
    if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
    const response = await postPerformance(request);
    response.headers.set("cache-control", "no-store");
    return response;
  }
  const ranked = path === AGENT_ENDPOINT;
  const course = path === AGENT_COURSE_ENDPOINT;
  const checkpoint = path === "/api/run/checkpoint";
  if ((ranked || course || checkpoint) && new URL(request.url).protocol !== "https:") return errorResponse(403, "HTTPS required.");
  const read = course || path === "/api/high-score" || (ranked && request.method === "GET");
  if (!read && !ranked && !checkpoint && path !== "/api/run/start" && path !== "/api/run/finish") {
    return errorResponse(404, "Not found.");
  }
  if (read ? request.method !== "GET" : request.method !== "POST") {
    return errorResponse(405, "Method not allowed.");
  }
  // Never allow pg to fall back to the host's defaults, or the development
  // fingerprint key to be used on a public Worker.
  if ((!ranked && !course && !checkpoint && !connectionString?.trim()) || (process.env.PRIVACY_HASH_SECRET?.trim().length ?? 0) < 32) {
    return errorResponse(503, "Scores are unavailable.");
  }
  try {
    if (course) return handleAgentCourse(request);
    const maxBytes = ranked ? AGENT_MAX_BYTES : checkpoint ? MAX_CHECKPOINT_BODY_BYTES
      : path === "/api/run/start" ? MAX_START_BODY_BYTES : MAX_RUN_BODY_BYTES;
    const prepared = read ? request : await prepareRunRequest(request, maxBytes);
    if (prepared instanceof Response) return prepared;
    if (checkpoint) return await handleSharedChampionRunCheckpointRequest(prepared);
    // Never fall back to a second quota or to HTTP Worker replay on failure.
    if (ranked) return agent ? await agent(prepared) : errorResponse(503, "Ranked play is unavailable.");
    // Hyperdrive pools at the origin. Worker sockets belong to one request only.
    // The database is migrated before the Worker is published.
    const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });
    pool.on("error", () => console.warn("[cloudflare] discarded an idle database connection."));
    try {
      const store = createPostgresStore(() => pool, async () => {});
      if (read) return await handleSharedChampionRequest(prepared, store);
      if (path === "/api/run/start") return await handleSharedChampionRunStartRequest(prepared, store);
      return await handleSharedChampionRunFinishRequest(prepared, store);
    } finally {
      waitUntil(pool.end().catch(error => console.warn("[cloudflare] database cleanup failed", databaseErrorCode(error))));
    }
  } catch (error) {
    console.error("[cloudflare] score service failed", databaseErrorCode(error));
    return errorResponse(503, "Scores are unavailable.");
  }
}
