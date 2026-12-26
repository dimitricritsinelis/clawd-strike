import { SANS_FONT } from "../../shared/uiFonts";
import { clamp01 } from "../utils/math";
/**
 * DamageNumbers — floating damage numbers that appear at enemy hit positions
 * and drift upward before fading out.
 *
 * Numbers are 2D overlays positioned via CSS `left`/`top` (screen %).
 * Colors: white = body, gold = headshot.
 * Size scales with damage amount, capped at 2.0 rem. Each number punches from
 * 1.25x to 1.0x over 80 ms when it spawns.
 */

import { PerspectiveCamera, Vector3 } from "three";

type DamageEntry = {
  el: HTMLDivElement;
  timerS: number;
  velY: number; // pixels per second, upward
  currentY: number;
  startX: number; // percentage of viewport width
  total: number;
  isHeadshot: boolean;
  punchElapsedS: number;
  freshPunch: boolean;
};

export const DAMAGE_NUMBER_TUNING = Object.freeze({
  fadeS: 0.75,
  risePxPerS: 38,
  punchStartScale: 1.25,
  punchS: 0.08,
  baseRem: 1.0,
  remPerDamage: 1 / 120,
  maxRem: 2.0,
  bodyColor: "#ffffff",
  headshotColor: "#ffd040",
});

// Kept for readability of the update loop.
const FADE_DURATION_S = DAMAGE_NUMBER_TUNING.fadeS;
const RISE_SPEED_PX = DAMAGE_NUMBER_TUNING.risePxPerS;

/** Font size for a displayed total: 25 -> ~1.21 rem, 100 -> ~1.83 rem, capped at 2.0 rem. */
export function damageNumberFontRem(total: number): number {
  const { baseRem, remPerDamage, maxRem } = DAMAGE_NUMBER_TUNING;
  return Math.min(maxRem, baseRem + Math.max(0, total) * remPerDamage);
}

/** Punch scale `elapsedS` after a spawn: ease-out 1.25 -> 1.0 over 80 ms. */
export function damageNumberPunchScale(elapsedS: number): number {
  const { punchStartScale, punchS } = DAMAGE_NUMBER_TUNING;
  const t = clamp01(elapsedS / punchS);
  const inv = 1 - t;
  return punchStartScale + (1 - punchStartScale) * (1 - inv * inv);
}

/** Opacity with `remainingS` left on the fade timer (power 1.4 ease-out). */
export function damageNumberOpacity(remainingS: number): number {
  return Math.pow(clamp01(remainingS / FADE_DURATION_S), 1.4);
}

export type DamageNumberSnapshot = Readonly<{
  total: number;
  isHeadshot: boolean;
  timerS: number;
  scale: number;
  fontRem: number;
  color: string;
}>;

function colorFor(entry: Pick<DamageEntry, "isHeadshot">): string {
  return entry.isHeadshot ? DAMAGE_NUMBER_TUNING.headshotColor : DAMAGE_NUMBER_TUNING.bodyColor;
}

function shadowFor(entry: Pick<DamageEntry, "isHeadshot">): string {
  return entry.isHeadshot
    ? "0 0 12px rgba(255,200,60,0.6), 0 1px 6px rgba(0,0,0,0.9)"
    : "0 1px 5px rgba(0,0,0,0.75)";
}

export class DamageNumbers {
  private readonly root: HTMLDivElement;
  private readonly entries: DamageEntry[] = [];
  private readonly freeEls: HTMLDivElement[] = [];
  private readonly scratch = new Vector3();

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement("div");
    Object.assign(this.root.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "25",
      overflow: "hidden",
    });
    mountEl.append(this.root);
  }

  prewarm(count = 1): void {
    const targetCount = Math.max(0, Math.ceil(count));
    while (this.freeEls.length < targetCount) {
      this.freeEls.push(document.createElement("div"));
    }
  }

  /**
   * Spawn a floating damage number at a 3D world position.
   * @param worldPos  3D position (enemy hit point)
   * @param camera    Main perspective camera (for projection)
   * @param damage    Damage value to display
   * @param isHeadshot True → gold colour + larger text; false → white
   */
  spawn(
    worldPos: { x: number; y: number; z: number },
    camera: PerspectiveCamera,
    damage: number,
    isHeadshot: boolean,
  ): void {
    // Project 3D position to NDC
    const v = this.scratch.set(worldPos.x, worldPos.y, worldPos.z);
    v.project(camera);

    // NDC to screen percent
    const screenX = (v.x * 0.5 + 0.5) * 100;
    const screenY = (-v.y * 0.5 + 0.5) * 100;

    // Cull if behind camera or out of view
    if (v.z > 1 || screenX < -5 || screenX > 105 || screenY < -5 || screenY > 105) return;

    // Keep the hit marker and the struck surface clear. Spread a burst
    // across both sides of the reticle before opening another row.
    const height = window.innerHeight;
    const width = window.innerWidth;
    const gap = Math.min(width * .23, Math.max(58, height * .11));
    const centered = Math.abs(screenX - 50) * width / 100 < gap;
    const side = gap * 100 / width;
    let startX = centered ? 50 + side : screenX;
    let startY = screenY * height / 100;
    const occupied = (x: number) => this.entries.some(entry =>
      entry.timerS > .14 && Math.abs(entry.startX - x) * width / 100 < 48
      && Math.abs(entry.currentY - startY) < (isHeadshot || entry.isHeadshot ? 32 : 23));
    // Fill downward on center hits to keep head-level labels legible.
    const step = screenY > 65 ? -28 : 28;
    while (startY > 38 && startY < height - 38 && occupied(startX)) {
      if (centered && !occupied(50 - side)) {
        startX = 50 - side;
        break;
      }
      startY += step;
    }

    const el = this.freeEls.pop() ?? document.createElement("div");

    Object.assign(el.style, {
      position: "absolute",
      left: `${startX.toFixed(1)}%`,
      top: `${startY}px`,
      fontFamily: SANS_FONT,
      pointerEvents: "none",
      userSelect: "none",
      opacity: "1",
      letterSpacing: "0.02em",
      willChange: "transform, opacity",
    });

    this.root.append(el);

    const entry: DamageEntry = {
      el,
      timerS: FADE_DURATION_S,
      velY: RISE_SPEED_PX,
      currentY: startY,
      startX,
      total: damage,
      isHeadshot,
      punchElapsedS: 0,
      freshPunch: true,
    };
    this.entries.push(entry);
    this.applyContent(entry);
  }

  /** Called every frame from bootstrap step(). */
  update(deltaSeconds: number): void {
    const dt = Math.max(0, deltaSeconds);
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      entry.timerS -= dt;

      if (entry.timerS <= 0) {
        entry.el.remove();
        this.freeEls.push(entry.el);
        const lastIndex = this.entries.length - 1;
        if (i !== lastIndex) {
          this.entries[i] = this.entries[lastIndex]!;
        }
        this.entries.pop();
        continue;
      }

      // Rise
      entry.currentY -= entry.velY * dt;

      // The frame that spawned shows the full punch.
      if (entry.freshPunch) {
        entry.freshPunch = false;
      } else if (entry.punchElapsedS < DAMAGE_NUMBER_TUNING.punchS) {
        entry.punchElapsedS += dt;
      }

      entry.el.style.top = `${((entry.currentY / window.innerHeight) * 100).toFixed(1)}%`;
      entry.el.style.opacity = damageNumberOpacity(entry.timerS).toFixed(3);
      entry.el.style.transform = this.transformFor(entry);
    }
  }

  /** Live numbers, for tests and debug readouts. */
  getSnapshot(): DamageNumberSnapshot[] {
    return this.entries.map((entry) => ({
      total: entry.total,
      isHeadshot: entry.isHeadshot,
      timerS: entry.timerS,
      scale: damageNumberPunchScale(entry.punchElapsedS),
      fontRem: damageNumberFontRem(entry.total),
      color: colorFor(entry),
    }));
  }

  clear(): void {
    while (this.entries.length > 0) {
      const entry = this.entries.pop()!;
      entry.el.remove();
      this.freeEls.push(entry.el);
    }
  }

  dispose(): void {
    for (const entry of this.entries) {
      entry.el.remove();
    }
    this.entries.length = 0;
    for (const el of this.freeEls) {
      el.remove();
    }
    this.freeEls.length = 0;
    this.root.remove();
  }

  private applyContent(entry: DamageEntry): void {
    Object.assign(entry.el.style, {
      fontSize: `${damageNumberFontRem(entry.total).toFixed(2)}rem`,
      fontWeight: entry.isHeadshot ? "800" : "700",
      color: colorFor(entry),
      textShadow: shadowFor(entry),
      opacity: "1",
      transform: this.transformFor(entry),
    });
    entry.el.textContent = String(entry.total);
  }

  private transformFor(entry: DamageEntry): string {
    return `translate(-50%, -50%) scale(${damageNumberPunchScale(entry.punchElapsedS).toFixed(3)})`;
  }
}
