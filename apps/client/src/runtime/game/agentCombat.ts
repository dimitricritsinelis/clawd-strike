import { Vector3 } from "three";
import type { BuffActivationContext, BuffManager } from "../buffs/BuffManager";
import type { BuffType } from "../buffs/BuffTypes";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import type { Game, WeaponShotPayload } from "./Game";

export function applyCombatBuff(
  game: Game, tuning: GameplayTuning["buffs"], type: BuffType,
  context: BuffActivationContext | "expired",
): void {
  const enabled = context !== "expired";
  switch (type) {
    case "speed_boost": game.setAdrenalineRush(enabled); break;
    case "rapid_fire": game.setBloodlust(enabled); break;
    case "unlimited_ammo": game.setWeaponFreeReloads(enabled && tuning.freeReloads); break;
    case "bullet_time": game.setBulletTime(enabled); break;
    case "god_mode": game.setInvulnerable(enabled); break;
    case "health_boost":
      // Re-applying carried modifiers must not refill a depleted shield.
      if (context !== "reapplied") game.setOvershield(enabled ? tuning.shieldHealth : 0);
      break;
  }
}

/** Clip by the actual weapon ray. Resolve damage before collecting the orb. */
export function resolveCombatShot(game: Game, buffs: BuffManager, shot: WeaponShotPayload, direction = new Vector3()) {
  const p = game.camera.position, d = shot.direction;
  const orbHit = buffs.checkRaycastHit(p.x, p.y, p.z, d.x, d.y, d.z, shot.travelDistance + .5);
  const oneTap = buffs.isBuffActive("one_tap");
  const result = game.resolvePlayerShot(direction.copy(d), shot, {
    oneTap,
    explosive: buffs.isBuffActive("explosive_rounds"),
    lightning: buffs.isBuffActive("chain_lightning"),
  });
  return { orbHit, oneTap, result };
}
