export type AmmoHudSnapshot = {
  mag: number;
  reserve: number;
  reloading: boolean;
  reloadT01: number;
};

export class AmmoHud {
  readonly root = document.createElement("div");
  private readonly magEl = document.createElement("span");
  private readonly reserveEl = document.createElement("span");
  private readonly fill = document.createElement("div");
  private lastMag = -1;
  private locked = false;
  private lastReserve = -1;
  private lastReloading = false;
  private lastFraction = -1;

  constructor(mountEl: HTMLElement, capacity: number) {
    this.root.className = "combat-hud hud-ammo";
    this.root.setAttribute("aria-label", "Ammunition");
    const row = document.createElement("div");
    row.className = "hud-readout";
    this.magEl.textContent = String(capacity);
    this.reserveEl.className = "hud-reserve";
    const divider = document.createElement("span");
    divider.className = "hud-divider";
    divider.textContent = "/";
    const rounds = document.createElement("span");
    rounds.className = "hud-cartridges";
    row.append(this.magEl, divider, this.reserveEl, rounds);
    const track = document.createElement("div");
    track.className = "hud-track";
    track.append(this.fill);
    this.root.append(row, track);
    mountEl.append(this.root);
  }

  setVisible(visible: boolean): void {
    if (this.root.hidden === visible) this.root.hidden = !visible;
  }

  update(snapshot: AmmoHudSnapshot, locked = false): void {
    const mag = Math.max(0, Math.floor(snapshot.mag));
    const reserve = Math.max(0, Math.floor(snapshot.reserve));
    if (mag !== this.lastMag || this.locked !== locked) {
      this.lastMag = mag;
      if (this.locked !== locked) {
        this.locked = locked;
        this.root.classList.toggle("infinite", locked);
        this.root.setAttribute("aria-label", locked ? "Infinite ammunition" : "Ammunition");
      }
      this.magEl.textContent = String(mag);
      this.root.style.setProperty("--ammo", locked ? "var(--hud-gold)"
        : mag === 0 ? "#ff6459" : mag <= 6 ? "#ffc154" : "currentColor");
    }
    if (reserve !== this.lastReserve) {
      this.lastReserve = reserve;
      this.reserveEl.textContent = String(reserve);
    }
    if (snapshot.reloading !== this.lastReloading) {
      this.lastReloading = snapshot.reloading;
      this.root.classList.toggle("reloading", snapshot.reloading);
    }
    if (!snapshot.reloading) return;
    // The magazine may latch before reload finishes. Keep showing animation
    // progress until the weapon actually returns to its ready state.
    const fraction = Math.min(1, Math.max(0, snapshot.reloadT01));
    if (fraction !== this.lastFraction) {
      this.lastFraction = fraction;
      this.fill.style.transform = `scaleX(${fraction})`;
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
