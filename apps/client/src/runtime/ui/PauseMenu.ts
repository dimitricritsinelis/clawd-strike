import { formatSharedChampionMode, formatSharedChampionScore, type SharedChampionSnapshot } from "../../../../shared/highScore";
import { BUFF_DEFINITIONS, BUFF_TYPES } from "../buffs/BuffTypes";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";
import { element, icon, menuButton, menuHeader } from "./menuElements";

function addHowToPlay(panel: HTMLElement, tuning: GameplayTuning): void {
  const copy = createBuffDisplayCopy(tuning);
  const table = element("table");
  const headings = table.createTHead().insertRow();
  for (const label of ["Buff", "Effect", "Duration"]) {
    const header = element("th", "", label);
    header.scope = "col";
    headings.append(header);
  }
  const body = table.createTBody();
  for (const type of BUFF_TYPES) {
    const row = body.insertRow();
    const name = element("th", "", BUFF_DEFINITIONS[type].name);
    name.scope = "row";
    row.append(name);
    row.insertCell().textContent = copy.detailedEffects[type];
    row.insertCell().textContent = copy.durationLabels[type];
  }
  panel.append(
    element("p", "", `Eliminate all ${tuning.waves.enemiesPerWave} enemies to clear a wave. Headshot kills score double.`),
    element("h3", "", "Buffs"),
    element("p", "", "Walk over a dropped orb or shoot it to collect the buff."),
    table,
  );
}

function addControls(panel: HTMLElement, mobile: boolean): void {
  const bindings = mobile ? [
    ["Move", "Drag on the left"], ["Aim", "Drag on the right"], ["Fire", "Fire"],
    ["Reload", "R"], ["Jump", "Up triangle"], ["Crouch", "Down triangle"], ["Pause", "Pause button"],
  ] as const : [
    ["Move", "W", "A", "S", "D"], ["Aim", "Mouse"], ["Fire", "Left click"],
    ["Reload", "R"], ["Jump", "Space"], ["Crouch", "Shift"], ["Pause / resume", "Esc"],
  ] as const;
  for (const [action, ...keys] of bindings) {
    const row = element("div", "arena-binding", action);
    const group = element("span");
    group.append(...keys.map(key => element("kbd", "", key)));
    row.append(group);
    panel.append(row);
  }
}

function recordRow(title: string, testId: string) {
  const row = element("div", "arena-record");
  const name = element("strong");
  const score = element("b");
  const label = element("div");
  name.dataset.testid = testId + "-name";
  score.dataset.testid = testId + "-score";
  label.append(element("small", "", title), name);
  row.append(label, score);
  return { row, name, score };
}

export class PauseMenu {
  private readonly root = element("div", "arena-menu pause-overlay");
  private readonly home = element("section", "arena-panel arena-home");
  private readonly session = recordRow("Session best", "session-best");
  private readonly world = recordRow("World champion", "world-champion");
  private readonly status = element("p", "arena-status");
  private opener: HTMLButtonElement | null = null;
  onResume: (() => void) | null = null;
  onReturnToLobby: (() => void) | null = null;

  constructor(mountEl: HTMLElement, tuning: GameplayTuning, mobile: boolean) {
    this.root.hidden = true;
    this.root.tabIndex = -1;
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.root.setAttribute("aria-label", "Paused");
    const resume = menuButton("Resume", "arena-action", () => this.resume());
    resume.prepend(icon("play"));
    if (!mobile) resume.append(element("kbd", "", "Esc"));
    const nav = element("nav");
    nav.setAttribute("aria-label", "Pause menu");
    const link = (label: string, glyph: "book" | "controls" | "trophy", kind: string, setup: (panel: HTMLElement) => void) => {
      const button = menuButton(label, "", () => this.open(button, label, kind, setup));
      button.prepend(icon(glyph));
      button.append(icon("next"));
      nav.append(button);
    };
    link("How to play", "book", "guide", panel => addHowToPlay(panel, tuning));
    link("Controls", "controls", "controls", panel => addControls(panel, mobile));
    link("Records", "trophy", "records", panel => {
      this.status.setAttribute("role", "status");
      panel.append(this.session.row, this.world.row, this.status);
    });
    const leave = menuButton("Return to lobby", "arena-leave", () => {
      this.open(leave, "Leave this run?", "leave", panel => {
        panel.append(
          element("p", "", "Returning to the lobby ends your current run."),
          menuButton("Stay in game", "arena-action", () => this.closeDetail()),
          menuButton("Return to lobby", "arena-leave", () => {
            this.hide();
            this.onReturnToLobby?.();
          }),
        );
      });
    });
    leave.prepend(icon("exit"));
    this.home.append(menuHeader(), element("h2", "", "Paused"), resume, nav, leave);
    this.root.append(this.home);
    mountEl.append(this.root);
  }

  setSessionBest(value: number, holder: string | null): void {
    this.session.name.textContent = holder ?? (value ? "This tab" : "No completed runs");
    this.session.score.textContent = formatSharedChampionScore(value);
  }

  setSharedChampion(snapshot: SharedChampionSnapshot): void {
    const { champion, status } = snapshot;
    this.world.row.hidden = !champion;
    this.status.hidden = !!champion;
    if (champion) {
      this.world.name.textContent = champion.holderName;
      this.world.name.setAttribute("aria-label", `${champion.holderName}, ${formatSharedChampionMode(champion.controlMode)}`);
      this.world.score.textContent = formatSharedChampionScore(champion.score);
    } else {
      this.status.textContent = status === "unavailable" ? "World record unavailable offline."
        : status === "ready" ? "No world champion yet." : "Loading world record…";
    }
  }

  private open(opener: HTMLButtonElement, title: string, kind: string, populate: (panel: HTMLElement) => void): void {
    const panel = element("section", "arena-panel arena-" + kind);
    const back = menuButton("Back", "arena-back", () => this.closeDetail());
    back.prepend(icon("next"));
    const header = menuHeader();
    header.append(back);
    panel.append(header, element("h2", "", title));
    populate(panel);
    this.opener = opener;
    this.root.classList.toggle("arena-mosaic", kind === "records");
    this.root.setAttribute("aria-label", title);
    this.root.replaceChildren(panel);
    back.focus({ preventScroll: true });
  }

  closeDetail(): boolean {
    if (!this.opener) return false;
    this.root.classList.remove("arena-mosaic");
    this.root.setAttribute("aria-label", "Paused");
    this.root.replaceChildren(this.home);
    if (this.isVisible()) this.opener.focus({ preventScroll: true });
    this.opener = null;
    return true;
  }

  show(): void {
    if (this.isVisible()) return;
    this.root.hidden = false;
    this.root.focus({ preventScroll: true });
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
