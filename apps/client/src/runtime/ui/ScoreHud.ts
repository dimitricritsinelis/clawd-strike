import { ASSAULT_CALL_S } from "../../../../shared/agentAssault";
import type { RunScore } from "../game/LocalRunStats";

export class ScoreHud {
  readonly root = document.createElement("div");
  private readonly wave = document.createElement("div");
  private readonly waveLabel = document.createElement("strong");
  private readonly remaining = document.createElement("span");
  private lastWave = -1;
  private lastCount = -1;
  private readonly killsEl = document.createElement("span");
  private readonly killLabel = document.createTextNode(" Kills");
  private readonly headshotsEl = document.createElement("span");
  private readonly scoreEl = document.createElement("span");
  private flashTimerS = 0;
  private radio?: HTMLDivElement;
  private radioMeter?: HTMLDivElement;
  private radioNoticeS = 0;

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
    counts.append(this.killsEl, this.killLabel, "  ·  ", this.headshotsEl, " HS");
    this.root.append(points, counts);
    this.reset();

    this.wave.className = mobile ? "combat-hud hud-wave hud-touch" : "combat-hud hud-wave";
    this.wave.append(this.waveLabel, this.remaining);
    mountEl.append(this.root, this.wave);
  }

  enableAssault(muted: boolean, setSound: (enabled: boolean) => void): void {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hud-agent-sound";
    button.setAttribute("aria-label", "Agent sound");
    const show = (enabled: boolean) => {
      button.setAttribute("aria-pressed", String(enabled));
      button.textContent = enabled ? "Sound on" : "Sound off";
    };
    show(!muted);
    button.onclick = () => {
      const enabled = button.getAttribute("aria-pressed") !== "true";
      setSound(enabled);
      show(enabled);
    };
    this.radio = document.createElement("div");
    this.radio.className = "hud-radio";
    this.radio.dataset.testid = "assault-radio";
    this.radio.setAttribute("role", "status");
    this.radio.hidden = true;
    this.radioMeter = document.createElement("div");
    this.radioMeter.className = "hud-radio-meter";
    this.radioMeter.hidden = true;
    this.wave.append(button, this.radio, this.radioMeter);
  }

  reportCall(result: "started" | "completed" | "interrupted"): void {
    if (!this.radio || !this.radioMeter) return;
    this.radio.dataset.state = result;
    this.radio.textContent = result === "started" ? "Calling backup" : result === "interrupted" ? "Call cut" : "Backup inbound";
    this.radio.hidden = false;
    this.radioMeter.hidden = result !== "started";
    this.radioNoticeS = result === "started" ? 0 : 1.15;
  }

  setAssault(stage: number, alive: number, callRemainingS: number): void {
    if (this.lastWave !== stage) {
      this.waveLabel.textContent = "Stage " + stage;
      this.lastWave = stage;
    }
    if (this.lastCount !== alive) {
      this.remaining.textContent = alive + " active";
      this.lastCount = alive;
    }
    if (this.radioMeter && !this.radioMeter.hidden) {
      this.radioMeter.style.transform = `scaleX(${callRemainingS / ASSAULT_CALL_S})`;
    }
  }

  setWave(wave: number, remaining: number): void {
    if (this.lastWave !== wave) {
      this.waveLabel.textContent = "Wave " + wave;
      this.lastWave = wave;
    }
    if (this.lastCount !== remaining) {
      this.remaining.textContent = remaining + " left";
      this.lastCount = remaining;
    }
  }

  showKill(stats: RunScore, isHeadshot: boolean): void {
    this.killsEl.textContent = String(stats.kills);
    this.killLabel.data = stats.kills === 1 ? " Kill" : " Kills";
    this.headshotsEl.textContent = String(stats.headshots);
    this.scoreEl.textContent = this.formatScore(stats.score);
    this.root.classList.add("scored");
    this.root.classList.toggle("headshot", isHeadshot);
    this.flashTimerS = this.mobile ? 1.5 : 0.3;
  }

  reset(): void {
    this.radioNoticeS = 0;
    if (this.radio) this.radio.hidden = true;
    if (this.radioMeter) this.radioMeter.hidden = true;
    this.flashTimerS = 0;
    this.killsEl.textContent = "0";
    this.killLabel.data = " Kills";
    this.headshotsEl.textContent = "0";
    this.scoreEl.textContent = "0";
    this.root.classList.remove("scored", "headshot");
  }

  update(deltaSeconds: number): void {
    if (this.radioNoticeS > 0 && this.radio) {
      this.radioNoticeS -= deltaSeconds;
      if (this.radioNoticeS <= 0) this.radio.hidden = true;
    }
    if (this.flashTimerS <= 0) return;
    this.flashTimerS = Math.max(0, this.flashTimerS - deltaSeconds);
    if (!this.flashTimerS) this.root.classList.remove("scored", "headshot");
  }

  dispose(): void {
    this.root.remove();
    this.wave.remove();
  }

  private formatScore(value: number): string {
    return value.toLocaleString("en-US");
  }
}
