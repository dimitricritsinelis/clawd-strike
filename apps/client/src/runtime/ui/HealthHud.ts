export type HealthHudSnapshot = {
  health: number;
  maxHealth?: number; // defaults to 100
  overhealCap?: number;
  /** Iron Skin absorbs damage before HP. Show the actual charge separately. */
  overshield?: number;
};

const COLOR_HEALTHY = "#88f5c1";
const COLOR_WOUNDED = "#f5b24a";
const COLOR_CRITICAL = "#ff6459";

function healthColor(hp: number): string {
  if (hp > 60) return COLOR_HEALTHY;
  if (hp > 30) return COLOR_WOUNDED;
  return COLOR_CRITICAL;
}

export class HealthHud {
  readonly root: HTMLDivElement;
  readonly cross = document.createElement("span");
  private readonly numericEl: HTMLDivElement;
  private readonly shield = document.createElement("span");
  private readonly reserve = document.createElement("div");
  private readonly godModeEl: HTMLDivElement;

  private visible = true;
  private displayHealth = 100;
  private lastRenderedKey = "";

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "combat-hud hud-health";
    this.root.setAttribute("aria-label", "Health");

    this.godModeEl = document.createElement("div");
    this.godModeEl.className = "hud-god-mode";
    this.godModeEl.textContent = "GOD MODE";
    this.godModeEl.hidden = true;

    const row = document.createElement("div");
    row.className = "hud-readout";
    this.numericEl = document.createElement("div");
    this.numericEl.textContent = "100";
    this.cross.className = "hud-health-cross";
    this.shield.className = "hud-shield";
    this.shield.hidden = true;
    row.append(this.cross, this.numericEl, this.shield);

    this.reserve.className = "hud-overheal";
    this.reserve.hidden = true;
    this.reserve.setAttribute("aria-hidden", "true");
    this.root.append(this.godModeEl, row, this.reserve);
    mountEl.append(this.root);
  }

  setGodModeEnabled(enabled: boolean): void {
    this.godModeEl.hidden = !enabled;
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.root.style.display = visible ? "block" : "none";
  }

  update(snapshot: HealthHudSnapshot, deltaSeconds: number): void {
    const maxHealth = snapshot.maxHealth ?? 100;
    const cap = Math.max(maxHealth, snapshot.overhealCap ?? maxHealth);
    const targetHealth = Math.max(0, Math.min(cap, snapshot.health));
    const renderedShield = Math.max(0, Math.ceil(snapshot.overshield ?? 0));

    // Frame-rate independent lerp — snappy but not instant
    const lerpRate = 8;
    const blend = Math.min(1, deltaSeconds * lerpRate);
    this.displayHealth += (targetHealth - this.displayHealth) * blend;

    const renderedHealth = Math.round(this.displayHealth);
    const key = `${renderedHealth}:${renderedShield}:${maxHealth}:${cap}`;
    if (key === this.lastRenderedKey) return;
    this.lastRenderedKey = key;

    // Color thresholds follow real health; the shield never masks low HP.
    const pct = renderedHealth / maxHealth * 100;
    const bonus = Math.max(0, renderedHealth - maxHealth);
    this.reserve.hidden = bonus === 0;
    if (bonus > 0) this.reserve.style.transform = `scaleX(${bonus / (cap - maxHealth)})`;
    const color = bonus ? "#ff497e" : healthColor(pct);

    this.root.style.setProperty("--health", color);
    this.numericEl.textContent = String(renderedHealth);
    this.numericEl.style.color = bonus ? "#ff94b3" : pct > 60 ? "" : "var(--health)";
    this.shield.hidden = !renderedShield;
    this.shield.textContent = renderedShield ? String(renderedShield) : "";
    this.shield.setAttribute("aria-label", `${renderedShield} shield`);
  }

  dispose(): void {
    this.root.remove();
  }
}
