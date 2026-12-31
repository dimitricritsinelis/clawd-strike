import { element, formatTime, icon, menuButton, menuHeader, stat } from "./menuElements";

const FADE_IN_S = 0.5;
const CONFIRMATION_WAIT_MS = 3500;

const outcomeText = {
  submitted: "Score submitted",
  record: "New world record",
  unconfirmed: "Score unconfirmed",
  offline: "Local play · Score not submitted",
  expired: "Score not submitted · Session expired",
  test: "Practice run · Unranked",
  training: "Local training · Unranked",
  "record-review": "Score saved · Record under review",
};

export type ScoreOutcome = keyof typeof outcomeText | { submittedScore: number; record: boolean };

export type DeathScreenSummary = {
  playerName: string;
  finalScore: number;
  submission: Promise<ScoreOutcome>;
  kills: number;
  headshots: number;
  accuracy: number;
  activeTimeS: number;
} & ({ stage: number; survived: boolean; overtime?: number } | { waveReached: number; wavesCleared: number });

export type DeathScreenOptions = {
  /** Null keeps the review open until the player explicitly restarts. */
  autoRespawnS?: number | null;
  restartOnBackdropClick?: boolean;
};

export class DeathScreen {
  readonly root = element("div", "arena-menu arena-mosaic game-over-overlay");
  private readonly panel = element("section", "arena-panel arena-finish");
  private readonly player = element("span", "arena-detail");
  private readonly title = element("h2");
  private readonly progress = element("span", "arena-detail");
  private readonly score = element("b");
  private readonly status = element("div", "arena-outcome");
  private readonly stats = element("div", "arena-results");
  private readonly restart = menuButton("Restart Run", "arena-action", () => this.triggerRespawn());
  private readonly lobby = menuButton("Return to lobby", "arena-leave", () => this.leave());
  private readonly countdown = element("span");
  private readonly autoRespawnS: number | null;
  private fadeTimerS = 0;
  private respawnTimerS = 0;
  private submission: Promise<ScoreOutcome> | undefined;
  private confirmationTimer?: number;

  onRespawn: (() => void) | null = null;
  onReturnToLobby: (() => void) | null = null;

  constructor(mountEl: HTMLElement, options: DeathScreenOptions = {}) {
    const { autoRespawnS = 3, restartOnBackdropClick = true } = options;
    this.autoRespawnS = autoRespawnS === null ? null : Math.max(0, autoRespawnS);
    this.root.hidden = true;
    this.root.dataset.testid = "game-over";
    const panel = this.panel;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Run summary");
    panel.tabIndex = -1;
    const header = menuHeader();
    header.append(this.player);
    const heading = element("div", "arena-ending");
    heading.append(this.title, this.progress);
    const result = element("div", "arena-final");
    this.status.dataset.testid = "score-submission";
    this.status.setAttribute("role", "status");
    result.append(element("span", "", "Final score"), this.score, this.status);
    const footer = element("footer", "arena-continue");
    this.restart.dataset.testid = "play-again";
    this.restart.prepend(icon("play"));
    if (this.autoRespawnS !== null) this.restart.append(this.countdown);
    footer.append(this.restart, this.lobby);
    panel.append(header, heading, result, this.stats, footer);
    this.root.append(panel);
    mountEl.append(this.root);
    if (restartOnBackdropClick) {
      this.root.onclick = event => {
        if (event.target === this.root) this.triggerRespawn();
      };
    }
  }

  show(summary: DeathScreenSummary): void {
    if (this.isVisible()) return;
    this.fadeTimerS = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? FADE_IN_S : 0;
    this.respawnTimerS = this.autoRespawnS ?? 0;
    this.player.textContent = summary.playerName;
    this.title.textContent = "survived" in summary && summary.survived ? "TIME'S UP" : "YOU DIED";
    this.progress.textContent = "stage" in summary
      ? summary.overtime ? `Overtime ${summary.overtime} · ${summary.survived ? "Quota missed" : "Eliminated"}` : `Stage ${summary.stage}`
      : `Wave ${summary.waveReached} · ${summary.wavesCleared} cleared`;
    this.score.textContent = summary.finalScore.toLocaleString("en-US");
    this.stats.replaceChildren(
      stat("Kills", summary.kills),
      stat("Headshots", summary.headshots),
      stat("Accuracy", summary.accuracy.toFixed(1) + "%"),
      stat("Active time", formatTime(summary.activeTimeS)),
    );
    this.lobby.hidden = !this.onReturnToLobby;
    this.lobby.disabled = false;
    this.lobby.textContent = "Return to lobby";
    this.root.hidden = false;
    this.panel.scrollTop = 0;
    this.panel.focus({ preventScroll: true });
    this.watchSubmission(summary.submission, "stage" in summary, summary.finalScore);
    this.update(0);
  }

  private watchSubmission(submission: Promise<ScoreOutcome>, assault: boolean, finalScore: number): void {
    this.submission = submission;
    this.status.textContent = "Submitting score…";
    this.status.dataset.outcome = "pending";
    const report = (outcome: ScoreOutcome) => {
      // Restart does not wait for the previous run's request.
      if (this.submission !== submission) return;
      window.clearTimeout(this.confirmationTimer);
      // The last managed attempt stops its clock as soon as the receipt
      // arrives. A fast verification must not leave a transparent recap.
      if (assault && this.autoRespawnS === null && !this.isSettled()) {
        this.fadeTimerS = FADE_IN_S;
        this.update(0);
      }
      if (typeof outcome === "string") {
        // Initializing an empty board at zero is still a saved run.
        const label = outcome === "record" && finalScore === 0 ? "submitted" : outcome;
        this.status.textContent = outcomeText[label];
        this.status.dataset.outcome = label;
      } else {
        const score = outcome.submittedScore.toLocaleString("en-US");
        const record = outcome.record && outcome.submittedScore > 0;
        this.status.textContent = record ? `New record · ${score} pts submitted` : `Submitted ${score} pts`;
        this.status.dataset.outcome = record ? "record" : "submitted";
      }
      if (this.lobby.disabled) {
        this.lobby.disabled = false;
        if (outcome === "unconfirmed") this.lobby.textContent = "Leave anyway";
        else this.onReturnToLobby?.();
      } else if (outcome !== "unconfirmed") this.lobby.textContent = "Return to lobby";
    };
    // A delayed reply can still confirm the score after we allow leaving.
    this.confirmationTimer = window.setTimeout(() => {
      if (assault) this.status.textContent = "Still verifying…";
      else report("unconfirmed");
    }, CONFIRMATION_WAIT_MS);
    void submission.then(report, () => report("unconfirmed"));
  }

  private leave(): void {
    if (!this.isVisible()) return;
    if (this.status.dataset.outcome === "pending") {
      this.lobby.disabled = true;
      this.lobby.textContent = "Waiting for score…";
      return;
    }
    this.onReturnToLobby?.();
  }

  hide(): void {
    this.root.hidden = true;
    window.clearTimeout(this.confirmationTimer);
    this.submission = undefined;
  }

  update(deltaSeconds: number): void {
    if (!this.isVisible()) return;
    this.fadeTimerS = Math.min(FADE_IN_S, this.fadeTimerS + deltaSeconds);
    this.root.style.opacity = (this.fadeTimerS / FADE_IN_S).toFixed(3);
    if (this.autoRespawnS === null) return;
    this.respawnTimerS -= deltaSeconds;
    this.countdown.textContent = String(Math.max(0, Math.ceil(this.respawnTimerS)));
    if (this.respawnTimerS <= 0) this.triggerRespawn();
  }

  isVisible(): boolean {
    return !this.root.hidden;
  }

  isSettled(): boolean {
    return this.isVisible() && this.autoRespawnS === null && this.fadeTimerS >= FADE_IN_S;
  }

  dispose(): void {
    this.hide();
    this.root.remove();
  }

  private triggerRespawn(): void {
    if (!this.isVisible()) return;
    this.hide();
    this.onRespawn?.();
  }
}
