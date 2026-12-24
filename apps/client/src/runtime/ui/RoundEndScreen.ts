import type { LocalRunStats } from "../game/LocalRunStats";
import { element, menuButton, menuHeader } from "./menuElements";

type RoundStats = LocalRunStats["wave"] & { totalEnemies: number };

function stat(label: string, value: string | number, suffix = ""): HTMLDivElement {
  const row = element("div");
  const number = element("b", "", String(value));
  if (suffix) number.append(element("small", "", suffix));
  row.append(element("span", "", label), number);
  return row;
}

export class RoundEndScreen {
  readonly root = element("div", "arena-menu arena-mosaic wave-overlay");
  private readonly title = element("h2");
  private readonly stats = element("div", "arena-results");
  private readonly next = element("span");
  private readonly seconds = element("b");
  private readonly skip = menuButton("Continue", "arena-action", () => this.onContinue?.());
  private lastSecond = -1;
  onContinue: (() => void) | null = null;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.root.hidden || this.skip.hidden || event.repeat) return;
    if (event.code !== "Enter" && event.code !== "NumpadEnter") return;
    // An open pause menu owns its own buttons, including Enter.
    if (this.root.parentElement?.querySelector(".pause-overlay:not([hidden])")) return;
    event.preventDefault();
    this.onContinue?.();
  };

  constructor(mountEl: HTMLElement, mobile: boolean) {
    this.root.hidden = true;
    const panel = element("section", "arena-panel arena-wave");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Wave summary");
    this.skip.dataset.testid = "continue-next-wave";
    if (!mobile) this.skip.append(element("kbd", "", "Enter"));
    const footer = element("footer", "arena-continue");
    const countdown = element("div");
    countdown.append(this.next, this.seconds);
    footer.append(countdown, this.skip);
    panel.append(menuHeader(), this.title, this.stats, footer);
    this.root.append(panel);
    mountEl.append(this.root);
    window.addEventListener("keydown", this.onKeyDown);
  }

  show(elapsed: number, wave: number, stats: RoundStats): void {
    const time = [Math.floor(elapsed / 60), Math.floor(elapsed % 60)]
      .map(part => String(part).padStart(2, "0")).join(":");
    this.title.textContent = `Wave ${wave} cleared`;
    this.stats.replaceChildren(
      stat("Time", time),
      stat("Score", stats.score.toLocaleString("en-US")),
      stat("Kills", stats.kills, ` / ${stats.totalEnemies}`),
      stat("Headshots", stats.headshots, stats.kills ? ` · ${Math.round(100 * stats.headshots / stats.kills)}%` : ""),
      stat("Shots fired", stats.shotsFired),
      stat("Accuracy", stats.shotsFired ? `${Math.round(100 * stats.shotsHit / stats.shotsFired)}%` : "—"),
    );
    this.next.textContent = `Wave ${wave + 1} in `;
    this.lastSecond = -1;
    this.skip.hidden = true;
    this.root.hidden = false;
  }

  update(countdownS: number, canContinue: boolean): void {
    const second = Math.max(0, Math.ceil(countdownS));
    if (second !== this.lastSecond) {
      this.seconds.textContent = second + "s";
      this.lastSecond = second;
    }
    if (this.skip.hidden === canContinue) this.skip.hidden = !canContinue;
  }

  hide(): void {
    this.root.hidden = true;
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    this.root.remove();
  }
}
