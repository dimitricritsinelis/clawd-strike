import { createEdgeVignetteLayer } from "./EdgeVignette";

const HIT_COLOR_RGB = "180, 0, 0";
const HIT_LAYER_MID_ALPHA = 0.18;
const HIT_LAYER_OUTER_ALPHA = 0.84;
const ARC_DURATION_S = .68;

export class HitVignette {
  private readonly arcs = Array.from({ length: 3 }, () => ({
    el: document.createElement("div"), bearing: 0, remaining: 0,
  }));
  private readonly hitLayer: HTMLDivElement;   // flash layer — triggered on damage
  private readonly lowHpLayer: HTMLDivElement; // persistent layer — danger signal at low HP

  private timerS = 0;
  private fadeDurationS = 0.4;
  private peakOpacity = 1.0;

  constructor(mountEl: HTMLElement) {
    this.hitLayer = createEdgeVignetteLayer({
      colorRgb: HIT_COLOR_RGB,
      midAlpha: HIT_LAYER_MID_ALPHA,
      outerAlpha: HIT_LAYER_OUTER_ALPHA,
      zIndex: 28,
    });

    this.lowHpLayer = createEdgeVignetteLayer({
      colorRgb: HIT_COLOR_RGB,
      midAlpha: HIT_LAYER_MID_ALPHA,
      outerAlpha: HIT_LAYER_OUTER_ALPHA,
      zIndex: 27,
    });
    this.lowHpLayer.style.transition = "opacity 0.5s ease-out";

    mountEl.append(this.lowHpLayer, this.hitLayer);
    for (const { el } of this.arcs) {
      el.className = "combat-hud hud-incoming";
      el.hidden = true;
      el.setAttribute("aria-hidden", "true");
      mountEl.append(el);
    }
  }

  indicate(bearing: number, kind: "damage" | "shield" | "break" | "god" = "damage"): void {
    // Merge repeated rounds from the same side, even across the ±π seam.
    const arc = this.arcs.find(a => a.remaining > 0 && Math.cos(a.bearing - bearing) > .88)
      ?? this.arcs.reduce((a, b) => a.remaining <= b.remaining ? a : b);
    arc.bearing = bearing;
    arc.remaining = ARC_DURATION_S;
    arc.el.dataset.hit = kind;
    arc.el.hidden = false;
  }

  /**
   * Trigger a hit flash. Intensity and duration scale with damage amount.
   * @param damage  HP taken (used to scale intensity)
   */
  triggerHit(damage = 25): void {
    // Scale fade duration and peak opacity with damage magnitude
    this.fadeDurationS = 0.25 + (damage / 50) * 0.45;
    this.peakOpacity = Math.min(1.0, 0.6 + damage / 60);
    this.timerS = this.fadeDurationS;
    this.hitLayer.style.opacity = this.peakOpacity.toFixed(3);
  }

  /**
   * Update persistent low-health vignette based on current health.
   * Call every frame.
   */
  setHealth(health: number): void {
    const targetOpacity = health <= 40 ? 0.22 : 0;
    const current = parseFloat(this.lowHpLayer.style.opacity) || 0;
    // CSS transition handles smooth fade (0.5s set in constructor)
    if (Math.abs(current - targetOpacity) > 0.01) {
      this.lowHpLayer.style.opacity = targetOpacity.toFixed(2);
    }
  }

  update(deltaSeconds: number, cameraYaw = 0): void {
    for (const arc of this.arcs) {
      if (arc.remaining <= 0) continue;
      arc.remaining -= deltaSeconds;
      arc.el.hidden = arc.remaining <= 0;
      arc.el.style.rotate = (arc.bearing + cameraYaw) + "rad";
      arc.el.style.opacity = String(Math.min(1, Math.max(0, arc.remaining) / .42));
      if (arc.el.dataset.hit !== "damage") {
        const progress = 1 - arc.remaining / ARC_DURATION_S;
        arc.el.style.setProperty("--ripple", (1 + .78 * progress).toFixed(2));
      }
    }
    if (this.timerS <= 0) {
      if (this.hitLayer.style.opacity !== "0") {
        this.hitLayer.style.opacity = "0";
      }
      return;
    }
    this.timerS = Math.max(0, this.timerS - deltaSeconds);
    const t = this.timerS / this.fadeDurationS;
    // Ease-out quad: bright at start, fades quickly
    this.hitLayer.style.opacity = (this.peakOpacity * t * t).toFixed(3);
  }

  clear(): void {
    for (const arc of this.arcs) {
      arc.el.hidden = true;
      arc.remaining = 0;
    }
    this.timerS = 0;
    this.fadeDurationS = 0.4;
    this.peakOpacity = 1.0;
    this.hitLayer.style.opacity = "0";
    this.lowHpLayer.style.opacity = "0";
  }

  dispose(): void {
    for (const arc of this.arcs) arc.el.remove();
    this.hitLayer.remove();
    this.lowHpLayer.remove();
  }
}
