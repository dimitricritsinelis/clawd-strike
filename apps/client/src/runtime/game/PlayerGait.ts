/** Ground travel drives the hands. Footstep volume and hearing share the same pace. */
export class PlayerGait {
  speedMps = 0;
  stepSpeedMps = 0;
  rightMps = 0;
  forwardMps = 0;
  private untilStepS = 0;

  reset(): void {
    this.stepSpeedMps = this.speedMps = this.rightMps = this.forwardMps = this.untilStepS = 0;
  }

  /** Returns the next step interval at a footfall, or zero between contacts. */
  update(dx: number, dz: number, yawRad: number, dt: number, grounded: boolean, unblockedSpeedMps = 0): number {
    if (dt <= 0) return 0;
    const distance = Math.hypot(dx, dz);
    // Exclude jumps and discontinuities such as a respawn.
    this.speedMps = grounded && distance < 2 ? distance / dt : 0;
    if (this.speedMps <= .5) {
      this.stepSpeedMps = this.speedMps = this.rightMps = this.forwardMps = 0;
      // Preserve the remaining stride through taps and stops. Restarting on
      // every key press repeatedly plays the same foot and pulls the pose back.
      return 0;
    }
    const sin = Math.sin(yawRad), cos = Math.cos(yawRad);
    this.rightMps = (dx * cos - dz * sin) / dt;
    this.forwardMps = -(dx * sin + dz * cos) / dt;
    // An accelerating run still starts with a running footfall at any frame rate.
    // On contact with a wall only the measured slide contributes.
    this.stepSpeedMps = Math.max(this.speedMps, unblockedSpeedMps);
    if (this.untilStepS > 0) this.untilStepS -= dt;
    // Ignore rounding at exact frame boundaries and carry sub-frame overshoot.
    if (this.untilStepS > 1e-9) return 0;
    const interval = this.stepSpeedMps > 4.5 ? .45 : .65;
    this.untilStepS += interval;
    return interval;
  }
}
