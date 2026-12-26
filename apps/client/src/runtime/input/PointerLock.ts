type PointerLockControllerOptions = {
  lockEl: HTMLElement;
  onLockChange: (locked: boolean) => void;
  onMouseDelta: (deltaX: number, deltaY: number) => void;
};

/** Only a deliberate gameplay key can take control after a slow launch. */
export function isMovementGesture(event: KeyboardEvent): boolean {
  if (event.repeat || event.defaultPrevented || event.isComposing
    || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
  if (event.target instanceof HTMLElement && (event.target.isContentEditable
    || event.target.closest("input, textarea, select, button, a[href]"))) return false;
  return ["KeyW", "KeyA", "KeyS", "KeyD", "Space"].includes(event.code);
}

export class PointerLockController {
  // Enable controls immediately, even when the browser delays or denies native
  // capture. The first click can fire, and later clicks can retry capture.
  private engaged = false;

  private readonly onPointerDown = (): void => {
    this.requestLock();
  };

  private readonly onPointerLockChange = (): void => {
    if (document.pointerLockElement === this.options.lockEl) {
      // A pending grant may arrive after Escape or a switch to another tab.
      if (!this.engaged) document.exitPointerLock();
    } else {
      this.release();
    }
  };

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.engaged) return;
    this.options.onMouseDelta(event.movementX, event.movementY);
  };

  constructor(private readonly options: PointerLockControllerOptions) {}

  init(): void {
    this.options.lockEl.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    document.addEventListener("pointerlockchange", this.onPointerLockChange);
    document.addEventListener("mousemove", this.onMouseMove);
  }

  isLocked(): boolean {
    return this.engaged;
  }

  requestLock(): void {
    if (!this.engaged) {
      this.engaged = true;
      this.options.onLockChange(true);
    }
    if (document.pointerLockElement === this.options.lockEl) return;
    try {
      // Older browsers return void or throw. Modern ones reject the promise,
      // including during the short cooldown after the browser's Escape exit.
      void this.options.lockEl.requestPointerLock()?.catch(() => {});
    } catch {
      // Keep keyboard and window-relative mouse control available.
    }
  }

  release(): void {
    if (!this.engaged) return;
    this.engaged = false;
    if (document.pointerLockElement === this.options.lockEl) document.exitPointerLock();
    this.options.onLockChange(false);
  }

  dispose(): void {
    this.options.lockEl.removeEventListener("pointerdown", this.onPointerDown);
    document.removeEventListener("pointerlockchange", this.onPointerLockChange);
    document.removeEventListener("mousemove", this.onMouseMove);
  }
}
