import { createBuffVeins } from "./BuffVeins";
import { clamp01 } from "../utils/math";
import { type BuffType, BUFF_DEFINITIONS } from "../buffs/BuffTypes";
import { createEdgeVignetteLayer, setEdgeVignetteColor } from "./EdgeVignette";

const BASE_LAYER_MID_ALPHA = 0.18;
const BASE_LAYER_OUTER_ALPHA = 0.84;
const INNER_CLEAR_STOP_PCT = 35;
const SHOULDER_STOP_PCT = 69;
const PICKUP_FLASH_DURATION_S = 0.26;
const PULSE_FREQUENCY_HZ = 0.92;
const FADE_IN_RATE = 11.5;
const FADE_OUT_RATE = 5.0;
const BASE_LAYER_OPACITY = 0.19;
const PULSE_LAYER_MIN_OPACITY = 0.055;
const PULSE_LAYER_RANGE = 0.15;
const FLASH_LAYER_OPACITY = 0.22;

export type BuffVignetteDebugState = {
  dominantBuff: BuffType | null;
  colorRgb: string | null;
  activeBuffCount: number;
  visibility: number;
  baseOpacity: number;
  pulseOpacity: number;
  flashOpacity: number;
};

function easeInOut(value: number): number {
  const clamped = clamp01(value);
  return clamped * clamped * (3 - 2 * clamped);
}

function easeOutQuad(value: number): number {
  const clamped = clamp01(value);
  return clamped * clamped;
}

export class BuffVignette {
  private readonly root: HTMLDivElement;
  private readonly baseLayer: HTMLDivElement;
  private readonly motion = document.createElement("div");
  private rushing = false;
  private readonly veins = createBuffVeins();
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly activeBuffs = new Set<BuffType>();
  private promotionOrder: BuffType[] = [];
  private dominantBuff: BuffType | null = null;
  private elapsedS = 0;
  private visibility = 0;
  private flashTimerS = 0;
  private currentColorRgb = "0, 0, 0";
  private lastBaseOpacity = 0;
  private lastPulseOpacity = 0;
  private lastFlashOpacity = 0;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement("div");
    Object.assign(this.root.style, {
      position: "absolute",
      inset: "0",
      overflow: "hidden",
      pointerEvents: "none",
      zIndex: "26",
      opacity: "0",
    } satisfies Partial<CSSStyleDeclaration>);

    this.baseLayer = createEdgeVignetteLayer({
      colorRgb: this.currentColorRgb,
      midAlpha: BASE_LAYER_MID_ALPHA,
      outerAlpha: BASE_LAYER_OUTER_ALPHA,
      innerClearStopPct: INNER_CLEAR_STOP_PCT,
      shoulderStopPct: SHOULDER_STOP_PCT,
      zIndex: 0,
    });
    this.motion.hidden = true;
    this.veins.hidden = true;
    this.root.append(this.baseLayer, this.motion, this.veins);
    mountEl.append(this.root);
    this.applyColorToLayers(this.currentColorRgb);
  }

  activate(type: BuffType): void {
    this.activeBuffs.add(type);
    this.promote(type);
    this.triggerFlash();
    this.syncVisualColor();
  }

  deactivate(type: BuffType): void {
    if (!this.activeBuffs.delete(type)) {
      return;
    }
    this.promotionOrder = this.promotionOrder.filter((entry) => entry !== type);
    this.dominantBuff = this.promotionOrder.length > 0
      ? this.promotionOrder[this.promotionOrder.length - 1]!
      : null;
    this.syncVisualColor();
  }

  update(deltaSeconds: number, rushing = false): void {
    if (!this.dominantBuff && this.visibility === 0) return;
    this.rushing = rushing;
    this.elapsedS += deltaSeconds;
    this.flashTimerS = Math.max(0, this.flashTimerS - deltaSeconds);
    const targetVisibility = this.dominantBuff !== null ? 1 : 0;
    const fadeRate = targetVisibility > this.visibility ? FADE_IN_RATE : FADE_OUT_RATE;
    this.visibility = this.moveToward(this.visibility, targetVisibility, fadeRate * deltaSeconds);
    this.render();
  }

  clear(): void {
    this.activeBuffs.clear();
    this.promotionOrder = [];
    this.dominantBuff = null;
    this.elapsedS = 0;
    this.rushing = false;
    this.visibility = 0;
    this.flashTimerS = 0;
    this.render(true);
  }

  getDebugState(): BuffVignetteDebugState {
    return {
      dominantBuff: this.dominantBuff,
      colorRgb: this.dominantBuff !== null ? this.currentColorRgb : null,
      activeBuffCount: this.activeBuffs.size,
      visibility: this.visibility,
      baseOpacity: this.lastBaseOpacity,
      pulseOpacity: this.lastPulseOpacity,
      flashOpacity: this.lastFlashOpacity,
    };
  }

  dispose(): void {
    this.root.remove();
  }

  private promote(type: BuffType): void {
    this.promotionOrder = this.promotionOrder.filter((entry) => entry !== type);
    this.promotionOrder.push(type);
    this.dominantBuff = type;
  }

  private triggerFlash(): void {
    this.elapsedS = 0;
    this.flashTimerS = this.reducedMotion.matches ? 0 : PICKUP_FLASH_DURATION_S;
    this.visibility = Math.max(this.visibility, 0.82);
  }

  private syncVisualColor(): void {
    if (this.dominantBuff === null) return;
    this.veins.hidden = this.dominantBuff !== "vampire" && this.dominantBuff !== "berserker";
    const nextColor = BUFF_DEFINITIONS[this.dominantBuff].vignetteColor;
    if (nextColor === this.currentColorRgb) {
      return;
    }
    this.currentColorRgb = nextColor;
    this.applyColorToLayers(nextColor);
  }

  private render(forceHidden = false): void {
    if (forceHidden || this.visibility <= 0.001) {
      this.lastBaseOpacity = 0;
      this.lastPulseOpacity = 0;
      this.lastFlashOpacity = 0;
      this.root.style.opacity = "0";
      this.motion.hidden = true;
      this.veins.hidden = true;
      return;
    }

    const pulse = this.reducedMotion.matches ? .28
      : this.veins.hidden ? .4 + .35 * Math.sin(this.elapsedS * 3) : this.computePulse();
    const flashStrength = this.flashTimerS > 0
      ? easeOutQuad(this.flashTimerS / PICKUP_FLASH_DURATION_S)
      : 0;
    const baseOpacity = clamp01(this.visibility * BASE_LAYER_OPACITY);
    const pulseOpacity = clamp01(
      this.visibility * (PULSE_LAYER_MIN_OPACITY + pulse * PULSE_LAYER_RANGE),
    );
    const flashOpacity = clamp01(this.visibility * flashStrength * FLASH_LAYER_OPACITY);

    this.lastBaseOpacity = baseOpacity;
    this.lastPulseOpacity = pulseOpacity;
    this.lastFlashOpacity = flashOpacity;

    this.root.style.opacity = "1";
    // A single translucent surface can carry the tint, pulse and pickup flash.
    // The old three fullscreen gradients cost just as much for a steady buff.
    const opacity = 1 - (1 - baseOpacity) * (1 - pulseOpacity) * (1 - flashOpacity);
    this.baseLayer.style.opacity = opacity.toFixed(3);
    if (!this.veins.hidden) {
      const charge = this.flashTimerS > 0 ? .55 * Math.sqrt(flashStrength) : 0;
      this.veins.style.opacity = (this.visibility * (.13 + pulse * .32 + charge)).toFixed(3);
      this.veins.style.transform = this.flashTimerS > 0
        ? `translateY(${Math.sin(this.elapsedS * 104) * 4 * flashStrength}px)`
        : "none";
    }

    // Stacked motion effects share one layer. Never bend or obscure the sights.
    const time = this.activeBuffs.has("bullet_time");
    const show = (time || this.rushing) && !this.reducedMotion.matches;
    if (show === this.motion.hidden) this.motion.hidden = !show;
    if (show) {
      const name = time ? "hud-time-lens" : "hud-speed-lines";
      if (this.motion.className !== name) this.motion.className = name;
      const phase = (this.elapsedS * (time ? .54 : 2.35)) % 1;
      this.motion.style.transform = `scale(${(1 + phase * (time ? .13 : .23)).toFixed(3)})`;
      this.motion.style.opacity = (Math.sin(phase * Math.PI) * (time ? .36 : .58)).toFixed(3);
    }
  }

  private applyColorToLayers(colorRgb: string): void {
    this.veins.style.color = `rgb(${colorRgb})`;
    setEdgeVignetteColor(
      this.baseLayer,
      colorRgb,
      BASE_LAYER_MID_ALPHA,
      BASE_LAYER_OUTER_ALPHA,
      INNER_CLEAR_STOP_PCT,
      SHOULDER_STOP_PCT,
    );
  }

  private moveToward(current: number, target: number, maxStep: number): number {
    if (Math.abs(target - current) <= maxStep) {
      return target;
    }
    return current + Math.sign(target - current) * maxStep;
  }

  private computePulse(): number {
    const beat = (this.elapsedS * PULSE_FREQUENCY_HZ) % 1;
    const primary = easeInOut(1 - Math.abs(beat - .19) / .19);
    const echo = easeInOut(1 - Math.abs(beat - .48) / .18);
    return primary + .55 * echo;
  }
}
