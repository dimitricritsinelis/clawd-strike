import { EdgeFrame, type CombatState } from "./buffEdges/EdgeFrame";
import { createFlareArt, createFlareStrip, drawBuffMotion } from "./BuffVeins";
import { type BuffType, BUFF_DEFINITIONS } from "../buffs/BuffTypes";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { clamp01, lerp } from "../utils/math";

const PICKUP_DURATION_S = .32;
const FADE_OUT_S = .22;
const SHATTER_S = .34;
const SUPPORT_HOLD_S = .18;
const SURGE_S = .34;
const GLOW_PERIOD_S = 2.5;
const RELOAD_FADE_S = .15;

export type BuffVignetteDebugState = {
  dominantBuff: BuffType | null;
  colorRgb: string | null;
  activeBuffCount: number;
  visibility: number;
  baseOpacity: number;
  pulseOpacity: number;
  flashOpacity: number;
};

export class BuffVignette {
  private readonly root = document.createElement("div");
  private readonly veins = document.createElement("div");
  private readonly strips: ReturnType<typeof createFlareStrip>[];
  private readonly motion = document.createElement("div");
  private readonly rays = [document.createElement("div"), document.createElement("div")] as const;
  private resizeTimer = 0;
  private readonly onResize = () => {
    // CSS stretches the current strips until resizing or rotation settles.
    window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => drawBuffMotion(this.rays), 100);
  };
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly activeBuffs = new Map<BuffType, EdgeFrame>();
  private leaving: EdgeFrame | null = null;
  private paintedFrame = -1;
  private previousSupport: EdgeFrame | null = null;
  private supportHoldS = 0;
  private wasReduced = false;
  private dominantBuff: BuffType | null = null;
  private currentColor: BuffType | null = null;
  private speed = 0;
  private speedPhase = 0;
  private readonly rushStrength: number;
  private boostS = 0;
  private timeReleaseS = 0;
  private surgeS = 0;
  private rage = 0;
  private heartbeatPhase = 0;
  private returnS = 0;
  private reloadFade = 0;
  private elapsedS = 0;
  private visibility = 0;
  private opacity = -1;
  private flashTimerS = 0;
  private lastBaseOpacity = 0;
  private lastPulseOpacity = 0;
  private lastFlashOpacity = 0;

  constructor(mountEl: HTMLElement, buffs?: GameplayTuning["buffs"]) {
    // The original streaks were drawn for Assault's 1.2× to 2× jump.
    this.rushStrength = buffs ? clamp01((buffs.rushKillMultiplier - buffs.speedMultiplier) / .8) : 1;
    this.root.className = "hud-buff-edges";
    this.root.setAttribute("aria-hidden", "true");
    this.veins.className = "hud-buff-veins";
    const art = createFlareArt();
    // Static edges must repaint identically on a reduced-motion refresh.
    const animated = !this.reducedMotion.matches;
    this.strips = [createFlareStrip(false, art, animated), createFlareStrip(true, art, animated)];
    for (const edge of this.strips) this.veins.append(edge.element);
    this.motion.className = "hud-buff-motion";
    this.motion.append(...this.rays);
    drawBuffMotion(this.rays);
    window.addEventListener("resize", this.onResize);
    this.motion.hidden = this.veins.hidden = true;
    this.root.append(this.veins, this.motion);
    mountEl.append(this.root);
  }

  activate(type: BuffType, bonus = false): void {
    const rage = this.activeBuffs.get("berserker");
    if (bonus && rage) rage.bonusAge = 0;
    // Insertion order doubles as priority. A refresh promotes its color.
    this.activeBuffs.delete(type);
    this.activeBuffs.set(type, new EdgeFrame(type, this.rushStrength));
    this.supportHoldS = 0;
    if (this.leaving?.type === type) this.leaving = null;
    this.paintedFrame = -1;
    this.dominantBuff = type;
    this.elapsedS = this.returnS = 0;
    if (type === "bullet_time") this.timeReleaseS = 0;
    if (type === "speed_boost") this.boostS = SURGE_S;
    if (type === "berserker") this.rage = this.heartbeatPhase = 0;
    this.flashTimerS = this.reducedMotion.matches ? 0 : PICKUP_DURATION_S;
  }

  deactivate(type: BuffType): void {
    const effect = this.activeBuffs.get(type);
    if (!effect) return;
    this.activeBuffs.delete(type);
    this.supportHoldS = 0;
    if (this.visibility && !this.reducedMotion.matches && (type === this.dominantBuff || effect === this.previousSupport)) {
      this.leaving = effect;
    }
    this.paintedFrame = -1;
    if (type === "bullet_time") this.timeReleaseS = FADE_OUT_S;
    if (type === "berserker") this.rage = this.surgeS = 0;
    if (this.dominantBuff !== type) return;
    this.dominantBuff = null;
    for (const active of this.activeBuffs.keys()) this.dominantBuff = active;
    this.flashTimerS = 0;
    if (this.dominantBuff) this.returnS = FADE_OUT_S;
  }

  shot(hits: number, aimLocked: boolean): void {
    for (const effect of this.activeBuffs.values()) {
      if (effect.type === "aimbot" && !aimLocked) continue;
      effect.shot(hits);
    }
  }

  blast(): void {
    this.activeBuffs.get("explosive_rounds")?.blast();
  }

  shock(jumps: number): void {
    this.activeBuffs.get("chain_lightning")?.shock(jumps);
  }

  armorHit(broken: boolean): void {
    const effect = this.activeBuffs.get("health_boost");
    if (!effect) return;
    effect.armorAge = 0;
    if (broken) effect.shield = 0;
    effect.reaction = .56;
  }

  lock(locked: boolean, changed: boolean): void {
    const effect = this.activeBuffs.get("aimbot");
    if (!effect || (!changed && effect.locked === locked)) return;
    effect.locked = locked;
    effect.lockAge = 0;
    if (this.reducedMotion.matches) this.paintedFrame = -1;
    if (locked) effect.reaction = .45;
  }

  nearPass(): void {
    const effect = this.activeBuffs.get("bullet_time");
    if (!effect) return;
    effect.passAge = 0;
    effect.reaction = .62;
  }

  kill(): void {
    for (const effect of this.activeBuffs.values()) {
      effect.killAge = 0;
      if (effect.type === "speed_boost" || effect.type === "rapid_fire") effect.reaction = .55;
    }
  }

  heal(): void {
    const effect = this.activeBuffs.get("vampire");
    if (!effect) return;
    effect.healAge = 0;
    effect.reaction = .78;
  }

  /** Repeated kills refresh one short surge, including when a different buff leads. */
  extend(kills = 1): void {
    const effect = this.activeBuffs.get("berserker");
    if (!effect) return;
    effect.killAge = 0;
    effect.reaction = effect.bonusAge === 0 ? 1 : .65;
    this.rage = Math.min(1, kills / 5);
    if (!this.reducedMotion.matches) this.surgeS = SURGE_S;
  }

  update(deltaSeconds: number, speedMps: number | boolean = 0, reloading = false, renderFrame = true, state?: CombatState): void {
    if (!this.dominantBuff && this.visibility === 0) return;
    if (deltaSeconds > 0) {
      this.heartbeatPhase = (this.heartbeatPhase + deltaSeconds * (.92 + .8 * this.rage)) % 1;
      const pace = typeof speedMps === "boolean" ? Number(speedMps) : Math.min(1, Math.max(0, (speedMps - 1) / 6));
      const speed = this.activeBuffs.has("speed_boost") ? pace : 0;
      if (!this.speed && speed) this.boostS = SURGE_S;
      this.speed = speed;
      this.boostS = Math.max(0, this.boostS - deltaSeconds);
      this.timeReleaseS = Math.max(0, this.timeReleaseS - deltaSeconds);
      this.surgeS = Math.max(0, this.surgeS - deltaSeconds);
      this.returnS = Math.max(0, this.returnS - deltaSeconds);
    }
    this.elapsedS += deltaSeconds;
    this.reloadFade = Math.max(0, Math.min(1, this.reloadFade + (reloading ? 1 : -1) * deltaSeconds / RELOAD_FADE_S));
    const fadeDuration = this.leaving?.type === "health_boost" && this.leaving.shield === 0 ? SHATTER_S : FADE_OUT_S;
    this.visibility = this.dominantBuff ? 1 : Math.max(0, this.visibility - deltaSeconds / fadeDuration);
    const reduced = this.reducedMotion.matches;
    if (this.leaving) {
      this.leaving.exit += deltaSeconds / fadeDuration;
      if (reduced || this.leaving.exit >= 1) this.leaving = null;
      else this.leaving.advance(deltaSeconds, false);
    }
    if (this.visibility === 0 || (!this.dominantBuff && !this.leaving)) {
      this.hide();
      return;
    }
    let lead: EdgeFrame | undefined;
    let support: EdgeFrame | null = null;
    for (const layer of this.activeBuffs.values()) {
      layer.advance(deltaSeconds, reduced);
      if (layer.readCombat(state, this.speed, deltaSeconds) && reduced) this.paintedFrame = -1;
      // God Mode already has its own independent perimeter. While stacked
      // leave the narrow strips available for the other signatures.
      if (layer.type === "god_mode" && this.activeBuffs.size > 1) continue;
      // Last pickup leads. Give the other side to a recent combat event,
      // breaking ties in favor of the more recent pickup.
      if (lead && (!support || lead.reaction >= support.reaction)) support = lead;
      lead = layer;
    }
    const rushBurst = this.activeBuffs.get("speed_boost")?.rush ?? 0;
    this.speedPhase = (this.speedPhase + deltaSeconds * this.speed * lerp(1.65, 2.75, rushBurst)) % 1;
    // A shot and a kill can change priority on adjacent ticks. Hold the
    // chosen reaction long enough to see it. Pickups and expiry bypass this.
    this.supportHoldS = Math.max(0, this.supportHoldS - deltaSeconds);
    if (!reduced && this.supportHoldS > 0 && this.previousSupport && this.previousSupport !== lead &&
        this.activeBuffs.get(this.previousSupport.type) === this.previousSupport) {
      support = this.previousSupport;
    }
    if (!lead && this.leaving) lead = this.leaving;
    else if (this.leaving && this.leaving.type !== "god_mode") support = this.leaving;
    if (!lead) return;
    this.flashTimerS = reduced ? 0 : Math.max(0, this.flashTimerS - deltaSeconds);
    if (!renderFrame) return;
    if (this.dominantBuff && this.dominantBuff !== this.currentColor) {
      this.currentColor = this.dominantBuff;
      this.veins.style.color = `rgb(${BUFF_DEFINITIONS[this.currentColor].vignetteColor})`;
    }
    if (!this.currentColor) return;
    // Always maintain a visible charge, even at the trough between pulses.
    const pulse = reduced ? .5 : this.pulse();
    this.lastBaseOpacity = this.visibility * .57;
    this.lastPulseOpacity = this.visibility * pulse * .43;
    this.lastFlashOpacity = this.visibility * (this.flashTimerS / PICKUP_DURATION_S) ** 2 * .2;
    const restored = reduced ? 1 : 1 - .36 * (this.returnS / FADE_OUT_S) ** 2;
    const surge = reduced ? 0 : Math.sin(Math.PI * this.surgeS / SURGE_S);
    // An impact or a kill should still read at the dimmest point of the idle pulse.
    const activity = Math.min(1, Math.max(lead.reaction, support?.reaction ?? 0) * 5);
    const brightness = this.lastBaseOpacity + this.lastPulseOpacity + this.lastFlashOpacity + .24 * surge;
    const opacity = Math.round(100 * restored * Math.min(1, Math.max(brightness, this.visibility * .96 * activity)));
    if (this.veins.hidden) this.veins.hidden = false;
    // Only the two narrow strips change. Heavy stacks have the same
    // drawing budget as pairs, even during a chain kill or a burst.
    const frame = reduced ? 0 : Math.floor(this.elapsedS * 30 + 1e-6);
    const repaint = frame !== this.paintedFrame || this.wasReduced !== reduced || support !== this.previousSupport;
    const clear = reduced ? 0 : this.reloadFade * this.reloadFade * (3 - 2 * this.reloadFade);
    if (repaint) {
      this.paintedFrame = frame;
      this.wasReduced = reduced;
      if (support !== this.previousSupport) this.supportHoldS = support?.reaction ? SUPPORT_HOLD_S : 0;
      this.previousSupport = support;
      lead.pulse = pulse;
      if (support) support.pulse = pulse;
    }
    for (const edge of this.strips) {
      if (repaint) edge.draw(lead, support, clear, this.activeBuffs.size > 2);
      if (opacity !== this.opacity) edge.element.style.opacity = String(opacity / 100);
    }
    this.opacity = opacity;

    // These two layers are independent so fan-out and slow time can coexist
    // under a different dominant color. Both use only prepainted strips.
    const time = this.activeBuffs.has("bullet_time");
    const rush = this.activeBuffs.has("speed_boost") && this.speed > 0;
    const show = !reduced && (time || this.timeReleaseS > 0 || rush);
    const wasHidden = this.motion.hidden;
    if (wasHidden === show) this.motion.hidden = !show;
    if (!show || !deltaSeconds && !wasHidden) return;
    const kick = this.boostS / SURGE_S;
    const phase = this.speedPhase;
    const release = time ? 0 : 1 - this.timeReleaseS / FADE_OUT_S;
    const breath = .5 - .5 * Math.cos(this.elapsedS * 2.6);
    const style = this.motion.style;
    const streak = lerp(.84, 1.32, rushBurst);
    style.setProperty("--rush", rush ? String(this.speed * (streak * Math.sin(phase * Math.PI) + .3 * kick)) : "0");
    style.setProperty("--travel", `translateX(${-phase * 45}%) scaleY(${1 + lerp(.17, .31, rushBurst) * phase})`);
    style.setProperty("--slow", String((.52 + breath * .27) * (1 - release)));
    style.setProperty("--drift", `translateX(${-5 * breath - release * 56}%) scaleY(${1 + .02 * breath + release * .18})`);
  }

  private pulse(): number {
    if (this.currentColor === "vampire" || this.currentColor === "berserker" || this.rage > 0) {
      // The quicker double heartbeat rides the same slow pulse as the rifle.
      const phase = this.heartbeatPhase;
      const heartbeat = Math.max(0, 1 - ((phase - .19) / .17) ** 2)
        + .55 * Math.max(0, 1 - ((phase - .48) / .14) ** 2);
      const strength = .35 + .28 * this.rage;
      return this.slowPulse() * (1 - strength) + heartbeat * strength;
    }
    return this.slowPulse();
  }

  private slowPulse(): number {
    return .5 + .5 * Math.cos(this.elapsedS * (2 * Math.PI / GLOW_PERIOD_S));
  }

  /** Shared simulation clock for the weapon and the slow edge pulse.
   * Blood buffs keep their quicker heartbeat on the edges only. */
  get glowPulse(): number {
    if (!this.dominantBuff || this.reducedMotion.matches) return .5;
    // Raise both the trough and the peak through five kills. Keep the most
    // recent pickup's color, even after the bonus orb takes priority.
    return this.slowPulse() + .36 * this.rage;
  }

  clear(): void {
    this.activeBuffs.clear();
    this.leaving = this.previousSupport = null;
    this.supportHoldS = 0;
    this.paintedFrame = -1;
    this.rage = this.heartbeatPhase = 0;
    this.dominantBuff = null;
    this.speed = this.speedPhase = this.boostS = this.timeReleaseS = this.surgeS = this.returnS = 0;
    this.elapsedS = this.visibility = this.flashTimerS = this.reloadFade = 0;
    this.hide();
  }

  private hide(): void {
    this.lastBaseOpacity = this.lastPulseOpacity = this.lastFlashOpacity = 0;
    this.motion.hidden = this.veins.hidden = true;
  }

  /** The weapon and the screen edges share one pickup and refresh order. */
  get dominantType(): BuffType | null {
    return this.dominantBuff;
  }

  getDebugState(): BuffVignetteDebugState {
    return {
      dominantBuff: this.dominantBuff,
      colorRgb: this.dominantBuff ? BUFF_DEFINITIONS[this.dominantBuff].vignetteColor : null,
      activeBuffCount: this.activeBuffs.size,
      visibility: this.visibility,
      baseOpacity: this.lastBaseOpacity,
      pulseOpacity: this.lastPulseOpacity,
      flashOpacity: this.lastFlashOpacity,
    };
  }

  dispose(): void {
    window.removeEventListener("resize", this.onResize);
    window.clearTimeout(this.resizeTimer);
    this.root.remove();
  }
}
