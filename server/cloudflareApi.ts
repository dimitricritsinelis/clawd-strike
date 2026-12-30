import { handleAgentRequest, AGENT_MAX_BYTES } from "./agent/api.js";
import { createPostgresAgentStore } from "./agent/postgres.js";
import { Pool } from "pg";
import { POST as postPerformance } from "../api/performance.js";
import { handleSharedChampionRequest } from "./highScoreApi.js";
import {
  handleSharedChampionRunFinishRequest,
  handleSharedChampionRunStartRequest,
  MAX_RUN_BODY_BYTES,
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
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.byteLength > bytes.byteLength) {
      void reader.cancel().catch(() => {});
      return errorResponse(413, "Payload too large.");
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
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api/performance") {
    if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
    const response = await postPerformance(request);
    response.headers.set("cache-control", "no-store");
    return response;
  }
  const ranked = path === "/api/agent";
  if (ranked && new URL(request.url).protocol !== "https:") return errorResponse(403, "HTTPS required.");
  const read = path === "/api/high-score" || (ranked && request.method === "GET");
  if (!read && !ranked && path !== "/api/run/start" && path !== "/api/run/finish") {
    return errorResponse(404, "Not found.");
  }
  if (read ? request.method !== "GET" : request.method !== "POST") {
    return errorResponse(405, "Method not allowed.");
  }
  // Never allow pg to fall back to the host's defaults, or the development
  // fingerprint key to be used on a public Worker.
  if (!connectionString?.trim() || (process.env.PRIVACY_HASH_SECRET?.trim().length ?? 0) < 32) {
    return errorResponse(503, "Scores are unavailable.");
  }
  try {
    const prepared = read ? request : await prepareRunRequest(request, ranked ? AGENT_MAX_BYTES : MAX_RUN_BODY_BYTES);
    if (prepared instanceof Response) return prepared;
    // Hyperdrive pools at the origin. Worker sockets belong to one request only.
    // The database is migrated before the Worker is published.
    const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });
    pool.on("error", () => console.warn("[cloudflare] discarded an idle database connection."));
    try {
      if (ranked) {
        return await handleAgentRequest(prepared, createPostgresAgentStore(pool));
      }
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
