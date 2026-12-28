import { createEdgeVignetteLayer } from "./EdgeVignette";

const HIT_COLOR_RGB = "180, 0, 0";
const HIT_LAYER_MID_ALPHA = 0.18;
const HIT_LAYER_OUTER_ALPHA = 0.84;
const ARC_DURATION_S = .68;

type HitKind = "damage" | "shield" | "break";

// Each directional marker holds a small transparent patch just outside the
// original hit arc. Drawing coordinates are local to the incoming bearing.
function protectionLayer(el: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 256;
  const ctx = canvas.getContext?.("2d", { willReadFrequently: true });
  if (!ctx) return;
  el.append(canvas);
  ctx.setTransform(1.6, 0, 0, 1.6, 240, 168);
  ctx.lineJoin = ctx.lineCap = "round";
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, 35);
  halo.addColorStop(0, "#fff");
  halo.addColorStop(.12, "#eaffffc0");
  halo.addColorStop(.55, "#77ffec3e");
  halo.addColorStop(1, "#66ffee00");

  const line = (color: string | CanvasGradient, width: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  return (kind: HitKind, age: number, charge: number, steady: boolean) => {
    ctx.clearRect(-150, -105, 300, 160);
    const split = kind === "break";
    const t = steady ? .08 : age;
    const flash = steady ? .3 : Math.max(0, 1 - t * 5);
    const travel = 1 - (1 - Math.min(1, 2 * t)) ** 3;
    const radius = 115 + travel * 3;
    const range = .54;
    const body = split ? (1 - travel * .8) : 1;

    ctx.save();
    ctx.translate(0, 105 - radius);
    ctx.scale(1.35, 1);
    ctx.globalAlpha = .15 + .74 * flash;
    ctx.fillStyle = halo;
    ctx.fillRect(-35, -35, 70, 70);
    ctx.restore();

    // Cracks accumulate as the shield approaches zero. Each facet
    // flies free on break, leaving a split silhouette in reduced motion.
    for (let i = -5; i < 5; i++) {
      const h = (i + .5) / 5;
      const offset = split ? (6 + (steady ? 0 : travel * (19 + 17 * Math.cos(i * 2)))) : 0;
      const height = (1 - h*h) * (19 + 5 * Math.sin(i * 5) + flash * 5);
      ctx.save();
      ctx.translate(0, 105);
      ctx.rotate(h * range);
      ctx.translate(h * offset, -radius - offset);
      if (split) ctx.rotate(offset * Math.sin(i + 4) * .05);
      ctx.beginPath();
      ctx.moveTo(-6.4, 0);
      ctx.lineTo(6.4, 0);
      ctx.lineTo(6.4, -height * .72);
      ctx.lineTo(1.8 * Math.sin(i * 3), -height);
      ctx.lineTo(-6.4, -height * .72);
      ctx.closePath();
      ctx.globalAlpha = (.42 + .28 * flash) * (1 - .52 * h*h);
      ctx.fillStyle = i % 2 ? "#056f55" : "#14c795";
      ctx.fill();
      line("#89ffd7", 1.15, .85);
      ctx.beginPath();
      ctx.moveTo(i % 2 ? 6 : -6, -1);
      ctx.lineTo(6, -height * .7);
      ctx.lineTo(0, -height);
      ctx.lineTo(-6, -height * .7);
      ctx.fillStyle = "#a0ffdd";
      ctx.globalAlpha = .19 + .13 * Math.sin(i * 5);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-6.5, 0);
      ctx.lineTo(6.5, 0);
      line("#007b55", 5, body);
      line("#b4ffcf", 2.4, body);
      if (split || Math.abs(h) < 1 - charge && i % 2) {
        const splitX = Math.cos(i * 3.71);
        ctx.beginPath();
        ctx.moveTo(5 * splitX, 0);
        ctx.lineTo(-3 * splitX, -height * .38);
        ctx.lineTo(2 * splitX, -height * .54);
        ctx.lineTo(-5 * splitX, -height * .77);
        line("#083c39", 2.2, .85);
        line("#edfff7", .86, .92);
      }
      ctx.restore();
    }
    if (steady || t >= .45) return;
    const count = split ? 18 : 10;
    for (let i = 0; i < count; i++) {
      const angle = i * 2.4;
      const dx = Math.cos(angle), dy = .08 + .84 * Math.abs(Math.sin(angle));
      const length = (25 + (i * 59 % 67)) * .84;
      const x = dx * length * travel, y = -10 - dy * length * travel + 70 * t*t;
      const tail = (i % 3 ? 4 : 15) * (1 - travel) + 1;
      const power = 1 - t / .45;
      ctx.beginPath();
      ctx.moveTo(x - dx * tail, y + dy * tail);
      ctx.lineTo(x, y);
      line("#26f19d", 4.2, power * .9);
      line("#effffa", 1.7, power);
    }
  };
}

export class HitVignette {
  private readonly reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly arcs = Array.from({ length: 3 }, () => {
    const el = document.createElement("div");
    return { el, draw: protectionLayer(el), bearing: 0, remaining: 0, kind: "damage" as HitKind, frame: -1 };
  });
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

  indicate(bearing: number, kind: HitKind = "damage"): void {
    // Merge repeated rounds from the same side, even across the ±π seam.
    const arc = this.arcs.find(a => a.remaining > 0 && Math.cos(a.bearing - bearing) > .88)
      ?? this.arcs.reduce((a, b) => a.remaining <= b.remaining ? a : b);
    arc.bearing = bearing;
    arc.remaining = ARC_DURATION_S;
    arc.kind = kind;
    arc.frame = -1;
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

  update(deltaSeconds: number, cameraYaw = 0, renderFrame = true, shieldFraction = 1): void {
    for (const arc of this.arcs) {
      if (arc.remaining <= 0) continue;
      arc.remaining -= deltaSeconds;
      arc.el.hidden = arc.remaining <= 0;
      if (!renderFrame || arc.el.hidden) continue;
      arc.el.style.rotate = (arc.bearing + cameraYaw) + "rad";
      arc.el.style.opacity = String(Math.min(1, Math.max(0, arc.remaining) / .42));
      if (arc.kind !== "damage") {
        const steady = this.reduced && this.reduced.matches;
        const age = ARC_DURATION_S - arc.remaining;
        const frame = steady ? 0 : Math.round(Math.min(.5, age) * 45) + 1;
        if (frame !== arc.frame) {
          arc.draw?.(arc.kind, age, shieldFraction, steady);
          arc.frame = frame;
        }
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
