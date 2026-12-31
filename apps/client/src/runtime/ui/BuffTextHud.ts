import { BUFF_DEFINITIONS, BUFF_TYPES, type BuffType } from "../buffs/BuffTypes";
import type { ActiveBuffSnapshot } from "../buffs/BuffManager";
import type { BuffOrb } from "../buffs/BuffOrb";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { clamp01 } from "../utils/math";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";
import type { PublicBuffCaption } from "../../../../shared/publicAgentContract";

// Match the typical width in pixels. Avoid writing subpixel changes at 60+ Hz.
const BAR_STEPS = 160;

export function getDisplayedBuffTypes(buffs: readonly ActiveBuffSnapshot[]): BuffType[] {
  return BUFF_TYPES.filter(type => buffs.some(buff => buff.type === type));
}

export function buffTimeLabel(buff: ActiveBuffSnapshot): string {
  return buff.persistent ? "" : `${displayAmount(buff.remainingS)}s`;
}

function displayAmount(value: number): number {
  return Math.max(0, Math.ceil(value));
}

export function shieldLabel(remaining: number, capacity: number): string {
  return `${displayAmount(remaining)} / ${capacity} shield`;
}

export function berserkerOrbLabel(kills: number, goal: number): string {
  return kills >= goal ? "Orb earned" : `Orb ${kills}/${goal}`;
}

function createEntry(type: BuffType, effect: string) {
  const definition = BUFF_DEFINITIONS[type];
  const caption: PublicBuffCaption = { name: definition.name };
  const el = document.createElement("div");
  el.dataset.testid = "active-buff";
  el.dataset.buffName = definition.name;
  const notice = document.createElement("div");
  notice.style.color = el.style.color = `rgb(${definition.vignetteColor})`;
  notice.textContent = `${definition.name} Activated`;
  el.style.order = String(BUFF_TYPES.indexOf(type));
  const timer = document.createElement("span");
  const detail = document.createElement("small");
  const bar = document.createElement("i");
  bar.setAttribute("aria-hidden", "true");
  detail.textContent = effect;
  el.append(definition.name, " ", timer, " ", detail, bar);
  return { el, caption, timer, detail, effect, bar, notice, durationS: 0, remainingS: 0, fill: -1, shine: 0 };
}

type CombatState = {
  rpm: number; rushS: number; steady: number; berserkerKills: number;
  vampireHeal: number; fixedBerserker: boolean; managedAgent?: boolean;
};

export class BuffTextHud {
  private readonly root = document.createElement("div");
  private readonly announcements = document.createElement("div");
  private readonly target = document.createElement("div");
  private readonly gain = document.createElement("strong");
  private focused: BuffOrb | null = null;
  private focusS = 0;
  private gainS = 0;
  private readonly notices = new Map<BuffType, { el: HTMLDivElement; remainingS: number }>();
  private readonly shieldCapacity: number;
  private readonly entries = new Map<BuffType, ReturnType<typeof createEntry>>();
  private visibleTypes: BuffType[] = [];

  constructor(private readonly mountEl: HTMLElement, private readonly tuning: GameplayTuning) {
    const effects = createBuffDisplayCopy(tuning).compactEffects;
    for (const type of BUFF_TYPES) this.entries.set(type, createEntry(type, effects[type]));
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

  announce(type: BuffType, bonus = false): void {
    // Two quick pickups stay legible together. Keep the sight line clear on larger stacks.
    this.removeNotice(type);
    if (this.notices.size >= 2) this.removeNotice(this.notices.keys().next().value!);
    const entry = this.entries.get(type)!;
    entry.durationS = 0;
    entry.shine = 0;
    entry.bar.classList.remove("refill");
    const el = entry.notice;
    el.textContent = bonus ? `Bonus · ${BUFF_DEFINITIONS[type].name}` : `${BUFF_DEFINITIONS[type].name} Activated`;
    el.style.opacity = "";
    this.announcements.append(el);
    this.notices.set(type, { el, remainingS: 1.65 });
  }

  private removeNotice(type: BuffType): void {
    this.notices.get(type)?.el.remove();
    this.notices.delete(type);
  }

  private syncCaptions(buffs: readonly ActiveBuffSnapshot[]): void {
    if (buffs.length === this.visibleTypes.length && buffs.every(buff => this.visibleTypes.includes(buff.type))) return;
    const types = getDisplayedBuffTypes(buffs);
    if (types.length !== this.visibleTypes.length) {
      this.mountEl.style.setProperty("--buff-count", String(types.length));
    }
    for (const type of this.visibleTypes) {
      if (!types.includes(type)) {
        const entry = this.entries.get(type)!;
        entry.el.remove();
        entry.durationS = 0;
        if (type === "berserker") {
          this.gain.remove();
          this.gainS = 0;
        }
      }
    }
    for (const type of types) {
      const entry = this.entries.get(type)!;
      if (!entry.el.parentNode) this.root.append(entry.el);
    }
    this.visibleTypes = types;
  }

  publicCaptions(): PublicBuffCaption[] {
    return this.visibleTypes.map(type => this.entries.get(type)!.caption);
  }

  update(buffs: readonly ActiveBuffSnapshot[], shield: number, dt: number, extension = 0, state?: CombatState): void {
    for (const [type, notice] of this.notices) {
      notice.remainingS -= dt;
      if (notice.remainingS <= 0 || !buffs.some(buff => buff.type === type)) {
        this.removeNotice(type);
      } else if (notice.remainingS < 0.35) {
        notice.el.style.opacity = String(notice.remainingS / 0.35);
      }
    }
    if (!buffs.length && !this.visibleTypes.length) return;
    this.gainS = Math.max(0, this.gainS - dt);
    if (this.gainS === 0 && this.gain.parentElement) this.gain.remove();
    this.syncCaptions(buffs);
    const tuning = this.tuning.buffs;
    for (const buff of buffs) {
      const type = buff.type;
      const entry = this.entries.get(type)!;
      // Capped clocks can gain different amounts from the same kill.
      if (extension > 0 && entry.durationS > 0 && buff.remainingS > entry.remainingS) entry.shine = .4;
      entry.remainingS = buff.remainingS;
      if (entry.shine > 0) {
        entry.shine = Math.max(0, entry.shine - dt);
        entry.bar.classList.toggle("refill", entry.shine > 0);
        entry.bar.style.setProperty("--refill", (entry.shine / .4).toFixed(2));
      }
      if (type === "god_mode") entry.el.classList.toggle("ending", buff.remainingS <= 1);
      // Legacy practice can still extend a timer past its original duration.
      entry.durationS = Math.max(entry.durationS, buff.durationS, buff.remainingS);
      const fraction = buff.persistent ? shield / this.shieldCapacity : buff.remainingS / entry.durationS;
      const fill = Math.round(BAR_STEPS * clamp01(fraction));
      if (entry.fill !== fill) {
        entry.fill = fill;
        entry.bar.style.transform = `scaleX(${fill / BAR_STEPS})`;
      }
      const time = buffTimeLabel(buff);
      if (entry.timer.textContent !== time) {
        entry.timer.textContent = time;
        if (!buff.persistent) {
          entry.caption.seconds = displayAmount(buff.remainingS);
          entry.el.dataset.seconds = String(entry.caption.seconds);
        }
      }
      if (type === "berserker") {
        if (!(state?.fixedBerserker ?? tuning.fixedBerserker) && extension > 0) {
          this.gain.textContent = `+${extension}s`;
          entry.el.append(this.gain);
          this.gainS = .85;
        }
        if (this.gainS > 0) {
          this.gain.style.opacity = String(Math.min(1, this.gainS / .28));
          this.gain.style.setProperty("--lift", `${((.85 - this.gainS) * 12).toFixed(1)}px`);
        }
      }
      let detail = entry.effect;
      if (type === "health_boost") detail = shieldLabel(shield, this.shieldCapacity);
      if (state) {
        if (type === "speed_boost" && state.rushS > 0) {
          detail = `${tuning.rushKillMultiplier}× speed · ${(Math.ceil(state.rushS * 10) / 10).toFixed(1)}s`;
        } else if (type === "rapid_fire") {
          detail = `${Math.round(state.rpm)} RPM · +${Math.round(100 * (tuning.rapidReloadSpeedMultiplier - 1))}% reload`;
        } else if (type === "unlimited_ammo" && state.steady > 0) {
          detail = state.steady >= 1 ? "No spread or recoil" : `Steady aim · ${Math.floor(100 * state.steady)}%`;
        } else if (type === "vampire" && state.vampireHeal !== tuning.vampireKillHeal) {
          detail = state.vampireHeal > 0
            ? `+${state.vampireHeal} HP/kill · ${tuning.vampireMaxHealth} max`
            : "Preserves bonus HP";
        } else if (type === "berserker") {
          const progress = berserkerOrbLabel(state.berserkerKills, tuning.berserkerBonusKills);
          const group = state.managedAgent ? "Speed & weapons " : state.fixedBerserker ? "Other buffs " : "";
          detail = `${group}+${tuning.killExtensionS}s/kill · ${progress}`;
        }
      }
      if (entry.detail.textContent !== detail) {
        entry.detail.textContent = detail;
        // Public selectors mirror only the rounded values on the caption.
        const { caption, el: { dataset } } = entry;
        if (type === "health_boost") {
          caption.shield = displayAmount(shield);
          caption.shieldCapacity = this.shieldCapacity;
          dataset.shield = String(caption.shield);
          dataset.shieldCapacity = String(caption.shieldCapacity);
        } else if (type === "berserker" && state) {
          caption.orbGoal = tuning.berserkerBonusKills;
          caption.orbProgress = Math.min(state.berserkerKills, caption.orbGoal);
          caption.orbEarned = caption.orbProgress >= caption.orbGoal;
          dataset.orbProgress = String(caption.orbProgress);
          dataset.orbGoal = String(caption.orbGoal);
          dataset.orbEarned = String(caption.orbEarned);
        }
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
    for (const type of this.visibleTypes) this.entries.get(type)!.durationS = 0;
    this.visibleTypes.length = 0;
  }

  dispose(): void {
    this.clear();
    this.announcements.remove();
    this.target.remove();
    this.root.remove();
  }
}
