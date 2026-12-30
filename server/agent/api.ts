import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  AGENT_HZ, AGENT_SEASON, MAX_ACTIONS, unpackControl, type Control, type Ticket, type Receipt, type VerifiedResult,
} from "../../apps/shared/agentRanked.js";
import { PLAYER_NAME_MAX_LENGTH, sanitizeValidatedPlayerName } from "../../apps/shared/playerName.js";
import { fingerprintValue, isSharedChampionPublicRunSubmissionEnabled, protectJsonWriteRequest, sha256Hex } from "../highScoreSecurity.js";
import { errorResponse, jsonResponse } from "../http.js";
import type { AgentStore } from "./store.js";
import { replayAgentRun } from "./simulation.js";

// Five bounded integers per 12 Hz decision. Even a full 120-second assault
// fits in 64 KiB without compression. The edge also bounds chunked bodies.
export const AGENT_MAX_BYTES = 64 * 1024;
function validTape(value: unknown): value is Control[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= MAX_ACTIONS && value.every((row: unknown) =>
    Array.isArray(row) && row.length === 5 && row.every(Number.isSafeInteger)
    && Math.abs(row[0]) <= 10_000 && Math.abs(row[1]) <= 10_000
    && Math.abs(row[2]) <= 1_800_000 && Math.abs(row[3]) <= 1_800_000 && row[4] >= 0 && row[4] <= 15);
}

function validTicket(token: unknown): token is string {
  if (typeof token !== "string" || !/^[a-f0-9]{128}$/.test(token)) return false;
  const expected = fingerprintValue(AGENT_SEASON + "/ticket", token.slice(0, 64));
  return timingSafeEqual(Buffer.from(token.slice(64)), Buffer.from(expected));
}

function invalid() { return errorResponse(400, "Invalid agent request."); }

export async function handleAgentRequest(request: Request, store: AgentStore, now = Date.now()): Promise<Response> {
  const day = new Date(now).toISOString().slice(0, 10);
  if (request.method === "GET") return jsonResponse(await store.board(day));
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  if (Number(request.headers.get("content-length")) > AGENT_MAX_BYTES) return errorResponse(413, "Payload too large.");
  const check = protectJsonWriteRequest(request, {
    rateLimitNamespace: AGENT_SEASON, maxRequests: 120, windowMs: 60_000, requireSameOrigin: true,
  });
  if (!check.ok) return errorResponse(check.status, check.error);
  if (!isSharedChampionPublicRunSubmissionEnabled()) return errorResponse(503, "Ranked play is paused.");
  const raw: unknown = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  const body = raw as Record<string, unknown>;
  if (body.season !== AGENT_SEASON || Object.keys(body).length !== 4) return invalid();

  if (body.op === "start") {
    if (typeof body.name !== "string" || body.name.length > PLAYER_NAME_MAX_LENGTH) return invalid();
    const browser = body.key === null;
    const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-clawd-agent=([a-f0-9]{64})(?:;|$)/)?.[1];
    const key = browser ? cookie ?? randomBytes(32).toString("hex") : body.key;
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return invalid();
    const name = sanitizeValidatedPlayerName(body.name);
    if (!name) return invalid();
    const playerId = fingerprintValue(AGENT_SEASON + "/player", key);
    const id = randomBytes(32).toString("hex");
    const token = id + fingerprintValue(AGENT_SEASON + "/ticket", id);
    const seed = Number.parseInt(fingerprintValue(AGENT_SEASON + "/day", day).slice(0, 8), 16) || 1;
    const status = await store.start({
      tokenHash: sha256Hex(token), playerId, name, day, ipHash: check.clientIpFingerprint, seed,
    });
    if (status === "limited") return errorResponse(429, "Too many attempts. Wait one minute.");
    const response = jsonResponse({
      token, day, seed, tag: playerId.slice(0, 8), standing: await store.board(day, playerId),
    } satisfies Ticket);
    if (browser) {
      response.headers.set("set-cookie",
        "__Host-clawd-agent=" + key + "; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000");
    }
    return response;
  }

  if (body.op !== "finish" || !validTicket(body.token) || !validTape(body.tape)) return invalid();
  const tokenHash = sha256Hex(body.token);
  const digest = sha256Hex(JSON.stringify(body.tape));
  const minimumMs = Math.floor((body.tape.length - 1) * 1000 / AGENT_HZ);
  const claim = await store.claim({ tokenHash, digest, minimumMs });
  if (claim.status === "early") return errorResponse(425, "Run clock still active.");
  if (claim.status === "pending") return errorResponse(425, "Score verification in progress.");
  if (claim.status === "missing") return errorResponse(410, "Run expired.");
  if (claim.status === "conflict") return errorResponse(409, "Run already submitted.");
  if (claim.status !== "cached" && claim.status !== "claimed") return invalid();

  let result: VerifiedResult | null = claim.result;
  if (claim.status === "claimed") {
    // Only this request can simulate or settle the ticket. No database
    // transaction spans the replay. No client result or game state is trusted.
    const replay = replayAgentRun(claim.seed, body.tape.map(unpackControl));
    if (replay) {
      const { score, kills, headshots, shotsFired, shotsHit, ticks, endReason } = replay;
      result = { score, kills, headshots, shotsFired, shotsHit, ticks, endReason };
    }
    if (!await store.settle(tokenHash, digest, result)) return errorResponse(409, "Run could not be confirmed.");
  }
  if (!result) return errorResponse(422, "Controls do not reproduce a complete assault.");
  return jsonResponse({ result, standing: await store.board(claim.day, claim.playerId) } satisfies Receipt);
}
