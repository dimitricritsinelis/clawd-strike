import type { HealthHud } from "../ui/HealthHud";
import type { AmmoHud } from "../ui/AmmoHud";
import type { TimerHud } from "../ui/TimerHud";
import { HUD_FONT } from "../../shared/uiFonts";

export function getAppRoot(): HTMLElement {
  const app = document.querySelector<HTMLElement>("#app");
  if (!app) throw new Error("Missing #app mount root");
  return app;
}

export function createRuntimeRoot(appRoot: HTMLElement): HTMLDivElement {
  const runtimeRoot = document.createElement("div");
  runtimeRoot.id = "runtime-root";
  runtimeRoot.style.setProperty("--hud-font", HUD_FONT);
  runtimeRoot.style.position = "absolute";
  runtimeRoot.style.inset = "0";
  runtimeRoot.style.background = "#0b0b0b";
  runtimeRoot.style.overflow = "hidden";
  runtimeRoot.style.userSelect = "none";
  runtimeRoot.style.opacity = "0";
  runtimeRoot.style.pointerEvents = "none";
  runtimeRoot.style.willChange = "opacity";
  runtimeRoot.style.transition = "none";
  appRoot.prepend(runtimeRoot);
  return runtimeRoot;
}

export function createOverlay(root: HTMLElement, style: Partial<CSSStyleDeclaration>): HTMLDivElement {
  const el = document.createElement("div");
  el.style.position = "absolute";
  el.style.maxWidth = "min(90vw, 640px)";
  el.style.display = "none";
  el.style.whiteSpace = "pre-wrap";
  el.style.zIndex = "20";
  Object.assign(el.style, style);
  root.append(el);
  return el;
}

export function createCrosshair(root: HTMLElement): HTMLDivElement {
  const crosshair = document.createElement("div");
  crosshair.className = "hud-crosshair";
  crosshair.style.position = "absolute";
  crosshair.style.left = "50%";
  crosshair.style.top = "50%";
  crosshair.style.width = "18px";
  crosshair.style.height = "18px";
  crosshair.style.transform = "translate(-50%, -50%)";
  crosshair.style.pointerEvents = "none";
  crosshair.style.zIndex = "16";

  const horizontal = document.createElement("div");
  horizontal.style.position = "absolute";
  horizontal.style.left = "0";
  horizontal.style.top = "8px";
  horizontal.style.width = "18px";
  horizontal.style.height = "2px";
  horizontal.style.background = "rgba(13, 23, 38, 0.92)";
  horizontal.style.borderRadius = "1px";
  crosshair.append(horizontal);

  const vertical = document.createElement("div");
  vertical.style.position = "absolute";
  vertical.style.left = "8px";
  vertical.style.top = "0";
  vertical.style.width = "2px";
  vertical.style.height = "18px";
  vertical.style.background = "rgba(13, 23, 38, 0.92)";
  vertical.style.borderRadius = "1px";
  crosshair.append(vertical);

  root.append(crosshair);
  return crosshair;
}

export function configureMobileHud(
  healthHud: HealthHud,
  ammoHud: AmmoHud,
  timerHud: TimerHud,
): (dt: number, currentHealth: number, currentMag: number) => void {
  const hRoot = healthHud.root;
  const aRoot = ammoHud.root;
  const MOBILE_BASE_OPACITY = "0.85";
  const MOBILE_FLASH_OPACITY = "1";
  const MOBILE_FLASH_DURATION_S = 1.5;
  let mobileHealthFlashTimer = 0;
  let mobileAmmoFlashTimer = 0;
  let mobilePrevHealth = 100;
  let mobilePrevMag = 30;

  for (const root of [hRoot, aRoot, timerHud.root]) root.classList.add("hud-touch");
  hRoot.style.opacity = aRoot.style.opacity = MOBILE_BASE_OPACITY;

  // ── Auto-opacity flash helper (called in step loop) ─────────
  return (dt: number, currentHealth: number, currentMag: number): void => {
    // Health flash
    if (currentHealth !== mobilePrevHealth) {
      hRoot.style.opacity = MOBILE_FLASH_OPACITY;
      mobileHealthFlashTimer = MOBILE_FLASH_DURATION_S;
      mobilePrevHealth = currentHealth;
    }
    if (mobileHealthFlashTimer > 0) {
      mobileHealthFlashTimer -= dt;
      if (mobileHealthFlashTimer <= 0) hRoot.style.opacity = MOBILE_BASE_OPACITY;
    }

    // Ammo flash
    if (currentMag !== mobilePrevMag) {
      aRoot.style.opacity = MOBILE_FLASH_OPACITY;
      mobileAmmoFlashTimer = MOBILE_FLASH_DURATION_S;
      mobilePrevMag = currentMag;
    }
    if (mobileAmmoFlashTimer > 0) {
      mobileAmmoFlashTimer -= dt;
      if (mobileAmmoFlashTimer <= 0) aRoot.style.opacity = MOBILE_BASE_OPACITY;
    }
  };
}
