import { BUFF_DEFINITIONS, BUFF_TYPES, type BuffType } from "../buffs/BuffTypes";
import type { ActiveBuffSnapshot } from "../buffs/BuffManager";
import type { BuffOrb } from "../buffs/BuffOrb";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";

export function getDisplayedBuffTypes(buffs: readonly ActiveBuffSnapshot[]): BuffType[] {
  return BUFF_TYPES.filter(type => buffs.some(buff => buff.type === type));
}

export function buffTimeLabel(buff: ActiveBuffSnapshot): string {
  return buff.persistent ? "" : `${Math.max(0, Math.ceil(buff.remainingS))}s`;
}

export function shieldLabel(remaining: number, capacity: number): string {
  return `${Math.max(0, Math.ceil(remaining))} / ${capacity} shield`;
}

export class BuffTextHud {
  private readonly root = document.createElement("div");
  private readonly announcements = document.createElement("div");
  private readonly target = document.createElement("div");
  private readonly gain = document.createElement("strong");
  private focused: BuffOrb | null = null;
  private focusS = 0;
  private gainS = 0;
  private readonly notices = new Map<BuffType, { el: HTMLDivElement; remainingS: number }>();
  private readonly effects: Readonly<Record<BuffType, string>>;
  private readonly shieldCapacity: number;
  private readonly entries = new Map<BuffType, {
    el: HTMLDivElement; timer: HTMLSpanElement; detail: HTMLElement;
  }>();

  constructor(private readonly mountEl: HTMLElement, tuning: GameplayTuning) {
    this.effects = createBuffDisplayCopy(tuning).compactEffects;
    this.shieldCapacity = tuning.buffs.shieldHealth;
    this.root.className = "hud-buff-captions";
    this.announcements.className = "combat-hud hud-buff-notices";
    this.announcements.setAttribute("role", "status");
    this.announcements.setAttribute("aria-atomic", "false");
    this.gain.className = "hud-buff-extension";
    this.target.className = "combat-hud hud-orb-name";
    this.target.hidden = true;
    mountEl.append(this.root, this.announcements, this.target);
  }

  focus(orb: BuffOrb | null, dt: number, topPct = 0): void {
    if (this.focused !== orb) {
      this.target.hidden = true;
      this.focused = orb;
      this.focusS = 0;
    }
    if (!orb) return;
    this.focusS += dt;
    if (this.focusS < .12) return;
    if (this.target.hidden) {
      this.target.textContent = orb.definition.name;
      this.target.style.color = `rgb(${orb.definition.vignetteColor})`;
      this.target.hidden = false;
    }
    this.target.style.top = Math.min(82, Math.max(57, topPct)).toFixed(1) + "%";
  }

  announce(type: BuffType): void {
    // Two quick pickups stay legible together. Keep the sight line clear on larger stacks.
    this.removeNotice(type);
    if (this.notices.size >= 2) this.removeNotice(this.notices.keys().next().value!);
    const el = document.createElement("div");
    const definition = BUFF_DEFINITIONS[type];
    el.style.color = `rgb(${definition.vignetteColor})`;
    el.textContent = `${definition.name} Activated`;
    this.announcements.append(el);
    this.notices.set(type, { el, remainingS: 1.65 });
  }

  private removeNotice(type: BuffType): void {
    this.notices.get(type)?.el.remove();
    this.notices.delete(type);
  }

  update(buffs: readonly ActiveBuffSnapshot[], shield: number, dt: number, extension = 0): void {
    for (const [type, notice] of this.notices) {
      notice.remainingS -= dt;
      if (notice.remainingS <= 0 || !buffs.some(buff => buff.type === type)) {
        this.removeNotice(type);
      } else if (notice.remainingS < 0.35) {
        notice.el.style.opacity = String(notice.remainingS / 0.35);
      }
    }
    if (!buffs.length && !this.entries.size) return;
    this.gainS = Math.max(0, this.gainS - dt);
    if (this.gainS === 0 && this.gain.parentElement) this.gain.remove();
    const types = getDisplayedBuffTypes(buffs);
    if (types.length !== this.entries.size) this.mountEl.style.setProperty("--buff-count", String(types.length));
    for (const [type, { el }] of this.entries) {
      if (!types.includes(type)) {
        el.remove();
        this.entries.delete(type);
      }
    }
    for (const type of types) {
      const buff = buffs.find(item => item.type === type)!;
      let entry = this.entries.get(type);
      if (!entry) {
        const definition = BUFF_DEFINITIONS[type];
        const el = document.createElement("div");
        el.style.color = `rgb(${definition.vignetteColor})`;
        el.style.order = String(BUFF_TYPES.indexOf(type));
        const timer = document.createElement("span");
        const detail = document.createElement("small");
        detail.textContent = this.effects[type];
        el.append(definition.name, " ", timer, " ", detail);
        this.root.append(el);
        entry = { el, timer, detail };
        this.entries.set(type, entry);
      }
      const time = buffTimeLabel(buff);
      if (entry.timer.textContent !== time) entry.timer.textContent = time;
      if (type === "berserker") {
        if (extension > 0) {
          this.gain.textContent = `+${extension}s`;
          entry.el.append(this.gain);
          this.gainS = .85;
        }
        if (this.gainS > 0) {
          this.gain.style.opacity = String(Math.min(1, this.gainS / .28));
          this.gain.style.setProperty("--lift", `${((.85 - this.gainS) * 12).toFixed(1)}px`);
        }
      }
      if (type === "health_boost") {
        const points = shieldLabel(shield, this.shieldCapacity);
        if (entry.detail.textContent !== points) entry.detail.textContent = points;
      }
    }
  }

  clear(): void {
    this.focus(null, 0);
    this.gain.remove();
    this.gainS = 0;
    this.mountEl.style.removeProperty("--buff-count");
    this.announcements.replaceChildren();
    this.notices.clear();
    this.root.replaceChildren();
    this.entries.clear();
  }

  dispose(): void {
    this.clear();
    this.announcements.remove();
    this.target.remove();
    this.root.remove();
  }
}
