import { SANS_FONT, SERIF_FONT } from "../../shared/uiFonts";
import { BUFF_DEFINITIONS, BUFF_TYPES, RALLYING_CRY_ICON_PATH, RALLYING_CRY_NAME, RALLYING_CRY_VIGNETTE_COLOR } from "../buffs/BuffTypes";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";
import "./pauseMenu.css";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function divider(): HTMLElement {
  const line = element("div", "pause-divider");
  line.append(element("span"));
  return line;
}

function createIcon(path: string, color: string): HTMLElement {
  const tile = element("span", "pause-icon");
  tile.style.setProperty("--accent", color);
  const image = element("img");
  image.alt = ""; // The adjacent text names the buff.
  image.draggable = false;
  image.onerror = () => image.remove();
  image.src = path;
  tile.append(image);
  return tile;
}

function addHowToPlay(panel: HTMLElement, tuning: GameplayTuning): void {
  const copy = createBuffDisplayCopy(tuning);
  const table = element("table");
  const headings = table.createTHead().insertRow();
  for (const label of ["Name", "Duration", "Effect"]) {
    const header = element("th", "", label);
    header.scope = "col";
    headings.append(header);
  }
  const body = table.createTBody();
  for (const type of BUFF_TYPES) {
    const def = BUFF_DEFINITIONS[type];
    const row = body.insertRow();
    const name = element("th");
    name.scope = "row";
    name.append(createIcon(def.iconPath, def.vignetteColor), def.name);
    row.append(name);
    row.insertCell().textContent = copy.durationLabels[type];
    row.insertCell().textContent = copy.detailedEffects[type];
  }
  const rally = element("div", "pause-rally");
  const description = element("div");
  description.append(element("strong", "", RALLYING_CRY_NAME), element("p", "", copy.perfectWaveDescription));
  rally.append(createIcon(RALLYING_CRY_ICON_PATH, RALLYING_CRY_VIGNETTE_COLOR), description);

  panel.append(
    element("h3", "", "Gameplay"),
    element("p", "", `Survive waves of enemy combatants in the desert bazaar. Eliminate all ${tuning.waves.enemiesPerWave} enemies to advance.`),
    element("p", "", `Your AK-47 holds ${tuning.player.economy.magazineCapacity} rounds. Headshot kills earn bonus points and count toward a perfect wave.`),
    element("p", "", "Each run tracks your kills, headshots and score. Beat your Session Best or compete for World Champion."),
    divider(),
    element("h3", "", "Buffs"),
    element("p", "", "Enemies can drop glowing orbs. Walk over an orb or shoot it to collect its buff."),
    table, rally,
  );
}

function addControls(panel: HTMLElement, mobile: boolean): void {
  const bindings = mobile ? [
    ["Move", "Drag on left"],
    ["Look", "Drag on right"],
    ["Fire", "FIRE"],
    ["Reload", "R"],
    ["Jump", "Up triangle"],
    ["Crouch", "Down triangle"],
    ["Pause", "Top left"],
  ] as const : [
    ["Move", "W", "A", "S", "D"],
    ["Look", "Mouse"],
    ["Fire", "Left", "Click"],
    ["Reload", "R"],
    ["Jump", "Space"],
    ["Crouch", "Shift"],
    ["Pause / Resume", "Esc"],
  ] as const;
  for (const [action, ...keys] of bindings) {
    const row = element("div", "pause-binding");
    row.append(...keys.map(key => element("kbd", "", key)), element("span", "", action));
    panel.append(row);
  }
  panel.append(element("small", "", mobile ? "Tap × to close" : "Press Escape to close"));
}

export class PauseMenu {
  private readonly root = element("div", "pause-overlay");
  private readonly menu = element("div", "pause-panel");
  private detail: HTMLElement | null = null;
  private opener: HTMLButtonElement | null = null;
  onResume: (() => void) | null = null;
  onReturnToLobby: (() => void) | null = null;

  constructor(mountEl: HTMLElement, tuning: GameplayTuning, mobile: boolean) {
    this.root.hidden = true;
    this.root.style.setProperty("--pause-serif", SERIF_FONT);
    this.root.style.setProperty("--pause-sans", SANS_FONT);
    const actions = element("div", "pause-actions");
    const button = (label: string, action: (button: HTMLButtonElement) => void): void => {
      const btn = element("button", "", label);
      btn.type = "button";
      btn.onclick = () => {
        if (this.isVisible() && !this.detail) action(btn);
      };
      if (mobile) {
        // iOS Safari can omit the synthesized click after a touch.
        btn.addEventListener("touchend", event => {
          event.preventDefault();
          btn.click();
        }, { passive: false });
      }
      actions.append(btn);
    };
    button("How to Play", btn => this.openDetail(btn, panel => addHowToPlay(panel, tuning)));
    button("Controls", btn => this.openDetail(btn, panel => addControls(panel, mobile)));
    button("Return to Game", () => this.resume());
    button("Return to Lobby", () => {
      this.hide();
      this.onReturnToLobby?.();
    });
    const hint = mobile ? "Tap Return to Game to resume" : "Press Escape to return to game";
    this.menu.append(element("h2", "", "PAUSED"), divider(), element("small", "", hint), actions);
    this.root.append(this.menu);
    mountEl.append(this.root);
  }

  // Build help only when opened. Its icons would otherwise download on every launch.
  private openDetail(opener: HTMLButtonElement, populate: (panel: HTMLElement) => void): void {
    const title = opener.textContent!;
    const overlay = element("div", "pause-overlay pause-detail");
    const panel = element("div", "pause-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", title);
    panel.setAttribute("aria-modal", "true");
    const close = element("button", "pause-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", `Close ${title}`);
    close.onclick = () => this.closeDetail();
    panel.append(close, element("h2", "", title.toUpperCase()), divider());
    populate(panel);
    overlay.append(panel);
    this.opener = opener;
    this.detail = overlay;
    this.menu.inert = true;
    this.root.append(overlay);
    close.focus({ preventScroll: true });
  }

  closeDetail(): boolean {
    if (!this.detail) return false;
    this.detail.remove();
    this.detail = null;
    this.menu.inert = false;
    if (this.isVisible()) this.opener?.focus({ preventScroll: true });
    this.opener = null;
    return true;
  }

  show(): void {
    this.root.hidden = false;
  }

  hide(): void {
    this.root.hidden = true;
    this.closeDetail();
  }

  resume(): void {
    this.hide();
    this.onResume?.();
  }

  isVisible(): boolean {
    return !this.root.hidden;
  }

  dispose(): void {
    this.root.remove();
  }
}
