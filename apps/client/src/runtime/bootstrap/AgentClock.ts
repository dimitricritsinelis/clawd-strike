// Frame callbacks, the background timer and the SDK may all wake the same
// simulation. Only elapsed wall time earns ticks, regardless of wake order.
const HZ = 60;
const STEP_MS = 1000 / HZ;

export class AgentClock {
  private originMs = 0;
  private ticks = 0;

  reset(nowMs: number): void {
    this.originMs = nowMs;
    this.ticks = 0;
  }

  // Drawing between simulation ticks never consumes one. Do not extrapolate
  // through a pending controller decision or a missed display frame.
  presentationFraction(nowMs: number): number {
    return Math.max(0, Math.min(1, (nowMs - this.originMs) * HZ / 1000 - this.ticks));
  }

  get nextTickMs(): number {
    return this.originMs + (this.ticks + 1) * STEP_MS;
  }

  advance(nowMs: number, render: boolean, step: (ms: number, draw: boolean) => void, ready?: () => boolean): boolean {
    // Preserve fractional time across all wakes. Limit a single turn to a
    // second of work after system sleep; outstanding ticks stay due.
    const until = Math.min(Math.floor((nowMs - this.originMs) * HZ / 1000), this.ticks + HZ);
    if (this.ticks >= until) return false;
    while (this.ticks < until) {
      if (ready && !ready()) return false;
      this.ticks++;
      step(STEP_MS, render && this.ticks === until);
    }
    return render;
  }
}
