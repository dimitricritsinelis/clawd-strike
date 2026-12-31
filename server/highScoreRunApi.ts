import { randomBytes, randomUUID } from "node:crypto";
import {
  SHARED_CHAMPION_RUN_TOKEN_TTL_MS,
  SHARED_CHAMPION_SCORE_RULESET,
  areGameplayProfileIdentitiesEqual,
  createSharedChampionBoardIdentity,
  isSharedChampionControlMode,
  isGameplayProfileCompatibleWithControlMode,
  normalizeSharedChampionRunSummary,
  parseCurrentGameplayProfileIdentity,
  parseStoredGameplayProfileIdentity,
  validateSharedChampionRunSummary,
  type SharedChampionRunFinishRequest,
  type SharedChampionRunFinishResponse,
  type SharedChampionRunStartRequest,
  type SharedChampionRunStartResponse,
} from "../apps/shared/highScore.js";
import { parseCheckpoint } from "../apps/shared/humanRunEvidence.js";
import { privacyOptOut } from "../apps/shared/playPerformance.js";
import { assessEvidence, checkCheckpointSignature, humanTicketTime, issueHumanTicket, stampCheckpoint } from "./highScoreEvidence.js";
import { PLAYER_NAME_MAX_LENGTH, sanitizeValidatedPlayerName } from "../apps/shared/playerName.js";
import {
  isSharedChampionPublicRunSubmissionEnabled,
  protectJsonWriteRequest,
  sha256Hex,
} from "./highScoreSecurity.js";
import { getSharedChampionRunTokenProfileIdentity } from "./store/records.js";
import type { FinishStore, RateLimit, SharedChampionAuditEvent, SharedChampionStore } from "./store/types.js";
import { databaseErrorCode, errorResponse, jsonResponse } from "./http.js";

/**
 * Per-IP ceiling enforced in Postgres so it holds across lambda instances;
 * the in-memory limiter inside protectJsonWriteRequest is per-instance only.
 */
const RUN_RATE_LIMIT: RateLimit = { windowMs: 60_000, maxRequests: 30 };

async function consumeSharedRateLimit(
  store: SharedChampionStore,
  namespace: "run-start" | "run-finish",
  ipFingerprint: string,
): Promise<boolean> {
  const key = `${namespace}:${ipFingerprint}`;
  return store.consumeRateLimit(key, RUN_RATE_LIMIT);
}

/**
 * Ceiling on a run request body. Sized so that an implausible-but-parseable
 * submission still reaches the anti-cheat validator and earns its semantic
 * rejection, while a multi-megabyte body is refused before it is ever buffered.
 */
export const MAX_RUN_BODY_BYTES = 256 * 1024;
// Only a name, map and immutable profile are needed for a start. Reserve
// the larger body limit for multi-hour finish evidence.
export const MAX_START_BODY_BYTES = 2048;

/**
 * Rejections raised before the request cleared the transport gate (wrong
 * content type, cross-origin, rate limited) are unauthenticated and fully
 * attacker-controlled. Writing an audit row for each one turns a request flood
 * into an unbounded write flood against Postgres, so these are logged only.
 */
function logPreAuthRejection(
  eventType: SharedChampionAuditEvent["eventType"],
  status: number,
  reason: string,
  ipFingerprint: string | null,
): void {
  console.warn(
    `[shared-champion] ${eventType} pre-auth rejection status=${status} reason=${reason} `
    + `ip=${(ipFingerprint ?? "unknown").slice(0, 12)}`,
  );
}

/**
 * Rejects an oversized body using the Content-Length header, before request
 * .json() buffers it into memory.
 */
function exceedsRunBodyLimit(request: Request, limit = MAX_RUN_BODY_BYTES): boolean {
  const declared = Number.parseInt(request.headers.get("content-length") ?? "0", 10);
  return Number.isFinite(declared) && declared > limit;
}

function parseRunStartBody(value: unknown): SharedChampionRunStartRequest | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!isSharedChampionControlMode(record.controlMode) || record.mapId !== "bazaar-map") return null;
  // The historical board remains readable. Only disposable test/dev stores
  // still exercise the archived Agent submission and reconciliation flow.
  if (record.controlMode === "agent" && (process.env.NODE_ENV === "production" || process.env.VERCEL)) return null;
  if (typeof record.playerName !== "string" || record.playerName.length > PLAYER_NAME_MAX_LENGTH) return null;
  const profileIdentity = parseCurrentGameplayProfileIdentity(record);
  if (!profileIdentity) return null;
  if (!isGameplayProfileCompatibleWithControlMode(profileIdentity, record.controlMode)) return null;
  const playerName = sanitizeValidatedPlayerName(record.playerName);
  if (playerName === null) return null;
  return {
    playerName,
    controlMode: record.controlMode,
    mapId: record.mapId,
    ...profileIdentity,
  };
}

function parseRunFinishBody(value: unknown): SharedChampionRunFinishRequest | null {
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;
  if (typeof record.runToken !== "string" || record.runToken.trim().length === 0) {
    return null;
  }

  if (record.runToken.length > 160 || record.runToken !== record.runToken.trim()) return null;
  const raw = record.summary;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const values = raw as Record<string, unknown>;
  const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (!["kills", "headshots", "shotsFired", "shotsHit", "finalScore"].every(key => count(values[key]))
    || !Array.isArray(values.headshotsPerWave) || !values.headshotsPerWave.every(count)
    || typeof values.survivalTimeS !== "number" || !Number.isFinite(values.survivalTimeS)
    || typeof values.accuracy !== "number" || !Number.isFinite(values.accuracy) || values.accuracy < 0 || values.accuracy > 100) return null;
  const checkpoint = parseCheckpoint(record.checkpoint);
  if (record.checkpoint !== undefined && !checkpoint) return null;
  const summary = normalizeSharedChampionRunSummary(raw);
  if (!summary) {
    return null;
  }
  const profileIdentity = parseStoredGameplayProfileIdentity(record);
  if (profileIdentity?.profileId === "desktop-agent" && (summary.play || summary.splits || checkpoint ||
      process.env.NODE_ENV === "production" || process.env.VERCEL)) return null;
  if (!profileIdentity) return null;

  return {
    runToken: record.runToken,
    summary,
    ...(checkpoint && { checkpoint }),
    ...profileIdentity,
  };
}

export const MAX_CHECKPOINT_BODY_BYTES = 2048;

export async function handleSharedChampionRunCheckpointRequest(request: Request): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  if (Number(request.headers.get("content-length")) > MAX_CHECKPOINT_BODY_BYTES) return errorResponse(413, "Payload too large.");
  const check = protectJsonWriteRequest(request, {
    rateLimitNamespace: "human-checkpoint", maxRequests: 120, windowMs: 60_000, requireSameOrigin: true,
  });
  if (!check.ok) return errorResponse(check.status, check.error);
  if (!isSharedChampionPublicRunSubmissionEnabled()) return publicRunsDisabledResponse();
  const reader = request.body?.getReader();
  if (!reader) return errorResponse(400, "Invalid checkpoint.");
  const buffer = new Uint8Array(MAX_CHECKPOINT_BODY_BYTES);
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (length + value.length > buffer.length) {
      void reader.cancel().catch(() => {});
      return errorResponse(413, "Payload too large.");
    }
    buffer.set(value, length);
    length += value.length;
  }
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(buffer.subarray(0, length))); }
  catch { return errorResponse(400, "Invalid checkpoint."); }
  if (!body || typeof body !== "object" || Object.keys(body).length !== 2 ||
      !("runToken" in body) || typeof body.runToken !== "string" || !("split" in body)) {
    return errorResponse(400, "Invalid checkpoint.");
  }
  const proof = stampCheckpoint(body.runToken, body.split);
  return proof ? jsonResponse(proof) : errorResponse(422, "Checkpoint could not be confirmed.");
}

function publicRunsDisabledResponse(): Response {
  return errorResponse(
    503,
    "Shared champion submissions are disabled on this deployment.",
  );
}

export async function handleSharedChampionRunStartRequest(
  request: Request,
  store: SharedChampionStore | null,
): Promise<Response> {
  if (request.method !== "POST") {
    return errorResponse(405, "Method not allowed.");
  }

  if (store === null) {
    return errorResponse(
      503,
      "Shared champion storage is unavailable.",
    );
  }

  if (exceedsRunBodyLimit(request, MAX_START_BODY_BYTES)) {
    logPreAuthRejection("run-start", 413, "payload-too-large", null);
    return errorResponse(413, "Payload too large.");
  }

  const writeCheck = protectJsonWriteRequest(request, {
    rateLimitNamespace: "shared-champion-run-start",
    maxRequests: 120,
    windowMs: 60_000,
    requireSameOrigin: true,
  });
  if (writeCheck.ok === false) {
    logPreAuthRejection("run-start", writeCheck.status, writeCheck.error, writeCheck.clientIpFingerprint);
    return errorResponse(writeCheck.status, writeCheck.error);
  }

  if (!isSharedChampionPublicRunSubmissionEnabled()) return publicRunsDisabledResponse();
  const parsedBody = parseRunStartBody(await request.json().catch(() => null));
  if (!parsedBody) {
    return errorResponse(400, "Expected { playerName, controlMode, mapId, profileId, tuningRevision, balanceSeason }.");
  }

  try {
    if (!(await consumeSharedRateLimit(store, "run-start", writeCheck.clientIpFingerprint))) {
      logPreAuthRejection("run-start", 429, "shared-rate-limited", writeCheck.clientIpFingerprint);
      return errorResponse(429, "Too many run starts. Try again later.");
    }
    const runToken = parsedBody.controlMode === "human" ? issueHumanTicket() : randomBytes(32).toString("base64url");
    const issued = await store.issueRunToken({
      runId: randomUUID(),
      tokenHash: sha256Hex(runToken),
      playerName: parsedBody.playerName,
      controlMode: parsedBody.controlMode,
      mapId: parsedBody.mapId,
      profileIdentity: {
        profileId: parsedBody.profileId,
        tuningRevision: parsedBody.tuningRevision,
        balanceSeason: parsedBody.balanceSeason,
      },
      expiresAt: new Date(Date.now() + SHARED_CHAMPION_RUN_TOKEN_TTL_MS[parsedBody.controlMode]),
      clientIpFingerprint: writeCheck.clientIpFingerprint,
      userAgentFingerprint: writeCheck.userAgentFingerprint,
    });

    const issuedIdentity = getSharedChampionRunTokenProfileIdentity(issued);
    if (!issuedIdentity || !areGameplayProfileIdentitiesEqual(issuedIdentity, parsedBody)) {
      throw new Error("Issued run token did not preserve its gameplay profile identity.");
    }
    const responseBody: SharedChampionRunStartResponse = {
      runToken,
      issuedAt: issued.issuedAt,
      expiresAt: issued.expiresAt,
      ...createSharedChampionBoardIdentity(issuedIdentity),
    };

    return jsonResponse(responseBody);
  } catch (error) {
    console.error("[shared-champion] run-start failed", databaseErrorCode(error));
    return errorResponse(500, "Shared champion run start failed.");
  }
}

function reject(status: number, reason: string, champion: SharedChampionRunFinishResponse["champion"] = null): Response {
  return jsonResponse({ accepted: false, updated: false, champion, reason } satisfies SharedChampionRunFinishResponse,
    { status, ...(status === 429 && { headers: { "retry-after": "60" } }) });
}

export async function handleSharedChampionRunFinishRequest(
  request: Request,
  store: SharedChampionStore | null,
): Promise<Response> {
  if (request.method !== "POST") {
    return errorResponse(405, "Method not allowed.");
  }

  if (store === null) {
    return errorResponse(
      503,
      "Shared champion storage is unavailable.",
    );
  }

  if (exceedsRunBodyLimit(request)) {
    logPreAuthRejection("run-finish", 413, "payload-too-large", null);
    return errorResponse(413, "Payload too large.");
  }

  const writeCheck = protectJsonWriteRequest(request, {
    rateLimitNamespace: "shared-champion-run-finish",
    maxRequests: 120,
    windowMs: 60_000,
    requireSameOrigin: true,
  });
  if (writeCheck.ok === false) {
    logPreAuthRejection("run-finish", writeCheck.status, writeCheck.error, writeCheck.clientIpFingerprint);
    return reject(writeCheck.status, writeCheck.error);
  }

  if (!isSharedChampionPublicRunSubmissionEnabled()) return reject(503, "public-runs-disabled");
  const parsed = parseRunFinishBody(await request.json().catch(() => null));
  if (!parsed) return reject(400, "invalid-finish-payload");

  // Authenticate new tokens without a database trip. Old, already-issued
  // 32-byte bearer tokens can finish under their original server-side TTL.
  if (parsed.runToken.startsWith("h1.")) {
    if (humanTicketTime(parsed.runToken) === null) return reject(404, "missing");
  } else if ((process.env.NODE_ENV === "production" || process.env.VERCEL) &&
             !/^[a-zA-Z0-9_-]{43}$/.test(parsed.runToken)) return reject(404, "missing");

  try {
    if (!(await consumeSharedRateLimit(store, "run-finish", writeCheck.clientIpFingerprint))) {
      logPreAuthRejection("run-finish", 429, "shared-rate-limited", writeCheck.clientIpFingerprint);
      return reject(429, "shared-rate-limited");
    }
    const optOut = privacyOptOut(request.headers.get("dnt")) || privacyOptOut(request.headers.get("sec-gpc"));
    return await store.withRunFinish(tx => settle(tx, parsed, writeCheck, optOut));
  } catch (error) {
    console.error("[shared-champion] run-finish failed", databaseErrorCode(error));
    return errorResponse(500, "Shared champion run finish failed.");
  }
}

async function settle(
  store: FinishStore,
  parsed: SharedChampionRunFinishRequest,
  check: { clientIpFingerprint: string; userAgentFingerprint: string },
  optOut: boolean,
): Promise<Response> {
  const tokenHash = sha256Hex(parsed.runToken);
  const { profileId, tuningRevision, balanceSeason, summary, checkpoint } = parsed;
  // The canonical parser rebuilds keys and buff tables in a fixed order.
  const digest = sha256Hex(JSON.stringify([profileId, tuningRevision, balanceSeason, summary, checkpoint]));
  const consumed = await store.consumeRunToken({ tokenHash, digest,
    clientIpFingerprint: check.clientIpFingerprint, userAgentFingerprint: check.userAgentFingerprint });
  if (consumed.receipt) return jsonResponse(consumed.receipt);
  const token = consumed.record;
  const event = {
    eventType: "run-finish", runId: token?.runId ?? null,
    ipFingerprint: check.clientIpFingerprint, userAgentFingerprint: check.userAgentFingerprint,
  };
  const denied = async (status: number, reason: string) => {
    await store.recordAuditEvent({ ...event, outcome: "rejected", reason });
    return reject(status, reason);
  };
  if (consumed.status !== "consumed" || !token) {
    if (!token) return reject(404, "missing");
    return denied(consumed.status === "expired" ? 410 : 409, consumed.status);
  }

  const identity = getSharedChampionRunTokenProfileIdentity(token);
  if (!identity) {
    return denied(409, token.ruleset !== null && token.ruleset !== SHARED_CHAMPION_SCORE_RULESET
      ? "run-token-ruleset-mismatch" : "run-token-profile-missing");
  }
  if (!areGameplayProfileIdentitiesEqual(identity, parsed)) return denied(409, "profile-identity-mismatch");
  if (!isGameplayProfileCompatibleWithControlMode(identity, token.controlMode)) {
    return denied(409, "profile-control-mode-mismatch");
  }
  if (token.mapId !== "bazaar-map") return denied(409, "map-mismatch");
  const playerName = sanitizeValidatedPlayerName(token.playerName);
  const board = {
    mapId: token.mapId, playerName: token.playerName, controlMode: token.controlMode,
    ...identity, boardKey: token.boardKey,
  };
  if (playerName === null) {
    await store.recordAuditEvent({ ...event, outcome: "rejected", reason: "invalid-run-token-player-name", payload: board });
    return reject(422, "invalid-run-token-player-name", await store.getChampion(identity));
  }
  const started = Date.parse(token.issuedAt);
  const ended = token.claimedAt ? Date.parse(token.claimedAt) : Date.now();
  const wallElapsedMs = Math.max(0, ended - started);
  const validation = validateSharedChampionRunSummary(summary, wallElapsedMs, SHARED_CHAMPION_SCORE_RULESET, identity);
  if (!validation.ok) return denied(422, validation.reason);
  const human = token.controlMode === "human";
  if (checkpoint && (!human || !checkCheckpointSignature(tokenHash, checkpoint))) {
    return denied(422, "invalid-checkpoint");
  }
  const evidence = human ? {
    splits: summary.splits ?? [],
    // A privacy signal suppresses storage without changing replay identity.
    ...(!optOut && summary.play && { play: summary.play }),
    ...(checkpoint && { checkpoint: { split: checkpoint.split, observedAt: checkpoint.observedAt } }),
  } : null;
  const reviewReason = evidence ? assessEvidence(summary, evidence, started, ended) : null;
  if (reviewReason === "invalid-evidence") return denied(422, reviewReason);
  const result = await store.finalizeValidatedRun({
    tokenRecord: { ...token, playerName },
    summary, evidence, reviewReason,
    elapsedMs: validation.elapsedMs,
    score: validation.computedScore,
    // Fingerprints remain only in expiring rate, token and audit records.
    clientIpFingerprint: null,
    userAgentFingerprint: null,
  });
  const reason = result.run.reviewStatus === "pending" ? "record-review" : null;
  const response: SharedChampionRunFinishResponse = {
    accepted: true, updated: result.updated, champion: result.champion, reason,
  };
  const { buffUsage: _usage, splits: _splits, play: _play, ...auditSummary } = summary;
  await store.recordAuditEvent({
    ...event, outcome: "accepted", reason,
    ...(human && { receipt: { tokenHash, digest, response } }),
    payload: {
      ...board, playerName, ruleset: token.ruleset, elapsedMs: validation.elapsedMs, wallElapsedMs,
      score: validation.computedScore, updated: result.updated, runId: result.run.runId, summary: auditSummary,
    },
  });
  return jsonResponse(response);
}
