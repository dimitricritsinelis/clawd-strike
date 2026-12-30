import { Vector3, type PerspectiveCamera } from "three";
import { SANS_FONT } from "../../shared/uiFonts";
import { clamp, clamp01 } from "../utils/math";

type Point = Readonly<{ x: number; y: number; z: number }>;

export type DamageNumberHit = {
  worldPos: Point;
  waist?: Point | undefined;
  enemyId: string;
  damage: number;
  isHeadshot: boolean;
  rapidFire?: boolean;
  pierceIndex?: number;
};

type DamageEntry = {
  el: HTMLDivElement;
  enemyId: string;
  headshot: boolean;
  burstDamage: number;
  pierceLane: number;
  size: number;
  originX: number;
  originY: number;
  age: number;
  fresh: boolean;
  side: number;
  fanStart: number | null;
  supersededAt: number | null;
  digits: number;
  drop?: number;
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
};

const LIFETIME_S = 1.2;
const FADE_S = .46;
const PUNCH_S = .16;
const MAX_NUMBERS = 48;
const FONT_PX = 72;

export function damageNumberPunchScale(age: number, headshot: boolean): number {
  const t = clamp01(age / PUNCH_S);
  return 1 + (headshot ? .55 : .35) * (1 - t) ** 3;
}

export function damageNumberOpacity(age: number): number {
  const t = clamp01((LIFETIME_S - age) / FADE_S);
  return t * t * (3 - 2 * t);
}

export function damageNumberSize(damage: number, headshot: boolean): number {
  return 19 + 8 * clamp01(damage / 100) + (headshot ? 5 : 0);
}

export class DamageNumbers {
  private readonly root = document.createElement("div");
  private readonly entries: DamageEntry[] = [];
  private readonly freeEls: HTMLDivElement[] = [];
  private readonly projected = new Vector3();

  constructor(mountEl: HTMLElement, private readonly compact = true) {
    this.root.className = "hud-damage";
    this.root.style.fontFamily = SANS_FONT;
    this.root.style.fontSize = FONT_PX + "px";
    this.root.setAttribute("aria-hidden", "true");
    mountEl.append(this.root);
  }

  prewarm(count = 1): void {
    while (this.freeEls.length < Math.min(count, MAX_NUMBERS)) {
      this.freeEls.push(document.createElement("div"));
    }
  }

  spawn(hit: DamageNumberHit, camera: PerspectiveCamera): void {
    // Project once. Store viewport fractions so only the float animation
    // and a viewport resize can move a number after the shot.
    camera.updateMatrixWorld();
    const p = this.projected.copy(hit.waist ?? hit.worldPos).project(camera);
    if (hit.waist && p.y < -1 && Math.abs(p.z) <= 1) {
      // At point-blank range only the upper body may be visible.
      p.copy(hit.worldPos).project(camera);
      if (Math.abs(p.y) <= 1) p.y = -1;
    }
    if (!(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1)) return;

    // At 1,200 RPM a full column of separate hits can obscure the next
    // target. Pool only consecutive Bloodlust body hits on the same Raider.
    let damage = hit.damage;
    const burst = hit.rapidFire && !hit.isHeadshot;
    const index = burst ? this.entries.findIndex(e => e.enemyId === hit.enemyId && e.age < .16) : -1;
    const prior = this.entries[index];
    if (prior?.burstDamage) {
      this.entries.splice(index, 1);
      damage += prior.burstDamage;
      this.freeEls.push(prior.el);
    }
    if (this.entries.length === MAX_NUMBERS) this.recycleOldest();
    const el = this.freeEls.pop() ?? document.createElement("div");
    el.className = hit.isHeadshot ? "headshot" : "";
    const value = String(damage);
    el.textContent = value;
    el.hidden = true;
    this.root.append(el);

    const previous = this.entries.find(entry => entry.enemyId === hit.enemyId && entry.age < .32);
    if (previous) {
      previous.fanStart ??= previous.age;
      // Keep every hit and its own lifetime. Give the newest value the
      // strongest contrast while the last one moves out of its way.
      if (this.compact && !previous.headshot) previous.supersededAt = previous.age;
    }
    const pierce = hit.pierceIndex ?? 0;
    this.entries.unshift({
      el, enemyId: hit.enemyId, headshot: hit.isHeadshot, size: damageNumberSize(damage, hit.isHeadshot),
      burstDamage: burst ? damage : 0,
      // Targets on a piercing ray project onto the same silhouette.
      // Keep the first hit centered and alternate followers on either side.
      pierceLane: pierce % 3 === 0 ? 0 : pierce % 3 === 1 ? -1 : 1,
      originX: (1 + p.x) / 2, originY: (1 - p.y) / 2,
      age: 0, fresh: true, digits: value.length,
      side: previous ? -previous.side : -1, fanStart: previous ? 0 : null,
      supersededAt: null,
      x: 0, y: 0, halfWidth: 0, halfHeight: 0,
    });
  }

  update(dt: number): void {
    for (const entry of this.entries) {
      // The feedback queue drains before update. Show the full impact first.
      if (!entry.fresh) entry.age += Math.max(0, dt);
      entry.fresh = false;
    }
    while (this.entries.length && this.entries[this.entries.length - 1]!.age >= LIFETIME_S) {
      this.recycleOldest();
    }
  }

  readonly overlaps = (x: number, y: number, halfWidth: number, halfHeight: number): boolean => {
    for (const entry of this.entries) {
      if (entry.el.hidden || entry.age > LIFETIME_S - .12) continue;
      if (Math.abs(entry.x - x) < entry.halfWidth + halfWidth
        && Math.abs(entry.y - y) < entry.halfHeight + halfHeight) return true;
    }
    return false;
  };

  render(width: number, height: number, reducedMotion: boolean): void {
    if (!this.entries.length) return;
    const uiScale = clamp(Math.min(width / 1100, height / 840), .66, 1.2);
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      const { age, el, headshot } = entry;
      const recede = entry.supersededAt === null ? 0 : clamp01((age - entry.supersededAt) / .16);
      const punch = damageNumberPunchScale(age, headshot);
      const emphasis = this.compact ? 1 + (punch - 1) * .52 - .12 * recede : punch;
      const base = this.compact ? Math.max(13, entry.size * uiScale * .86) : entry.size * uiScale;
      const ink = base * (reducedMotion ? 1 : emphasis);
      entry.halfWidth = ink * .36 * entry.digits;
      entry.halfHeight = ink * .4;
      const waistX = entry.originX * width;
      const waistY = entry.originY * height;
      const t = reducedMotion ? 0 : age / LIFETIME_S;
      const spread = reducedMotion || headshot || entry.fanStart === null
        ? 0 : 1 - (1 - clamp01((age - entry.fanStart) / PUNCH_S)) ** 2;
      // A gentle arc keeps isolated hits close. Only a burst opens the fan.
      // Open a wider gap for a fast burst before older rows spill below the target.
      const sway = entry.pierceLane * 100 + entry.side * (spread * 21 + 6 * Math.sin(Math.PI * t));
      entry.x = clamp(waistX + sway * uiScale, entry.halfWidth, width - entry.halfWidth);
      if (entry.drop === undefined) {
        el.hidden = false;
        const marker = headshot ? 20 : 12;
        const clearance = marker + entry.halfHeight;
        const nearMarker = Math.abs(waistX - width / 2) < entry.halfWidth + marker
          && Math.abs(waistY - height / 2) < clearance;
        entry.drop = nearMarker ? (height / 2 + clearance - waistY) / uiScale : 0;
      }
      const drift = 24 * t * (2 - t);
      entry.y = Math.min(height - entry.halfHeight - 3, waistY + (entry.drop + drift) * uiScale);

      // The new hit owns the waist. Push older hits toward the feet.
      for (let j = 0; j < i; j++) {
        const newer = this.entries[j]!;
        if (newer.el.hidden || Math.abs(entry.x - newer.x) >= entry.halfWidth + newer.halfWidth) continue;
        const row = entry.halfHeight + newer.halfHeight + 2;
        if (Math.abs(entry.y - newer.y) < row) {
          entry.drop += (newer.y - entry.y + row) / uiScale;
          entry.y = newer.y + row;
        }
      }
      el.style.transform = `translate3d(${entry.x}px,${entry.y}px,0) translate(-50%,-50%) scale(${ink / FONT_PX})`;
      el.style.opacity = String(damageNumberOpacity(age) * (1 - .52 * recede));
    }
  }

  private recycleOldest(): void {
    const { el } = this.entries.pop()!;
    el.remove();
    this.freeEls.push(el);
  }

  clear(): void {
    while (this.entries.length) this.recycleOldest();
  }

  dispose(): void {
    this.clear();
    this.freeEls.length = 0;
    this.root.remove();
  }
}
