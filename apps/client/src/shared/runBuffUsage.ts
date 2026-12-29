import type { BuffType, BuffUsageSummary } from "../../../shared/buffUsage.js";

/** Event boundaries use the competitive clock, so pauses and wave breaks cost no time. */
export class RunBuffUsage {
  private readonly startedMs = new Map<BuffType, number>();
  private fivePlusStartMs = 0;
  private readonly totals: BuffUsageSummary = {
    maxStack: 0, fivePlusMs: 0, longestFivePlusMs: 0, fivePlusKills: 0, fivePlusBerserkerMs: 0, bonusOrbs: 0, byType: {},
  };

  activate(type: BuffType, timeS: number, source: "pickup" | "bonus" | "carried"): void {
    const totals = this.totals;
    const stats = totals.byType[type] ??= {
      activations: 0, refreshes: 0, activeMs: 0, longestMs: 0, kills: 0,
    };
    if (source === "bonus") totals.bonusOrbs++;
    if (this.startedMs.has(type)) {
      stats.refreshes++;
      return;
    }
    if (source !== "carried") stats.activations++;
    const now = Math.round(timeS * 1000);
    this.startedMs.set(type, now);
    totals.maxStack = Math.max(totals.maxStack, this.startedMs.size);
    if (this.startedMs.size === 5) this.fivePlusStartMs = now;
  }

  kill(): void {
    if (this.startedMs.size >= 5) this.totals.fivePlusKills++;
    for (const type of this.startedMs.keys()) this.totals.byType[type]!.kills++;
  }

  expire(type: BuffType, timeS: number): void {
    const start = this.startedMs.get(type);
    if (start === undefined) return;
    const now = Math.round(timeS * 1000);
    const stats = this.totals.byType[type]!;
    stats.activeMs += now - start;
    stats.longestMs = Math.max(stats.longestMs, now - start);
    // Close the overlap once, whichever ends first, even when six effects drop to five.
    const berserkerStart = this.startedMs.get("berserker");
    if (berserkerStart !== undefined && this.startedMs.size >= 5
      && (type === "berserker" || this.startedMs.size === 5)) {
      this.totals.fivePlusBerserkerMs += now - Math.max(berserkerStart, this.fivePlusStartMs);
    }
    if (this.startedMs.size === 5) {
      const duration = now - this.fivePlusStartMs;
      this.totals.fivePlusMs += duration;
      this.totals.longestFivePlusMs = Math.max(this.totals.longestFivePlusMs, duration);
    }
    this.startedMs.delete(type);
  }

  finish(timeS: number): BuffUsageSummary {
    for (const type of this.startedMs.keys()) this.expire(type, timeS);
    return this.totals;
  }
}
