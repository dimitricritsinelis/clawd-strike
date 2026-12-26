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
  desktop?: { ao: boolean; msaa: boolean };
};

const WINDOW_MS = 1000;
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

  constructor(options: DynamicResolutionOptions) {
    const step = options.step ?? 0.25;
    if (!(step >= 0.001)) throw new RangeError("Pixel ratio step must be at least 0.001");
    this.desktop = options.desktop;
    this.holdMs = this.desktop ? DESKTOP_HOLD_MS : HOLD_MS;
    const levels: number[] = [options.maxPixelRatio];
    if (this.desktop?.ao) levels.push(options.maxPixelRatio);
    if (this.desktop?.msaa) levels.push(options.maxPixelRatio);
    let ratio = options.maxPixelRatio;
    while (ratio > options.minPixelRatio + 1e-6) {
      const delta = this.desktop && ratio <= 1 ? 0.125 : step;
      const floor = this.desktop && ratio > 1 ? Math.max(1, options.minPixelRatio) : options.minPixelRatio;
      ratio = Math.max(ratio - delta, floor);
      levels.push(Math.round(ratio * 1000) / 1000);
    }
    this.levels = levels;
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

  /** Records the interval between real draws. Returns true on any quality change. */
  sample(intervalMs: number, nowMs: number): boolean {
    this.startedAtMs ??= nowMs;
    if (!(intervalMs > 0)) {
      this.samples.length = 0;
      this.windowStartMs = null;
      this.slowWindows = 0;
      this.lastChangeAtMs = nowMs;
      return false;
    }
    if (!this.desktop && intervalMs > IGNORED_INTERVAL_MS) return false;
    if (nowMs - this.startedAtMs < (this.desktop ? DESKTOP_WARMUP_MS : WARMUP_MS)) return false;
    this.windowStartMs ??= nowMs;
    this.samples.push(intervalMs);
    // A long stall cannot make a window on its own. Repeated long frames
    // still count, including visible desktop sessions below four FPS.
    if (nowMs - this.windowStartMs < WINDOW_MS || this.samples.length < 5) return false;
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
    return this.decide(cost, nowMs);
  }

  private decide(costMs: number, nowMs: number): boolean {
    const slow = costMs > this.targetFrameMs * 1.12;
    const holding = costMs <= this.targetFrameMs * 1.03;

    if (this.pending) {
      const { from, beforeMs, kind } = this.pending;
      if (kind === "down" && costMs > beforeMs * 0.93) {
        // A vsync-limited GPU can still miss the same refresh after changing
        // one effect. Try the next distinct lever once, then undo both if
        // even the combined saving fails to move cadence (e.g. CPU bound).
        if (this.desktop && this.level === from + 1 && this.level < this.levels.length - 1
          && this.pixelRatio === this.levels[from]) {
          return this.setLevel(this.level + 1, nowMs);
        }
        this.pending = null;
        this.cpuBoundUntilMs = nowMs + MAX_BACKOFF_MS / 2;
        return this.setLevel(from, nowMs);
      }
      this.pending = null;
      if (kind === "up" && !holding) {
        this.holdMs = Math.min(this.holdMs * 2, MAX_BACKOFF_MS);
        return this.setLevel(from, nowMs);
      }
      if (kind === "up") this.holdMs = this.desktop ? DESKTOP_HOLD_MS : HOLD_MS;
      return false;
    }

    this.slowWindows = slow ? this.slowWindows + 1 : 0;
    if (this.slowWindows >= (this.desktop ? 2 : 1) && this.level < this.levels.length - 1 && nowMs >= this.cpuBoundUntilMs) {
      this.pending = { from: this.level, beforeMs: costMs, kind: "down" };
      return this.setLevel(this.level + 1, nowMs);
    }
    if (holding && this.level > 0 && nowMs - this.lastChangeAtMs >= this.holdMs) {
      this.pending = { from: this.level, beforeMs: costMs, kind: "up" };
      return this.setLevel(this.level - 1, nowMs);
    }
    return false;
  }

  private setLevel(level: number, nowMs: number): boolean {
    this.slowWindows = 0;
    this.lastChangeAtMs = nowMs;
    if (level === this.level) return false;
    this.level = level;
    return true;
  }
}
