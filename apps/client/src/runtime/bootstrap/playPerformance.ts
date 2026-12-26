import { FRAME_RATES, LAUNCH_TIMES, PLAY_ORIGIN, type PlayReport } from "../../../../shared/playPerformance";
import { isAutomatedClient } from "../../shared/hostEnvironment";
import { GRAPHICS_FAILED, GRAPHICS_LOST, GRAPHICS_UNAVAILABLE, LaunchError, STARTUP_TIMEOUT } from "./launchError";

type Browser = {
  webdriver?: boolean;
  userAgent?: string;
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
};

export function canReportPlay(origin: string, params: URLSearchParams, browser: Browser): boolean {
  if (origin !== PLAY_ORIGIN || isAutomatedClient(browser) || browser.globalPrivacyControl
    || browser.doNotTrack === "1" || browser.doNotTrack === "yes") return false;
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
  private ready: Extract<PlayReport, ["ready", ...string[]]> | undefined;
  private failed = false;
  private reported = false;
  private preparationMs = 0;
  private lastFrame: number | null = null;
  private intervals = 0;
  private elapsed = 0;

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
  frame(now: number | null): void {
    if (!this.ready) return;
    if (now !== null && this.lastFrame !== null && now > this.lastFrame) {
      this.elapsed += now - this.lastFrame;
      this.intervals++;
      if (this.elapsed >= 5000) {
        const fps = Math.round(1000 * this.intervals / this.elapsed);
        this.ready[3] = bucket(fps, [20, 30, 45, 55, 90], FRAME_RATES);
        this.flush();
      }
    }
    this.lastFrame = now;
  }

  flush(): void {
    if (!this.ready) return;
    void postReport(this.ready);
    this.ready = undefined;
    this.reported = true;
  }

  failure(error: unknown): void {
    this.flush();
    if (this.failed) return;
    this.failed = true;
    const banner = error instanceof LaunchError ? error.banner : null;
    void postReport(["failed", banner === GRAPHICS_UNAVAILABLE ? "webgl"
      : banner === GRAPHICS_FAILED ? "first-draw"
      : banner === GRAPHICS_LOST ? "context-lost"
      : banner === STARTUP_TIMEOUT ? "timeout" : "startup"]);
  }
}
