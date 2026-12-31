// Fixed memory even in long sessions. Round up to a whole millisecond and
// saturate the last bucket. Compute percentiles only when a report is due.
export class LatencyHistogram {
  private readonly counts = new Uint32Array(251);
  count = 0;
  stalls = 0;

  record(ms: number): void {
    if (ms < 0 || !Number.isFinite(ms)) return;
    this.count++;
    this.counts[Math.min(250, Math.ceil(ms))]!++;
    if (ms > 50) this.stalls++;
  }

  percentile(p: number): number {
    const rank = Math.ceil(this.count * p / 100);
    let n = 0;
    for (let i = 0; i < this.counts.length; i++) {
      n += this.counts[i]!;
      if (n >= rank) return i;
    }
    return 250;
  }
}
