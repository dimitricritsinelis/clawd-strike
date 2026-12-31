import { AGENT_HZ, AGENT_TICKS, OVERTIME_TARGET } from "../../../shared/agentRanked";
import type { PublicAgentRunSummary } from "../runtime/bootstrap/runtimeState";

const HZ = AGENT_HZ * AGENT_TICKS;
const number = (v: number) => v.toLocaleString("en-US");

/** Evidence from the current life. No targeting, hidden actors or wall clock.
 * Only completed totals are exported, never the live contact counter. */
export class AgentMoments {
  readonly stats = { longestQuietS: 0, longestBlockedS: 0, longestMissStreak: 0, maxCombo: 0, bestBurst: 0 };
  private quiet = 0;
  private blocked = 0;
  private misses = 0;
  private combo = 0;
  private lastKill = -Infinity;
  private until = 0;
  private priority = 0;
  private line = "";
  private previous = 0;
  private overtime = 0;

  observe(visible: boolean, blocked: boolean) {
    this.quiet = visible ? 0 : this.quiet + 1;
    this.blocked = blocked ? this.blocked + 1 : 0;
    this.stats.longestQuietS = Math.max(this.stats.longestQuietS, Math.round(10 * this.quiet / AGENT_HZ) / 10);
    this.stats.longestBlockedS = Math.max(this.stats.longestBlockedS, Math.round(10 * this.blocked / AGENT_HZ) / 10);
  }

  private mark(tick: number, line: string, priority: number) {
    if (tick < this.until && this.priority > priority) return;
    this.until = tick + 2 * HZ;
    this.line = line;
    this.priority = priority;
  }

  kill(tick: number, hp: number) {
    this.combo = tick - this.lastKill <= 1.5 * HZ ? this.combo + 1 : 1;
    this.lastKill = tick;
    this.stats.maxCombo = Math.max(this.stats.maxCombo, this.combo);
    if (this.combo >= 4 && this.combo % 2 === 0) this.mark(tick, this.combo + " kills in a row", 2);
    if (hp > 0 && hp <= 20) this.mark(tick, "Clutch kill at " + Math.ceil(hp) + " HP", 3);
  }

  shot(tick: number, hit: boolean, kills: number, powers: string[]) {
    this.misses = hit ? 0 : this.misses + 1;
    this.stats.longestMissStreak = Math.max(this.stats.longestMissStreak, this.misses);
    this.stats.bestBurst = Math.max(this.stats.bestBurst, kills);
    if (kills > 1) this.mark(tick, kills + " kills · One shot", 4);
    else if (kills && powers.length > 1 && tick >= this.until) this.mark(tick, powers.slice(0, 2).join(" + "), 1);
  }

  pickup(tick: number, choice: "walk" | "shoot", seconds: number) {
    this.mark(tick, (choice === "walk" ? "Cache reached" : "Cache shot") + " · " + seconds + "s One Tap", 4);
  }

  update(tick: number, score: number, overtime: number, best: number | null, world: number | null, ranked: boolean) {
    if (overtime > this.overtime) this.mark(tick, "Overtime " + overtime + " · Keep the run alive", 5);
    const crossed = (value: number | null) => value != null && value > 0 && this.previous <= value && score > value;
    if (crossed(best)) this.mark(tick, ranked ? "Personal best passed" : "Training best passed", 6);
    if (crossed(world)) this.mark(tick, "World score passed · +" + number(score - world!), 7);
    this.previous = score;
    this.overtime = overtime;
  }

  pursuit(tick: number, won: boolean) {
    this.mark(tick, won ? "Pursuit won · +300" : "Pursuit ended · +100", 5);
  }

  caption(tick: number) { return tick < this.until ? this.line : ""; }
}

/** One truthful reason to retry, with ties resolved in favor of the holder. */
export function nearMiss(summary: PublicAgentRunSummary, best: number | null, world: number | null): string {
  const score = summary.finalScore;
  const gap = (target: number) => number(target + 1 - score);
  if (world != null && score <= world && world - score < 100) return gap(world) + " to beat the world score";
  if (summary.endReason === "time-up") {
    if (summary.overtime && summary.overtimeGoal && summary.overtimeKills != null) {
      const remaining = summary.overtimeGoal - summary.overtimeKills;
      if (remaining > 0) return remaining + (remaining === 1 ? " kill" : " kills") + " short of overtime " + (summary.overtime + 1);
    } else if (score < OVERTIME_TARGET) return number(OVERTIME_TARGET - score) + " short of overtime";
  }
  if (best != null && score <= best) return gap(best) + " to beat your best";
  return "";
}
