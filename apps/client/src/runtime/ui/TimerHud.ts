/** Top-center elapsed wave time. Preserve the 30s and 90s urgency cues. */
export class TimerHud {
  readonly root: HTMLDivElement;
  private readonly overtimeLabel = document.createElement("span");
  private elapsedS = 0;
  private running = false;
  private lastDisplaySecs = -1;
  private overtime = 0;
  private pulsePhase = 0;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "combat-hud hud-timer";
    this.root.textContent = "00:00";
    mountEl.append(this.root);
  }

  /** Start or resume the timer. */
  start(): void {
    this.running = true;
  }

  /** Pause the timer (e.g., while dead or in round-end screen). */
  pause(): void {
    this.running = false;
  }

  /** Reset elapsed time to zero (call at start of new wave). */
  reset(): void {
    this.overtime = 0;
    this.elapsedS = 0;
    this.lastDisplaySecs = -1;
    this.root.textContent = "00:00";
    this.root.style.color = "";
    this.pulsePhase = 0;
    this.root.style.scale = "";
  }

  /** The official active-combat clock is also the spectator countdown. */
  countdown(remainingS: number, overtime = 0): void {
    const seconds = Math.ceil(Math.max(0, remainingS));
    if (this.lastDisplaySecs === seconds && this.overtime === overtime) return;
    this.overtime = overtime;
    this.lastDisplaySecs = seconds;
    this.root.textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    if (overtime) {
      this.overtimeLabel.textContent = `OT ${overtime} `;
      this.root.prepend(this.overtimeLabel);
    }
    this.root.style.color = seconds <= 10 ? "#ff6459" : seconds <= 30 ? "#ffcd73" : "";
  }

  /** Called every frame from bootstrap step(). */
  update(deltaSeconds: number): void {
    if (!this.running) return;
    this.elapsedS += deltaSeconds;

    const totalSecs = Math.floor(this.elapsedS);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;

    if (totalSecs !== this.lastDisplaySecs) {
      this.lastDisplaySecs = totalSecs;
      this.root.textContent = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

      this.root.style.color = totalSecs >= 90 ? "#ff6459" : totalSecs >= 30 ? "#ffcd73" : "";
    }

    if (totalSecs >= 90) {
      this.pulsePhase += deltaSeconds * Math.PI * 2 / 0.6;
      this.root.style.scale = (1 + 0.06 * Math.abs(Math.sin(this.pulsePhase))).toFixed(3);
    }
  }

  setVisible(visible: boolean): void {
    if (this.root.hidden === visible) this.root.hidden = !visible;
  }

  /**
   * Legacy API kept for compatibility with runtime bootstrap.
   * Timer is now intentionally locked to a fixed top position.
   */
  setChromeBannerClearance(_active: boolean): void {
    // Intentionally no-op: the timer stays pinned.
  }

  dispose(): void {
    this.root.remove();
  }
}
