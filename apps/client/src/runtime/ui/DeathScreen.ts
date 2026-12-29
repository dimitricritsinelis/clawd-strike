import { SANS_FONT } from "../../shared/uiFonts";

const FADE_IN_S = 0.5;

function normalizeScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

export type DeathScreenSummary = {
  playerName: string;
  finalScore: number;
  waveReached?: number;
  stage?: number;
  survived?: boolean;
  wavesCleared?: number;
  kills?: number;
  headshots?: number;
  accuracy?: number;
  activeTimeS?: number;
};

export type DeathScreenOptions = {
  /** Null keeps the review open until the player explicitly restarts. */
  autoRespawnS?: number | null;
  restartOnBackdropClick?: boolean;
};

export class DeathScreen {
  readonly root: HTMLDivElement;
  private readonly youDiedEl: HTMLDivElement;
  private readonly subtitleEl: HTMLDivElement;
  private readonly finalScoreEl: HTMLDivElement;
  private readonly playAgainBtn: HTMLButtonElement;
  private readonly countdownEl: HTMLDivElement;
  private readonly runStatsEl: HTMLDivElement;
  private readonly autoRespawnS: number | null;
  private readonly restartOnBackdropClick: boolean;

  private visible = false;
  private fadeTimerS = 0;
  private respawnTimerS = 0;

  /** Called by bootstrap when the screen should restart the run. */
  onRespawn: (() => void) | null = null;

  constructor(mountEl: HTMLElement, options: DeathScreenOptions = {}) {
    this.autoRespawnS = options.autoRespawnS === undefined
      ? 3
      : options.autoRespawnS === null
        ? null
        : Math.max(0, options.autoRespawnS);
    this.restartOnBackdropClick = options.restartOnBackdropClick ?? true;
    this.root = document.createElement("div");
    this.root.dataset.testid = "game-over";
    this.root.style.position = "fixed";
    this.root.style.inset = "0";
    this.root.style.background = "rgba(0, 0, 0, 0.72)";
    this.root.style.zIndex = "32";
    this.root.style.display = "none";
    this.root.style.flexDirection = "column";
    this.root.style.alignItems = "center";
    this.root.style.justifyContent = "center";
    this.root.style.textAlign = "center";
    this.root.style.paddingInline = "16px";
    this.root.style.pointerEvents = "none";
    this.root.style.opacity = "0";
    this.root.style.userSelect = "none";

    this.youDiedEl = document.createElement("div");
    this.youDiedEl.style.fontFamily = SANS_FONT;
    this.youDiedEl.style.fontSize = "clamp(38px, 14vw, 72px)";
    this.youDiedEl.style.fontWeight = "780";
    this.youDiedEl.style.letterSpacing = "0.08em";
    this.youDiedEl.style.color = "#cc2222";
    this.youDiedEl.style.textTransform = "uppercase";
    this.youDiedEl.style.textShadow = "0 0 40px rgba(200, 0, 0, 0.6), 0 0 80px rgba(160, 0, 0, 0.3)";
    this.youDiedEl.textContent = "YOU DIED";

    this.subtitleEl = document.createElement("div");
    this.subtitleEl.style.fontFamily = SANS_FONT;
    this.subtitleEl.style.fontSize = "18px";
    this.subtitleEl.style.fontWeight = "500";
    this.subtitleEl.style.color = "rgba(230, 240, 255, 0.65)";
    this.subtitleEl.style.marginTop = "24px";
    this.subtitleEl.style.letterSpacing = "0.04em";
    this.subtitleEl.style.textTransform = "uppercase";
    this.subtitleEl.textContent = "Run ended";

    this.finalScoreEl = document.createElement("div");
    this.finalScoreEl.style.fontFamily = SANS_FONT;
    this.finalScoreEl.style.fontSize = "24px";
    this.finalScoreEl.style.fontWeight = "700";
    this.finalScoreEl.style.color = "rgba(240, 248, 255, 0.95)";
    this.finalScoreEl.style.marginTop = "16px";
    this.finalScoreEl.style.letterSpacing = "0.06em";
    this.finalScoreEl.style.textTransform = "uppercase";
    this.finalScoreEl.textContent = "Final Score 0";

    this.runStatsEl = document.createElement("div");
    Object.assign(this.runStatsEl.style, {
      marginTop: "14px",
      maxWidth: "560px",
      fontFamily: SANS_FONT,
      fontSize: "14px",
      fontWeight: "600",
      lineHeight: "1.6",
      letterSpacing: "0.05em",
      textTransform: "uppercase",
      color: "rgba(205, 220, 240, 0.78)",
    });
    this.runStatsEl.textContent = "";

    this.playAgainBtn = document.createElement("button");
    this.playAgainBtn.type = "button";
    this.playAgainBtn.dataset.testid = "play-again";
    this.playAgainBtn.textContent = "Restart Run";
    this.playAgainBtn.style.marginTop = "18px";
    this.playAgainBtn.style.padding = "10px 20px";
    this.playAgainBtn.style.borderRadius = "999px";
    this.playAgainBtn.style.border = "1px solid rgba(255, 255, 255, 0.3)";
    this.playAgainBtn.style.background = "rgba(18, 28, 44, 0.74)";
    this.playAgainBtn.style.color = "rgba(236, 244, 255, 0.95)";
    this.playAgainBtn.style.fontFamily = SANS_FONT;
    this.playAgainBtn.style.fontSize = "13px";
    this.playAgainBtn.style.fontWeight = "700";
    this.playAgainBtn.style.letterSpacing = "0.12em";
    this.playAgainBtn.style.textTransform = "uppercase";
    this.playAgainBtn.style.cursor = "pointer";
    this.playAgainBtn.style.pointerEvents = "auto";
    this.playAgainBtn.style.boxShadow = "0 6px 18px rgba(0, 0, 0, 0.36)";
    this.playAgainBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.visible) return;
      this.triggerRespawn();
    });

    this.countdownEl = document.createElement("div");
    this.countdownEl.style.fontFamily = SANS_FONT;
    this.countdownEl.style.fontSize = "52px";
    this.countdownEl.style.fontWeight = "700";
    this.countdownEl.style.color = "rgba(255, 255, 255, 0.85)";
    this.countdownEl.style.marginTop = "20px";
    this.countdownEl.style.letterSpacing = "0.04em";
    this.countdownEl.style.textShadow = "0 0 24px rgba(255,255,255,0.25)";
    this.countdownEl.textContent = this.autoRespawnS === null
      ? ""
      : String(Math.ceil(this.autoRespawnS));
    this.countdownEl.style.display = this.autoRespawnS === null ? "none" : "block";

    this.root.append(
      this.youDiedEl,
      this.subtitleEl,
      this.finalScoreEl,
      this.runStatsEl,
      this.playAgainBtn,
      this.countdownEl,
    );
    mountEl.append(this.root);

    this.root.style.pointerEvents = "none";
    this.root.addEventListener("click", () => {
      if (!this.visible || !this.restartOnBackdropClick) return;
      this.triggerRespawn();
    });
  }

  show(summary?: Partial<DeathScreenSummary>): void {
    if (this.visible) return;
    this.visible = true;
    this.fadeTimerS = 0;
    this.respawnTimerS = this.autoRespawnS ?? 0;
    this.root.style.display = "flex";
    this.root.style.opacity = "0";
    this.root.style.pointerEvents = "auto";
    this.countdownEl.textContent = this.autoRespawnS === null
      ? ""
      : String(Math.ceil(this.autoRespawnS));
    const survived = summary?.survived === true;
    this.youDiedEl.textContent = survived ? "TIME'S UP" : "YOU DIED";
    this.youDiedEl.style.color = survived ? "#ffda80" : "#cc2222";
    this.youDiedEl.style.textShadow = survived ? "0 0 34px #ffbc4066" : "0 0 40px rgba(200, 0, 0, 0.6), 0 0 80px rgba(160, 0, 0, 0.3)";
    this.subtitleEl.textContent = summary?.playerName
      ? `${summary.playerName.toUpperCase()} ${survived ? "SURVIVED THE ASSAULT" : "ELIMINATED"}`
      : "Run ended";
    const finalScore = normalizeScore(summary?.finalScore ?? 0);
    this.finalScoreEl.textContent = `Final Score ${this.formatScore(finalScore)}`;
    const statParts: string[] = [];
    if (summary?.stage) statParts.push(`Stage ${summary.stage}`);
    if (typeof summary?.waveReached === "number") statParts.push(`Wave ${Math.max(1, Math.floor(summary.waveReached))}`);
    if (typeof summary?.wavesCleared === "number") statParts.push(`${Math.max(0, Math.floor(summary.wavesCleared))} cleared`);
    if (typeof summary?.kills === "number") statParts.push(`${Math.max(0, Math.floor(summary.kills))} kills`);
    if (typeof summary?.headshots === "number") statParts.push(`${Math.max(0, Math.floor(summary.headshots))} headshots`);
    if (typeof summary?.accuracy === "number") statParts.push(`${Math.max(0, summary.accuracy).toFixed(1)}% accuracy`);
    if (typeof summary?.activeTimeS === "number") statParts.push(this.formatActiveTime(summary.activeTimeS));
    this.runStatsEl.textContent = statParts.join("  •  ");
    this.runStatsEl.style.display = statParts.length > 0 ? "block" : "none";
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = "none";
    this.root.style.opacity = "0";
    this.root.style.pointerEvents = "none";
  }

  update(deltaSeconds: number): void {
    if (!this.visible) return;

    this.fadeTimerS = Math.min(FADE_IN_S, this.fadeTimerS + deltaSeconds);
    this.root.style.opacity = (this.fadeTimerS / FADE_IN_S).toFixed(3);

    if (this.autoRespawnS === null) return;

    this.respawnTimerS -= deltaSeconds;
    const displaySecs = Math.max(0, Math.ceil(this.respawnTimerS));
    this.countdownEl.textContent = String(displaySecs);

    if (this.respawnTimerS <= 0) {
      this.triggerRespawn();
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  isSettled(): boolean {
    return this.visible && this.autoRespawnS === null && this.fadeTimerS >= FADE_IN_S;
  }

  dispose(): void {
    this.root.remove();
  }

  private triggerRespawn(): void {
    if (!this.visible) return;
    this.hide();
    this.onRespawn?.();
  }

  private formatScore(value: number): string {
    return value.toLocaleString("en-US");
  }

  private formatActiveTime(value: number): string {
    const totalSeconds = Math.max(0, Math.floor(value));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")} active`;
  }
}
