import { BufferAttribute, LatheGeometry, Vector2, type Vector3 } from "three";
import type { WeaponId } from "../combat/CombatKit";

// Presentation only. The mounted group sets the maximum flash size. Let the
// two sheets describe different shapes within it instead of scaling one star.
export const SHOT_EFFECTS = {
  ak47: {
    flash: { seconds: .060, width: 1.14, height: .95, angle: 2.85, spread: .76, travel: .15, spill: 1, tint: 0xff993e },
    smoke: { seconds: .55, width: .20, rise: .36, forward: .54, fan: .16, drag: 3.45, opacity: .48 },
    brass: { right: 1.18, up: 1.24, back: -.06, tumble: 29 },
  },
  m4: {
    flash: { seconds: .046, width: 1.19, height: .70, angle: 1.68, spread: .25, travel: .19, spill: .79, tint: 0xffc872 },
    smoke: { seconds: .43, width: .15, rise: .23, forward: .77, fan: .075, drag: 4.8, opacity: .39 },
    brass: { right: 1.46, up: 1.51, back: -.32, tumble: 23 },
  },
  smg: {
    flash: { seconds: .034, width: 1.01, height: .63, angle: 3.05, spread: .42, travel: .09, spill: .55, tint: 0xffad59 },
    smoke: { seconds: .32, width: .12, rise: .32, forward: .24, fan: .125, drag: 5.6, opacity: .33 },
    brass: { right: 1.38, up: 1.12, back: .085, tumble: 45 },
  },
} as const;

/**
 * Art profiles in rig-local millimetres. Use the same thirteen strips and
 * triangle budget for the long rifle case and the straight, short compact.
 * The last two strips turn into the mouth so a tumble reveals a dark well.
 */
export function casingGeometry(weapon: WeaponId): LatheGeometry {
  const compact = weapon === "smg", carbine = weapon === "m4";
  const length = compact ? 19 : carbine ? 44.5 : 38.7;
  const rim = compact ? 4.94 : carbine ? 4.89 : 5.6;
  const lip = compact ? 4.72 : carbine ? 3.16 : 4.3;
  const rows = [
    // Radius, distance from base, reflectance relative to clean brass.
    [0, .16, .26], [rim * .4, .16, .56], [rim * .47, 0, .84], [rim, 0, .94],
    [rim, 1.2, .99], [rim * .80, 1.55, .16], [rim * .82, 2.45, .25], [rim, 3.3, .9],
    [compact ? lip : rim * .91, compact ? length - 1.2 : length - 9, .74],
    [lip, compact ? length - .28 : length - 6, .50],
    [lip, length, .85], [lip - .38, length, .46], [lip - .46, length - 4, .035], [0, length - 4, .012],
  ] as const;
  const profile = rows.map(([r, y]) => new Vector2(r * .001, (y - length * .5) * .001));
  const mesh = new LatheGeometry(profile, 9);
  const count = mesh.getAttribute("position").count;
  const colors = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    const tone = rows[i % rows.length]![2];
    colors.fill(Math.round(255 * tone), 3 * i, 3 * i + 3);
  }
  mesh.setAttribute("color", new BufferAttribute(colors, 3, true));
  return mesh;
}

// Exact integration keeps a casing on the same arc even if the whole
// visible part of its flight only spans two frames on a slower device.
export function stepBrass(position: Vector3, velocity: Vector3, dt: number): void {
  position.addScaledVector(velocity, dt);
  position.y -= .5 * 9.81 * dt * dt;
  velocity.y -= 9.81 * dt;
}

// The short jet loses forward momentum and drifts upward in world space.
export function stepSmoke(position: Vector3, velocity: Vector3, drag: number, dt: number): void {
  const retain = Math.exp(-drag * dt);
  const travel = (1 - retain) / drag;
  const drift = .17;
  position.addScaledVector(velocity, travel);
  position.y += drift * (dt - travel);
  velocity.multiplyScalar(retain);
  velocity.y += drift * (1 - retain);
}
