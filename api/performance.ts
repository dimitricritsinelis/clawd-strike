import { FRAME_RATES, LAUNCH_TIMES, PLAY_FAILURES, PLAY_ORIGIN, type PlayReport } from "../apps/shared/playPerformance.js";

export const runtime = "nodejs";

function isReport(value: unknown): value is PlayReport {
  if (!Array.isArray(value)) return false;
  if (value[0] === "failed") return value.length === 2 && PLAY_FAILURES.includes(value[1]);
  return value.length === 4 && value[0] === "ready"
    && LAUNCH_TIMES.includes(value[1]) && LAUNCH_TIMES.includes(value[2])
    && (value[3] === "short" || FRAME_RATES.includes(value[3]));
}

// Cap logs per warm instance without storing visitor identifiers or involving the score database.
let minute = 0;
let count = 0;
export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== PLAY_ORIGIN || request.headers.get("origin") !== url.origin || url.search
    || request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") {
    return new Response(null, { status: 403 });
  }
  if (request.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > 128) return new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  let report: unknown;
  try {
    // Enforce the limit even when a proxy strips Content-Length.
    const bytes = new Uint8Array(128);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        void reader.cancel().catch(() => {});
        return new Response(null, { status: 413 });
      }
      bytes.set(value, size);
      size += value.length;
    }
    report = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!isReport(report)) return new Response(null, { status: 400 });
  const current = Math.floor(Date.now() / 60000);
  if (minute !== current) {
    minute = current;
    count = 0;
  }
  if (count >= 120) return new Response(null, { status: 429 });
  count++;
  if (report[0] === "ready") {
    console.info(`[play-performance] ready preparation=${report[1]} submit=${report[2]} fps=${report[3]}`);
  } else {
    console.info(`[play-performance] failed stage=${report[1]}`);
  }
  return new Response(null, { status: 204 });
}
