import { DEVICES, FRAME_RATES, FRAME_TIMES, LAUNCH_TIMES, PLAY_FAILURES, PLAY_ORIGIN, RENDER_SCALE, STALL_COUNTS, privacyOptOut, type PlayReport } from "../apps/shared/playPerformance.js";

export const runtime = "nodejs";

function isReport(value: unknown): value is PlayReport {
  if (!Array.isArray(value)) return false;
  if (value[0] === "failed") return PLAY_FAILURES.includes(value[1])
    && (value.length === 2 || (value.length === 3 && DEVICES.includes(value[2])));
  const validDetails = value.length === 9 && DEVICES.includes(value[4]) && RENDER_SCALE.includes(value[8])
    && FRAME_TIMES.includes(value[5]) && FRAME_TIMES.includes(value[6]) && STALL_COUNTS.includes(value[7])
    && value.slice(5, 8).every(bucket => (bucket === "short") === (value[3] === "short"))
    && FRAME_TIMES.indexOf(value[5]) <= FRAME_TIMES.indexOf(value[6]);
  return (value.length === 4 || validDetails) && value[0] === "ready"
    && LAUNCH_TIMES.includes(value[1]) && LAUNCH_TIMES.includes(value[2])
    && (value[3] === "short" || FRAME_RATES.includes(value[3]));
}

// Cap logs per warm instance without storing visitor identifiers or involving the score database.
let minute = 0;
let count = 0;
export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== PLAY_ORIGIN || request.headers.get("origin") !== url.origin || url.search
    || privacyOptOut(request.headers.get("dnt")) || privacyOptOut(request.headers.get("sec-gpc"))) {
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
    const details = report.length === 9
      ? ` device=${report[4]} p95ms=${report[5]} p99ms=${report[6]} stalls=${report[7]} scale=${report[8]}` : "";
    console.info(`[play-performance] ready preparation=${report[1]} submit=${report[2]} fps=${report[3]}` + details);
  } else {
    console.info(`[play-performance] failed stage=${report[1]}` + (report[2] ? ` device=${report[2]}` : ""));
  }
  return new Response(null, { status: 204 });
}
