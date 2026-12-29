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

  advance(nowMs: number, render: boolean, step: (ms: number, draw: boolean) => void): boolean {
    // Preserve fractional time across all wakes. Limit a single turn to a
    // second of work after system sleep; outstanding ticks stay due.
    const until = Math.min(Math.floor((nowMs - this.originMs) * HZ / 1000), this.ticks + HZ);
    if (this.ticks >= until) return false;
    while (this.ticks < until) {
      this.ticks++;
      step(STEP_MS, render && this.ticks === until);
    }
    return render;
  }
}
