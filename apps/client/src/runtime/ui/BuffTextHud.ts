import { BUFF_DEFINITIONS, BUFF_TYPES, type BuffType } from "../buffs/BuffTypes";
import type { ActiveBuffSnapshot } from "../buffs/BuffManager";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";

export function getDisplayedBuffTypes(buffs: readonly ActiveBuffSnapshot[]): BuffType[] {
  return BUFF_TYPES.filter(type => buffs.some(buff => buff.type === type));
}

export function buffCaption(effect: string, buff: ActiveBuffSnapshot, shield: number): string {
  if (buff.persistent) {
    return buff.type === "health_boost" ? `+${Math.max(0, Math.ceil(shield))} HP` : effect;
  }
  return `${effect}  ${Math.max(0, Math.ceil(buff.remainingS))}s`;
}

export class BuffTextHud {
  private readonly root = document.createElement("div");
  private readonly effects: Readonly<Record<BuffType, string>>;
  private readonly entries = new Map<BuffType, HTMLDivElement>();

  constructor(mountEl: HTMLElement, tuning: GameplayTuning) {
    this.effects = createBuffDisplayCopy(tuning).compactEffects;
    this.root.className = "hud-buff-captions";
    mountEl.append(this.root);
  }

  update(buffs: readonly ActiveBuffSnapshot[], shield: number): void {
    if (!buffs.length && !this.entries.size) return;
    const types = getDisplayedBuffTypes(buffs);
    for (const [type, el] of this.entries) {
      if (!types.includes(type)) {
        el.remove();
        this.entries.delete(type);
      }
    }
    for (const type of types) {
      const buff = buffs.find(item => item.type === type)!;
      let el = this.entries.get(type);
      if (!el) {
        el = document.createElement("div");
        el.style.color = `rgb(${BUFF_DEFINITIONS[type].vignetteColor})`;
        el.style.order = String(BUFF_TYPES.indexOf(type));
        this.root.append(el);
        this.entries.set(type, el);
      }
      const caption = buffCaption(this.effects[type], buff, shield);
      if (el.textContent !== caption) el.textContent = caption;
    }
  }

  clear(): void {
    this.root.replaceChildren();
    this.entries.clear();
  }

  dispose(): void {
    this.clear();
    this.root.remove();
  }
}
