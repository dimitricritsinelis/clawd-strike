export type HealthHudSnapshot = {
  health: number;    // 0–maxHealth
  maxHealth?: number; // defaults to 100
  /** Iron Skin overshield, shown as bonus HP on top of health (e.g. 100 + 30 = 130). */
  overshield?: number;
};

const COLOR_HEALTHY = "#88f5c1";
const COLOR_WOUNDED = "#f5b24a";
const COLOR_CRITICAL = "#ff6459";
const COLOR_SHIELD = "#bfe3ff";

function healthColor(hp: number): string {
  if (hp > 60) return COLOR_HEALTHY;
  if (hp > 30) return COLOR_WOUNDED;
  return COLOR_CRITICAL;
}

export class HealthHud {
  readonly root: HTMLDivElement;
  private readonly numericEl: HTMLDivElement;
  private readonly godModeEl: HTMLDivElement;

  private visible = true;
  private displayHealth = 100;
  private displayShield = 0;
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
    row.append(this.numericEl);

    this.root.append(this.godModeEl, row);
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
    const targetHealth = Math.max(0, Math.min(maxHealth, snapshot.health));
    const targetShield = Math.max(0, snapshot.overshield ?? 0);

    // Frame-rate independent lerp — snappy but not instant
    const lerpRate = 8;
    const blend = Math.min(1, deltaSeconds * lerpRate);
    this.displayHealth += (targetHealth - this.displayHealth) * blend;
    this.displayShield += (targetShield - this.displayShield) * blend;

    const renderedHealth = Math.round(this.displayHealth);
    const renderedShield = Math.round(this.displayShield);
    const key = `${renderedHealth}:${renderedShield}:${maxHealth}`;
    if (key === this.lastRenderedKey) return;
    this.lastRenderedKey = key;

    // Color thresholds follow real health; the shield never masks low HP.
    const pct = renderedHealth / maxHealth * 100;
    const color = healthColor(pct);

    this.root.style.setProperty("--health", renderedShield > 0 && pct > 60 ? COLOR_SHIELD : color);
    this.numericEl.textContent = String(renderedHealth + renderedShield);
    this.numericEl.style.color = pct > 60 && renderedShield === 0 ? "" : "var(--health)";
  }

  dispose(): void {
    this.root.remove();
  }
}
