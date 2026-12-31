import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  AGENT_HZ, AGENT_SEASON, LAST_AGENT_BUTTON_MASK, MAX_ACTIONS, SPRINT_ACTIONS, agentDay, normalizeAgentModel, unpackControl,
  type Control, type Ticket, type Receipt, type VerifiedResult,
} from "../../apps/shared/agentRanked.js";
import { PLAYER_NAME_MAX_LENGTH, sanitizeValidatedPlayerName } from "../../apps/shared/playerName.js";
import { fingerprintValue, isSharedChampionPublicRunSubmissionEnabled, protectJsonWriteRequest, sha256Hex } from "../highScoreSecurity.js";
import { errorResponse, jsonResponse } from "../http.js";
import type { AgentStore, StartStatus } from "./store.js";
import { replayAgentRun } from "./simulation.js";

// Bound even the longest possible overtime tape, including chunked requests.
export const AGENT_MAX_BYTES = 256 * 1024;
function validTape(value: unknown): value is Control[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= MAX_ACTIONS && value.every((row: unknown) =>
    Array.isArray(row) && row.length === 5 && row.every(Number.isSafeInteger)
    && Math.abs(row[0]) <= 10_000 && Math.abs(row[1]) <= 10_000
    && Math.abs(row[2]) <= 1_800_000 && Math.abs(row[3]) <= 1_800_000 && row[4] >= 0 && row[4] <= LAST_AGENT_BUTTON_MASK);
}

function validTicket(token: unknown): token is string {
  if (typeof token !== "string" || !/^[a-f0-9]{128}$/.test(token)) return false;
  const expected = fingerprintValue(AGENT_SEASON + "/ticket", token.slice(0, 64));
  return timingSafeEqual(Buffer.from(token.slice(64)), Buffer.from(expected));
}

function invalid() { return errorResponse(400, "Invalid agent request."); }

function dailySeed(day: string) {
  return Number.parseInt(fingerprintValue(AGENT_SEASON + "/day", day).slice(0, 8), 16) || 1;
}

// No ticket, installation key, score query or future course on this route.
export function handleAgentCourse(request: Request, now = Date.now()): Response {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed.");
  const day = agentDay(now);
  return jsonResponse({ day, seed: dailySeed(day), season: AGENT_SEASON });
}

type Admission = Pick<Parameters<AgentStore["start"]>[0], "day" | "name" | "model" | "playerId" | "ipHash">;

// Keep ticket generation and the authoritative reservation in one RPC.
// Only keyed fingerprints cross this boundary. The installation key stays
// with the caller and the admission handler.
export async function issueAgentTicket(store: AgentStore, input: Admission): Promise<Exclude<StartStatus, "started"> | Ticket> {
  const { day, playerId } = input;
  const id = randomBytes(32).toString("hex");
  const token = id + fingerprintValue(AGENT_SEASON + "/ticket", id);
  const seed = dailySeed(day);
  const status = await store.start({ ...input, tokenHash: sha256Hex(token), seed });
  if (status !== "started") return status;
  const standing = await store.board(day, playerId);
  return { token, day, seed, tag: playerId.slice(0, 8), standing };
}

type Gateway = Pick<AgentStore, "board"> & {
  admit(input: Admission): ReturnType<typeof issueAgentTicket>;
  finish(tokenHash: string, encoded: string): Promise<Response>;
};

export async function handleAgentRequest(
  request: Request, store: AgentStore | Gateway, now = Date.now(),
): Promise<Response> {
  const day = agentDay(now);
  if (request.method === "GET") return jsonResponse(await store.board(day));
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  if (Number(request.headers.get("content-length")) > AGENT_MAX_BYTES) return errorResponse(413, "Payload too large.");
  // A wave of starts must not prevent already-issued tickets from finishing.
  // Older clients can still submit their tape using the original bucket.
  const marker = request.headers.get("x-clawd-finish");
  if (marker !== null && marker !== "1") return invalid();
  const check = protectJsonWriteRequest(request, {
    rateLimitNamespace: marker ? AGENT_SEASON + "/finish" : AGENT_SEASON,
    maxRequests: 120, windowMs: 60_000, requireSameOrigin: true,
  });
  if (!check.ok) return check.status === 429 && marker
    ? jsonResponse({ error: check.error }, { status: 429, headers: { "retry-after": "60" } })
    : errorResponse(check.status, check.error);
  if (!isSharedChampionPublicRunSubmissionEnabled()) return errorResponse(503, "Ranked play is paused.");
  let raw: unknown, encoded: string;
  try {
    encoded = await request.text();
    raw = JSON.parse(encoded);
  } catch { return invalid(); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  const body = raw as Record<string, unknown>;
  const hasModel = body.op === "start" && Object.hasOwn(body, "model");
  if (body.season !== AGENT_SEASON || Object.keys(body).length !== (hasModel ? 5 : 4)) return invalid();

  if (body.op === "start") {
    if (marker || typeof body.name !== "string" || body.name.length > PLAYER_NAME_MAX_LENGTH) return invalid();
    const browser = body.key === null;
    const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-clawd-agent=([a-f0-9]{64})(?:;|$)/)?.[1];
    const key = browser ? cookie ?? randomBytes(32).toString("hex") : body.key;
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return invalid();
    const name = sanitizeValidatedPlayerName(body.name);
    const model = normalizeAgentModel(body.model);
    if (!name || (hasModel && !model)) return invalid();
    const playerId = fingerprintValue(AGENT_SEASON + "/player", key);
    const input = { playerId, name, ...(model && { model }), day, ipHash: check.clientIpFingerprint };
    const status = await ("admit" in store ? store.admit(input) : issueAgentTicket(store, input));
    if (status === "limited") return errorResponse(429, "Too many attempts. Wait one minute.");
    if (status === "daily_limit") {
      const reset = Date.parse(day) + 86_400_000;
      return jsonResponse({ error: "Ranked attempts are full for today. Training is available.", code: status },
        { status: 429, headers: { "retry-after": String(Math.ceil((reset - now) / 1000)) } });
    }
    const response = jsonResponse(status);
    if (browser) {
      response.headers.set("set-cookie",
        "__Host-clawd-agent=" + key + "; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000");
    }
    return response;
  }

  if ((body.op !== "finish" && body.op !== "overtime") || !validTicket(body.token)) return invalid();
  const tokenHash = sha256Hex(body.token);
  // Only authenticated, bounded requests reach the ticket's object. Keep
  // validation, canonicalization, replay and settlement off the HTTP CPU clock.
  if ("finish" in store) return store.finish(tokenHash, encoded);
  return finishAgentRun(tokenHash, body, store);
}

type Replay = (seed: number, tape: Control[]) =>
  ReturnType<typeof replayAgentRun> | Promise<ReturnType<typeof replayAgentRun>>;

export async function finishAgentRun(
  tokenHash: string, body: Record<string, unknown>, store: AgentStore,
  verify: Replay = (seed, tape) => replayAgentRun(seed, tape.map(unpackControl)),
  confirm?: (args: Parameters<AgentStore["settle"]>, day: string, playerId: string) => Promise<Ticket["standing"] | null>,
): Promise<Response> {
  const extra = body.op === "overtime";
  if (!validTape(body.tape) || extra !== (body.tape.length > SPRINT_ACTIONS)) return invalid();
  const digest = sha256Hex(JSON.stringify(body.tape));
  const sprintDigest = extra ? sha256Hex(JSON.stringify(body.tape.slice(0, SPRINT_ACTIONS))) : undefined;
  const minimumMs = Math.floor((body.tape.length - 1) * 1000 / AGENT_HZ);
  const claim = await store.claim({ tokenHash, digest, minimumMs, ...(sprintDigest ? { sprintDigest } : {}) });
  if (claim.status === "early") return errorResponse(425, "Run clock still active.");
  if (claim.status === "pending") {
    return jsonResponse({ error: "Score verification in progress." },
      { status: 425, headers: { "retry-after": "6",
        ...(claim.reclaimAfter && { "x-clawd-reclaim-after": String(claim.reclaimAfter) }) } });
  }
  if (claim.status === "missing") return errorResponse(410, "Run expired.");
  if (claim.status === "exhausted") return errorResponse(409, "Verification could not complete.");
  if (claim.status === "conflict") return errorResponse(409, "Run already submitted.");
  if (claim.status !== "cached" && claim.status !== "claimed") return invalid();

  let result: VerifiedResult | null = claim.result;
  let standing: Ticket["standing"] | null = null;
  if (claim.status === "claimed") {
    // Only this request can simulate or settle the ticket. No database
    // transaction spans the replay. No client result or game state is trusted.
    const replay = await verify(claim.seed, body.tape);
    if (replay && (!extra || replay.qualified)) {
      const { headshotsPerWave: _waves, ...verified } = replay;
      result = verified;
    }
    const args: Parameters<AgentStore["settle"]> = [tokenHash, digest, result, sprintDigest, claim.generation];
    if (confirm && result) {
      standing = await confirm(args, claim.day, claim.playerId);
      if (!standing) return errorResponse(409, "Run could not be confirmed.");
    } else if (!await store.settle(...args)) return errorResponse(409, "Run could not be confirmed.");
  }
  if (!result) return errorResponse(422, "Controls do not reproduce a complete assault.");
  return jsonResponse({ result, standing: standing ?? await store.board(claim.day, claim.playerId) } satisfies Receipt);
}
