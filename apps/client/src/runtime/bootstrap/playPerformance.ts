import { FRAME_RATES, FRAME_TIMES, LAUNCH_TIMES, PLAY_FAILURES, PLAY_ORIGIN, STALL_COUNTS, privacyOptOut, type Device, type PlayReport } from "../../../../shared/playPerformance";
import { LatencyHistogram } from "../../shared/latencyHistogram";
import { isAutomatedClient } from "../../shared/hostEnvironment";
import { GRAPHICS_FAILED, GRAPHICS_LOST, GRAPHICS_UNAVAILABLE, LaunchError, STARTUP_TIMEOUT } from "./launchError";

type Browser = {
  webdriver?: boolean;
  userAgent?: string;
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
};

export function allowsPlayMetrics(browser: Browser): boolean {
  return !isAutomatedClient(browser) && !browser.globalPrivacyControl && !privacyOptOut(browser.doNotTrack);
}

export function canReportPlay(origin: string, params: URLSearchParams, browser: Browser): boolean {
  if (origin !== PLAY_ORIGIN || !allowsPlayMetrics(browser)) return false;
  // Only ordinary menu sessions. Excludes autostart, diagnostics, QA and graphics overrides.
  for (const [key, value] of params) {
    if (key === "mode" && value === "human") continue;
    if (key !== "name" && key !== "audio" && !key.startsWith("utm_")) return false;
  }
  return true;
}

async function postReport(report: PlayReport): Promise<void> {
  try {
    await fetch("/api/performance", {
      method: "POST", mode: "same-origin", credentials: "omit", redirect: "error",
      referrer: "", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
    });
  } catch {
    // Best effort, including pagehide. Never retry or block gameplay.
  }
}

function bucket<T extends string>(value: number, limits: number[], labels: readonly T[]): T {
  const i = limits.findIndex(upper => value < upper);
  return labels[i < 0 ? limits.length : i]!;
}

function duration(ms: number) {
  return bucket(ms, [1000, 3000, 5000, 10000, 20000, 40000], LAUNCH_TIMES);
}

export class PlayPerformance {
  private ready: Extract<PlayReport, ["ready", string, string, string]> | undefined;
  private failed = false;
  private reported = false;
  private preparationMs = 0;
  private lastFrame: number | null = null;
  private readonly frames = new LatencyHistogram();
  private elapsed = 0;
  private scale = 0;

  constructor(private readonly device?: Device) {}

  prepared(ms: number): void {
    this.preparationMs = ms;
  }

  revealed(submitMs: number): void {
    if (this.reported) return;
    this.ready = ["ready", duration(this.preparationMs), duration(submitMs), "short"];
    this.lastFrame = null;
  }

  // Use raw wall time between live submissions. Break the interval on pauses,
  // countdowns and visibility changes, while retaining completed intervals.
  frame(now: number | null, scale?: number): void {
    if (!this.ready) return;
    if (now !== null && scale) this.scale = scale;
    if (now !== null && this.lastFrame !== null && now > this.lastFrame) {
      this.elapsed += now - this.lastFrame;
      this.frames.record(now - this.lastFrame);
      if (this.elapsed >= 5000) {
        const fps = Math.round(1000 * this.frames.count / this.elapsed);
        this.ready[3] = bucket(fps, [20, 30, 45, 55, 90], FRAME_RATES);
        this.flush();
      }
    }
    this.lastFrame = now;
  }

  flush(): void {
    if (!this.ready) return;
    const complete = this.ready[3] !== "short";
    const frame = (p: number) => complete
      ? bucket(this.frames.percentile(p), [18, 26, 35, 51, 101], FRAME_TIMES) : "short";
    void postReport(this.device ? [...this.ready, this.device, frame(95), frame(99),
      complete ? bucket(this.frames.stalls, [1, 3, 6], STALL_COUNTS) : "short",
      !this.scale ? "unknown" : this.scale < 1 ? "below1x" : this.scale > 1 ? "above1x" : "1x"] : this.ready);
    this.ready = undefined;
    this.reported = true;
  }

  failure(error: unknown): void {
    const banner = error instanceof LaunchError ? error.banner : null;
    const stage = banner === GRAPHICS_UNAVAILABLE ? "webgl"
      : banner === GRAPHICS_FAILED ? "first-draw"
      : banner === GRAPHICS_LOST ? "context-lost"
      : banner === STARTUP_TIMEOUT ? "timeout" : "startup";
    this.reportFailure(stage);
  }

  loopStopped(): void {
    this.reportFailure("loop-stopped");
  }

  private reportFailure(stage: typeof PLAY_FAILURES[number]): void {
    this.flush();
    if (this.failed) return;
    this.failed = true;
    void postReport(this.device ? ["failed", stage, this.device] : ["failed", stage]);
  }
}
