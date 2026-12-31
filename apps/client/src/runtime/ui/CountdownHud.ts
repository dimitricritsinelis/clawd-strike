import { SQUAD_NAMES, WEAPONS, type CombatKit } from "../combat/CombatKit";
import { SANS_FONT } from "../../shared/uiFonts";
/**
 * CountdownHud — center-screen "5…4…3…2…1" shown after the loading screen,
 * before the player can move and before the wave timer starts.
 */
export class CountdownHud {
  private readonly root: HTMLDivElement;
  private lastShown = -1;
  private readonly pairing = document.createElement("div");
  private readonly status = document.createElement("div");
  private connection = "";
  private introS = 0;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "hud-countdown";
    Object.assign(this.root.style, {
      position: "absolute",
      inset: "0",
      display: "none",
      alignItems: "center",
      justifyContent: "center",
      zIndex: "27",
      pointerEvents: "none",
      userSelect: "none",
      fontFamily: SANS_FONT,
      color: "rgba(235, 240, 250, 0.95)",
      textShadow: "0 4px 18px rgba(0, 0, 0, 0.7)",
    });
    const num = document.createElement("span");
    num.className = "countdown-num";
    Object.assign(num.style, { fontSize: "120px", fontWeight: "700", lineHeight: "1", fontVariantNumeric: "tabular-nums" });
    this.root.append(num);
    this.pairing.className = "combat-hud hud-pairing";
    this.pairing.hidden = true;
    this.status.className = "combat-hud hud-connection";
    this.status.setAttribute("role", "status");
    this.status.dataset.testid = "score-connection";
    this.status.hidden = true;
    mountEl.append(this.root, this.pairing, this.status);
  }

  announce(kit: CombatKit): void {
    const weapon = document.createElement("strong");
    weapon.textContent = WEAPONS[kit.weapon].name;
    this.pairing.replaceChildren(weapon, "  ·  " + SQUAD_NAMES[kit.squad]);
    this.introS = 2;
  }

  /** Show the ceiling of the remaining seconds; hides itself at <= 0. */
  update(remainingS: number, dt: number, status = ""): void {
    if (status !== this.connection) {
      this.connection = status;
      this.status.hidden = !status;
      this.status.textContent = status;
    }
    // Play Again and Agent Assault have no blocking countdown.
    if (this.introS > 0) this.introS = Math.max(0, this.introS - dt);
    const visible = this.introS > 0 || (remainingS > 0 && this.pairing.hasChildNodes());
    if (this.pairing.hidden === visible) this.pairing.hidden = !visible;
    if (remainingS <= 0) {
      if (this.lastShown !== -1) this.root.style.display = "none";
      this.lastShown = -1;
      return;
    }
    if (this.lastShown === -1) this.root.style.display = "flex";
    const shown = Math.ceil(remainingS);
    if (shown !== this.lastShown) {
      this.lastShown = shown;
      (this.root.querySelector(".countdown-num") as HTMLSpanElement).textContent = String(shown);
    }
  }

  dispose(): void {
    this.root.remove();
    this.pairing.remove();
    this.status.remove();
  }
}
