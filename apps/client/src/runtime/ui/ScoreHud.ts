import type { RunScore } from "../game/LocalRunStats";

export class ScoreHud {
  readonly root = document.createElement("div");
  private readonly killsEl = document.createElement("span");
  private readonly headshotsEl = document.createElement("span");
  private readonly scoreEl = document.createElement("span");
  private flashTimerS = 0;

  constructor(mountEl: HTMLElement, private readonly mobile: boolean) {
    this.root.dataset.testid = "score-hud";
    this.root.className = "combat-hud hud-score";
    if (mobile) this.root.classList.add("hud-touch");

    const points = document.createElement("div");
    points.className = "hud-points";
    this.scoreEl.dataset.testid = "score";
    points.append(this.scoreEl, " Score");

    const counts = document.createElement("div");
    counts.className = "hud-counts";
    this.headshotsEl.setAttribute("aria-label", "Headshots");
    counts.append(this.killsEl, " Kills  ·  ", this.headshotsEl, " HS");
    this.root.append(points, counts);
    this.reset();

    mountEl.append(this.root);
  }

  showKill(stats: RunScore, isHeadshot: boolean): void {
    this.killsEl.textContent = String(stats.kills);
    this.headshotsEl.textContent = String(stats.headshots);
    this.scoreEl.textContent = this.formatScore(stats.score);
    this.root.classList.add("scored");
    this.root.classList.toggle("headshot", isHeadshot);
    this.flashTimerS = this.mobile ? 1.5 : 0.3;
  }

  reset(): void {
    this.flashTimerS = 0;
    this.killsEl.textContent = "0";
    this.headshotsEl.textContent = "0";
    this.scoreEl.textContent = "0";
    this.root.classList.remove("scored", "headshot");
  }

  update(deltaSeconds: number): void {
    if (this.flashTimerS <= 0) return;
    this.flashTimerS = Math.max(0, this.flashTimerS - deltaSeconds);
    if (!this.flashTimerS) this.root.classList.remove("scored", "headshot");
  }

  dispose(): void {
    this.root.remove();
  }

  private formatScore(value: number): string {
    return value.toLocaleString("en-US");
  }
}
