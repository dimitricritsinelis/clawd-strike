import { formatSharedChampionMode, formatSharedChampionScore, getWaveEnemyCount, type SharedChampionSnapshot } from "../../../../shared/highScore";
import { BUFF_DEFINITIONS, BUFF_TYPES, type BuffType } from "../buffs/BuffTypes";
import type { WeaponId } from "../combat/CombatKit";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";
import { element, icon, menuButton, menuHeader } from "./menuElements";

function addHowToPlay(panel: HTMLElement, tuning: GameplayTuning): void {
  const { killHeal, killReserveAmmo, reserveCapacity, waveStartHealth, magazineCapacity, waveStartReserve } = tuning.player.economy;
  const weights = tuning.buffs.selection.berserker;
  const laterWaves = tuning.identity.profileId === "desktop-agent"
    ? `then ${getWaveEnemyCount(5)} from wave 5`
    : `${getWaveEnemyCount(5)} in waves 5 to 7 and ${getWaveEnemyCount(8)} from wave 8`;
  panel.append(
    element("p", "", `Clear ${getWaveEnemyCount(1)} enemies in waves 1 and 2, ${getWaveEnemyCount(3)} in waves 3 and 4, ${laterWaves}. The count includes reinforcements. Headshot kills score double.`),
    element("h3", "", "Health and ammo"),
    element("p", "", `Each kill restores up to ${killHeal} HP and adds up to ${killReserveAmmo} reserve rounds (${reserveCapacity} max). Vampire restores ${tuning.buffs.vampireKillHeal} HP per kill instead, up to ${tuning.buffs.vampireMaxHealth} HP total. Each wave starts with at least ${waveStartHealth} HP, ${magazineCapacity} rounds loaded and ${waveStartReserve} in reserve.`),
    element("h3", "", "Buffs"),
    element("p", "", `An offensive orb drops within your first ${tuning.buffs.openingDrop.byKill} kills. Shoot it or walk over it to collect the buff. Different buffs stack. Open Buffs in the pause menu to see every effect.`),
  );
  if (weights) panel.append(
    element("p", "", `Timers pause between waves. Active buffs start the next wave with at least ${tuning.buffs.waveStartMinimumS} seconds. Berserker keeps its exact time and Iron Skin keeps its remaining shield.`),
    element("p", "", `Berserker drops more often from wave ${weights.fromWave}. From wave ${weights.stackedFromWave}, keep a timed buff active for an even better chance. Each Berserker kill adds up to ${tuning.buffs.killExtensionS} seconds to your other timers.`),
  );
}

function addBuffGuide(panel: HTMLElement, tuning: GameplayTuning, weapon: WeaponId): void {
  const copy = createBuffDisplayCopy(tuning, weapon);
  const grid = element("ul", "buff-grid");
  for (const type of BUFF_TYPES) {
    const { name, vignetteColor } = BUFF_DEFINITIONS[type];
    const card = element("li");
    card.style.setProperty("--buff-color", `rgb(${vignetteColor})`);
    card.title = copy.detailedEffects[type];
    card.append(
      element("h3", "", name),
      element("span", "", copy.durationLabels[type]),
      element("small", "", copy.compactEffects[type]),
    );
    grid.append(card);
  }
  panel.append(element("p", "", "Shoot an orb or walk over it to collect its buff. Different buffs stack."), grid);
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

const MOUSE_KEY = "clawd-strike:mouse-sensitivity";

function readMouseSpeed(): number {
  try {
    const percent = Number(localStorage.getItem(MOUSE_KEY));
    if (percent >= 25 && percent <= 300 && percent % 5 === 0) return percent;
  } catch { /* Browser storage may be disabled. */ }
  return 100;
}

type TestBuff = (type: BuffType | null, stack: boolean) => void;

function addBuffPicker(panel: HTMLElement, tuning: GameplayTuning, weapon: WeaponId, mobile: boolean, apply: TestBuff): void {
  const copy = createBuffDisplayCopy(tuning, weapon);
  const stack = element("input");
  stack.type = "checkbox";
  const label = element("label", "", "Stack with active buffs");
  label.prepend(stack);
  const actions = element("div", "buff-test-actions");
  actions.append(label, menuButton("Clear all", "", () => apply(null, false)));
  const grid = element("div", "buff-grid");
  for (const type of BUFF_TYPES) {
    const { name, vignetteColor } = BUFF_DEFINITIONS[type];
    const button = menuButton(name, "", () => apply(type, stack.checked));
    button.style.setProperty("--buff-color", `rgb(${vignetteColor})`);
    button.append(element("small", "", copy.compactEffects[type]));
    button.title = copy.detailedEffects[type];
    grid.append(button);
  }
  const reopen = mobile ? "Use Pause to switch." : "Press B to switch.";
  panel.append(element("p", "", `Pick a buff to play. ${reopen} Scores aren't saved.`), actions, grid);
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
  private readonly header = menuHeader();
  private readonly session = recordRow("Session best", "session-best");
  private readonly world = recordRow("World champion", "world-champion");
  private readonly status = element("p", "arena-status");
  private opener: HTMLButtonElement | null = null;
  private buffTestButton?: HTMLButtonElement;
  private weapon: WeaponId = "ak47";
  private mousePercent = readMouseSpeed();
  get mouseSensitivity(): number { return this.mousePercent / 100; }
  onResume: (() => void) | null = null;
  onReturnToLobby: (() => void) | null = null;

  constructor(mountEl: HTMLElement, tuning: GameplayTuning, mobile: boolean, testBuff?: TestBuff) {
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
    const link = (label: string, glyph: "book" | "controls" | "trophy" | "star", kind: string, setup: (panel: HTMLElement) => void) => {
      const button = menuButton(label, "", () => this.open(button, label, kind, setup));
      button.prepend(icon(glyph));
      button.append(icon("next"));
      nav.append(button);
      return button;
    };
    if (testBuff) {
      this.buffTestButton = link("Test buffs", "star", "buff-test", panel => {
        addBuffPicker(panel, tuning, this.weapon, mobile, (type, stack) => {
          testBuff(type, stack);
          this.resume();
        });
      });
    }
    link("How to play", "book", "guide", panel => addHowToPlay(panel, tuning));
    link("Buffs", "star", "buffs", panel => addBuffGuide(panel, tuning, this.weapon));
    link("Controls", "controls", "controls", panel => {
      if (!mobile) this.addMouseControl(panel);
      addControls(panel, mobile);
    });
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
    this.home.append(this.header, element("h2", "", "Paused"), resume, nav, leave);
    this.root.append(this.home);
    mountEl.append(this.root);
  }

  setWeapon(id: WeaponId): void {
    this.weapon = id;
  }

  enableSound(muted: boolean, onChange: (enabled: boolean) => void): void {
    const state = element("span");
    const button = menuButton("Sound", "arena-sound", () => {
      muted = !muted;
      render();
      onChange(!muted);
    });
    const render = () => {
      state.textContent = muted ? "Off" : "On";
      button.setAttribute("aria-pressed", String(!muted));
    };
    button.setAttribute("aria-label", "Sound");
    button.append(state);
    render();
    this.header.append(button);
  }

  setSessionBest(value: number, holder: string | null): void {
    this.session.name.textContent = holder ?? (value ? "This tab" : "No completed runs");
    this.session.score.textContent = formatSharedChampionScore(value);
  }

  private addMouseControl(panel: HTMLElement): void {
    const row = element("div", "arena-sensitivity");
    const label = element("label", "", "Mouse sensitivity");
    const slider = element("input");
    slider.type = "range";
    slider.id = label.htmlFor = "mouse-sensitivity";
    slider.min = "25";
    slider.max = "300";
    slider.step = "5";
    const output = element("output");
    output.htmlFor.add(slider.id);
    const render = () => {
      slider.value = String(this.mousePercent);
      output.value = this.mousePercent + "%";
      slider.setAttribute("aria-valuetext", output.value);
    };
    const set = (value: number) => {
      this.mousePercent = value;
      render();
      try { localStorage.setItem(MOUSE_KEY, slider.value); } catch { /* Keep it for this run. */ }
    };
    slider.oninput = () => set(slider.valueAsNumber);
    const reset = menuButton("Reset", "", () => set(100));
    reset.setAttribute("aria-label", "Reset mouse sensitivity");
    row.append(label, output, slider, reset);
    render();
    panel.append(row);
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

  showBuffPicker(): void {
    if (!this.buffTestButton) return;
    this.show();
    this.buffTestButton.click();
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
