import { Vector3 } from "three";
import type { BuffActivationContext, BuffManager } from "../buffs/BuffManager";
import type { BuffType } from "../buffs/BuffTypes";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import type { Game, WeaponShotPayload } from "./Game";
import type { LocalRunStats } from "./LocalRunStats";

export function killRecovery(game: Game, vampire: boolean, tuning: GameplayTuning) {
  if (!game.course) return vampire ? tuning.buffs.vampireKillHeal : tuning.player.economy.killHeal;
  return vampire ? Math.min(tuning.buffs.vampireKillHeal, 4 * game.course.healing) : game.course.healing;
}

/** Called once per live tick, after resolving all kills. */
export function advanceCourse(game: Game, buffs: BuffManager, stats: LocalRunStats) {
  const course = game.course;
  if (!course) return;
  const oldZone = course.defendedZone;
  if (course.advance(game.getPlayerPosition(), stats, game.getIsDead())) buffs.rewardHunt();
  if (!course.expired && !game.getIsDead()) buffs.advanceCaches(course);
  if (course.defendedZone !== oldZone) game.updateHunt();
}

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
  const reach = game.course ? shot.travelDistance : shot.travelDistance + .5;
  let orbHit = buffs.checkRaycastHit(p.x, p.y, p.z, d.x, d.y, d.z, reach);
  if (game.course && orbHit.hit) {
    // An exposed corner of the generous pickup box cannot claim an orb
    // hidden behind cover. Check before the round can kill an intervening Raider.
    const orb = buffs.droppedPickups[orbHit.orbIndex]!;
    const center = new Vector3(orb.spawnX, orb.spawnY, orb.spawnZ);
    if (!game.canSeePickup(center, direction.copy(d), orbHit.distance)) orbHit = { hit: false };
  }
  const oneTap = buffs.isBuffActive("one_tap");
  const result = game.resolvePlayerShot(direction.copy(d), shot, {
    oneTap,
    explosive: buffs.isBuffActive("explosive_rounds"),
    lightning: buffs.isBuffActive("chain_lightning"),
  });
  return { orbHit, oneTap, result };
}
