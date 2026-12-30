import type { ActiveBuffSnapshot } from "../buffs/BuffManager";
import { BUFF_DEFINITIONS, BUFF_TYPES } from "../buffs/BuffTypes";
import type { LocalRunStats } from "../game/LocalRunStats";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { berserkerOrbLabel, buffTimeLabel, shieldLabel } from "./BuffTextHud";
import { element, formatTime, menuButton, menuHeader, stat } from "./menuElements";

type RoundStats = LocalRunStats["wave"] & { totalEnemies: number; runTotal: number };

export class RoundEndScreen {
  readonly root = element("div", "arena-menu arena-mosaic wave-overlay");
  private readonly time = element("span", "arena-detail");
  private readonly title = element("h2");
  private readonly stats = element("div", "arena-results");
  private readonly carry = element("section", "arena-carry");
  private readonly carryTitle = element("h3");
  private readonly carriedBuffs = element("ul");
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

  constructor(mountEl: HTMLElement, mobile: boolean, private readonly tuning: GameplayTuning["buffs"]) {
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
    const header = menuHeader();
    header.append(this.time);
    this.carry.append(this.carryTitle, this.carriedBuffs);
    panel.append(header, this.title, this.stats, this.carry, footer);
    this.root.append(panel);
    mountEl.append(this.root);
    window.addEventListener("keydown", this.onKeyDown);
  }

  show(
    elapsed: number, wave: number, stats: RoundStats,
    buffs: readonly ActiveBuffSnapshot[], shield: number, berserkerKills: number,
  ): void {
    this.time.textContent = `Time ${formatTime(elapsed)}`;
    this.title.textContent = `Wave ${wave} cleared`;
    this.stats.replaceChildren(
      stat("Wave score", stats.score.toLocaleString("en-US")),
      stat("Run total", stats.runTotal.toLocaleString("en-US")),
      stat("Kills", stats.kills, ` / ${stats.totalEnemies}`),
      stat("Headshots", stats.headshots, stats.kills ? ` · ${Math.round(100 * stats.headshots / stats.kills)}%` : ""),
      stat("Shots fired", stats.shotsFired),
      stat("Accuracy", stats.shotsFired ? `${Math.round(100 * stats.shotsHit / stats.shotsFired)}%` : "—"),
    );
    this.carry.hidden = !buffs.length;
    this.carryTitle.textContent = `Buffs for wave ${wave + 1}`;
    this.carriedBuffs.replaceChildren();
    for (const type of BUFF_TYPES) {
      const buff = buffs.find(candidate => candidate.type === type);
      if (!buff) continue;
      const { name, vignetteColor } = BUFF_DEFINITIONS[type];
      const item = element("li");
      item.style.setProperty("--buff-color", `rgb(${vignetteColor})`);
      item.append(element("span", "", name));
      if (type === "berserker") {
        item.append(element("small", "", berserkerOrbLabel(berserkerKills, this.tuning.berserkerBonusKills)));
      }
      const value = buff.persistent ? shieldLabel(shield, this.tuning.shieldHealth) : buffTimeLabel(buff);
      item.append(element("b", "", value));
      this.carriedBuffs.append(item);
    }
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
