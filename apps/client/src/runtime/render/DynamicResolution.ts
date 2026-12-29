/**
 * Keep the original frame on fast hardware. Desktop can reduce the cost of
 * individual effects before changing the resolution of the whole image.
 * Revert unhelpful changes and back off after failed recovery probes.
 */
export type DynamicResolutionOptions = {
  maxPixelRatio: number;
  minPixelRatio: number;
  /** Ratio change per level. */
  step?: number;
  /** Frame interval to hold, in ms (60 fps). */
  targetFrameMs?: number;
  /** Only offer steps for effects the desktop actually uses and hasn't pinned. */
  desktop?: {
    ao: boolean;
    msaa: boolean;
    startPixelRatio?: number;
    history?: { level: number | null; save: (level: number) => void } | undefined;
  };
};

export const DESKTOP_START_PIXELS = 2560 * 1440;
/** The canvas AA request is immutable. Budget it against the largest eligible draw. */
export function withinDesktopSampleBudget(width: number, height: number, dpr: number): boolean {
  return width * height * dpr ** 2 <= DESKTOP_START_PIXELS;
}

const WINDOW_MS = 1000;
const COUNTDOWN_WINDOW_MS = 500;
const WARMUP_MS = 3000;
const DESKTOP_WARMUP_MS = 2000;
const HOLD_MS = 6000;
const DESKTOP_HOLD_MS = 20_000;
const MAX_BACKOFF_MS = 60_000;
const IGNORED_INTERVAL_MS = 250;

export class DynamicResolution {
  readonly levels: readonly number[];
  private level = 0;
  private readonly targetFrameMs: number;
  private readonly desktop: DynamicResolutionOptions["desktop"];
  private samples: number[] = [];
  private windowStartMs: number | null = null;
  private startedAtMs: number | null = null;
  private lastChangeAtMs = 0;
  private holdMs: number;
  private pending: { from: number; beforeMs: number; kind: "down" | "up" } | null = null;
  private cpuBoundUntilMs = 0;
  private slowWindows = 0;
  private stableWindows = 0;
  private combatUntilMs = 0;
  private canRaiseDuringCountdown = false;

  constructor(options: DynamicResolutionOptions) {
    const step = options.step ?? 0.25;
    if (!(step >= 0.001)) throw new RangeError("Pixel ratio step must be at least 0.001");
    this.desktop = options.desktop;
    this.holdMs = this.desktop ? DESKTOP_HOLD_MS : HOLD_MS;
    const levels: number[] = [options.maxPixelRatio];
    if (this.desktop?.ao) levels.push(options.maxPixelRatio);
    if (this.desktop?.msaa) levels.push(options.maxPixelRatio);
    const start = this.desktop?.startPixelRatio ?? options.maxPixelRatio;
    let ratio = options.maxPixelRatio;
    while (ratio > options.minPixelRatio + 1e-6) {
      const delta = this.desktop && ratio <= 1 ? 0.125 : step;
      const floor = ratio > start ? start : options.minPixelRatio;
      ratio = Math.max(ratio - delta, this.desktop && ratio > 1 ? Math.max(1, floor) : floor);
      // Preserve the exact budget (e.g. 2/3 on UHD) and step down from
      // there, so the next probe makes a meaningful difference in pixels.
      if (ratio === start) this.level = levels.length;
      levels.push(ratio === start ? start : Math.round(ratio * 1000) / 1000);
    }
    this.levels = levels;
    this.canRaiseDuringCountdown = this.level > 0;
    const saved = this.desktop?.history?.level;
    if (saved != null && Number.isInteger(saved) && saved >= this.level && saved < levels.length) {
      this.level = saved;
      this.canRaiseDuringCountdown = false;
    }
    this.targetFrameMs = options.targetFrameMs ?? 1000 / 60;
  }

  get pixelRatio(): number {
    return this.levels[this.level]!;
  }

  /** Keep all 24 horizon samples at each grid point and full-resolution depth. */
  get aoPixelRatio(): number {
    return this.desktop?.ao && this.level > 0 ? 0.5 : 1;
  }

  get allowMsaa(): boolean {
    if (!this.desktop) return true;
    return this.desktop.msaa && (this.level === 0 || (this.desktop.ao && this.level === 1));
  }

  markCombat(nowMs: number): void {
    if (this.desktop) this.combatUntilMs = nowMs + 2500;
  }

  /** Records the interval between real draws. Returns true on any quality change. */
  sample(intervalMs: number, nowMs: number, countdownS = 0, reusableMsaa = false): boolean {
    this.startedAtMs ??= nowMs;
    if (!(intervalMs > 0)) {
      this.samples.length = 0;
      this.windowStartMs = null;
      this.slowWindows = 0;
      this.stableWindows = 0;
      this.lastChangeAtMs = nowMs;
      return false;
    }
    if (!this.desktop && intervalMs > IGNORED_INTERVAL_MS) return false;
    const calibrating = this.desktop && countdownS > 0;
    const warmup = calibrating ? COUNTDOWN_WINDOW_MS : this.desktop ? DESKTOP_WARMUP_MS : WARMUP_MS;
    if (nowMs - this.startedAtMs < warmup) return false;
    this.windowStartMs ??= nowMs;
    this.samples.push(intervalMs);
    // A long stall cannot make a window on its own. Repeated long frames
    // still count, including visible desktop sessions below four FPS.
    if (nowMs - this.windowStartMs < (calibrating ? COUNTDOWN_WINDOW_MS : WINDOW_MS) || this.samples.length < 5) return false;
    const sorted = this.samples.sort((a, b) => a - b);
    // Vsync can leave the median at 16.7 ms even with frequent 33 ms
    // frames. Trim a stall and bound any remaining spikes relative to the
    // median. Screenshot readbacks should not masquerade as sustained load.
    sorted.pop();
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const limit = this.desktop ? median * 2 : Infinity;
    const mean = sorted.reduce((total, value) => total + Math.min(value, limit), 0) / sorted.length;
    const cost = Math.max(mean, median);
    this.samples = [];
    this.windowStartMs = nowMs;
    return this.decide(cost, nowMs, calibrating ? countdownS : 0, reusableMsaa);
  }

  private decide(costMs: number, nowMs: number, countdownS: number, reusableMsaa: boolean): boolean {
    // Switching to a validated single-sample buffer needs no allocation.
    // This can recover a few missed refreshes without blurring the world.
    const cheapAaDrop = reusableMsaa && this.allowMsaa && this.level === (this.desktop?.ao ? 1 : 0);
    const slow = costMs > this.targetFrameMs * (cheapAaDrop ? 1.08 : 1.12);
    const holding = costMs <= this.targetFrameMs * 1.03;
    const combat = nowMs < this.combatUntilMs;
    const canResize = !combat || costMs > this.targetFrameMs * 1.25;

    if (this.pending) {
      const { from, beforeMs, kind } = this.pending;
      if (kind === "down" && costMs > beforeMs * 0.93) {
        // Keep the original baseline through the effect changes and one
        // actual pixel reduction. Unchanged effect cost alone cannot rule
        // out a GPU bottleneck in the rest of the frame.
        if (this.desktop && (canResize || cheapAaDrop) && this.level < this.levels.length - 1
          && this.pixelRatio === this.levels[from]) {
          return this.setLevel(this.level + 1, nowMs);
        }
        this.pending = null;
        this.cpuBoundUntilMs = nowMs + MAX_BACKOFF_MS / 2;
        return this.setLevel(from, nowMs);
      }
      this.pending = null;
      if (kind === "up" && !holding) {
        this.canRaiseDuringCountdown = false;
        this.holdMs = Math.min(this.holdMs * 2, MAX_BACKOFF_MS);
        return this.setLevel(from, nowMs);
      }
      if (kind === "up") this.holdMs = this.desktop ? DESKTOP_HOLD_MS : HOLD_MS;
      if (!countdownS) return false;
    }

    this.slowWindows = slow ? this.slowWindows + 1 : 0;
    // Count only settled, active windows. Neither a short probe nor a
    // countdown without enemies moving is evidence for the next visit.
    if (this.desktop?.history && !countdownS) {
      this.stableWindows = holding ? this.stableWindows + 1 : 0;
      if (this.stableWindows >= 10 && !combat) {
        this.desktop.history.save(this.level);
        this.stableWindows = 0;
      }
    }
    if (this.slowWindows >= (this.desktop ? 2 : 1) && this.level < this.levels.length - 1 && nowMs >= this.cpuBoundUntilMs
      && (canResize || cheapAaDrop)) {
      this.canRaiseDuringCountdown = false;
      this.pending = { from: this.level, beforeMs: costMs, kind: "down" };
      return this.setLevel(this.level + 1, nowMs);
    }
    // Leave time to measure and undo a failed upgrade before the clock expires.
    const tryHigher = countdownS ? countdownS > 1.25 && this.canRaiseDuringCountdown : nowMs - this.lastChangeAtMs >= this.holdMs;
    if (holding && this.level > 0 && !combat && tryHigher) {
      this.pending = { from: this.level, beforeMs: costMs, kind: "up" };
      return this.setLevel(this.level - 1, nowMs);
    }
    return false;
  }

  private setLevel(level: number, nowMs: number): boolean {
    this.slowWindows = 0;
    this.stableWindows = 0;
    this.lastChangeAtMs = nowMs;
    if (level === this.level) return false;
    this.level = level;
    return true;
  }
}
