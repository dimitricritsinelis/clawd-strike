import { DEFAULT_FIRE_INTERVAL_S } from "../weapons/Ak47FireController";
import type { BuffType } from "../buffs/BuffTypes";
import type { GameplayTuning } from "../tuning/gameplayTuning";

export type BuffDisplayCopy = Readonly<{
  compactEffects: Readonly<Record<BuffType, string>>;
  detailedEffects: Readonly<Record<BuffType, string>>;
  standardDurationLabel: string;
  durationLabels: Readonly<Record<BuffType, string>>;
}>;

function formatDecimal(value: number, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits,
    useGrouping: false,
  }).format(value);
}

/** Build all player-facing buff numbers from the immutable run tuning. */
export function createBuffDisplayCopy(tuning: GameplayTuning): BuffDisplayCopy {
  const buffs = tuning.buffs;
  const speedPercent = (buffs.speedMultiplier - 1) * 100;
  const speedPercentLabel = formatDecimal(speedPercent, 1);
  const shieldLabel = formatDecimal(buffs.shieldHealth, 1);
  const enemySpeed = `${formatDecimal(buffs.enemyTimeScale * 100)}%`;
  const killExtension = `${formatDecimal(buffs.killExtensionS)}s`;
  const standardDurationLabel = `${formatDecimal(buffs.standardDurationS, 1)}s`;
  const fireRate = formatDecimal((DEFAULT_FIRE_INTERVAL_S / buffs.rapidFireIntervalS - 1) * 100, 1);
  const reloadRate = formatDecimal((buffs.rapidReloadSpeedMultiplier - 1) * 100, 1);
  const shieldPersists = buffs.shieldPersistsUntilBroken;
  const ammoCompact = buffs.freeReloads ? "Infinite ammo" : "Standard ammo";
  const ammoDetailed = buffs.freeReloads
    ? "Fire continuously without reloading"
    : "Standard ammo and reload rules";

  return Object.freeze({
    compactEffects: Object.freeze({
      speed_boost: `+${speedPercentLabel}% speed`,
      rapid_fire: `+${fireRate}% RPM · +${reloadRate}% reload`,
      unlimited_ammo: ammoCompact,
      vampire: `+${formatDecimal(buffs.vampireKillHeal)} HP per kill`,
      one_tap: "Lethal direct hits",
      god_mode: "Invincible",
      chain_lightning: `${formatDecimal(buffs.chainDamage)} dmg · ${formatDecimal(buffs.chainRadiusM)} m on kill`,
      explosive_rounds: `${formatDecimal(buffs.splashDamage)} splash dmg · ${formatDecimal(buffs.splashRadiusM)} m`,
      bullet_time: `${enemySpeed} enemy speed`,
      aimbot: "Auto headshots",
      berserker: `+${killExtension} to timers per kill`,
      health_boost: `${shieldLabel} shield`,
    }),
    detailedEffects: Object.freeze({
      speed_boost: `+${speedPercentLabel}% movement speed`,
      rapid_fire: `+${fireRate}% fire rate, +${reloadRate}% reload speed`,
      unlimited_ammo: ammoDetailed,
      vampire: `Restore ${formatDecimal(buffs.vampireKillHeal)} HP per kill`,
      one_tap: "Every direct hit kills, even leg shots",
      god_mode: "Take no damage to health or shield",
      chain_lightning: `Kills shock enemies within ${formatDecimal(buffs.chainRadiusM)} m for ${formatDecimal(buffs.chainDamage)} damage`,
      explosive_rounds: `Bullet impacts deal ${formatDecimal(buffs.splashDamage)} splash damage within ${formatDecimal(buffs.splashRadiusM)} m`,
      bullet_time: `Enemies move and fire at ${enemySpeed} speed`,
      aimbot: "Shots target the visible head nearest your crosshair",
      berserker: `Each kill adds ${killExtension} to all active buff timers`,
      health_boost: shieldPersists
        ? `${shieldLabel} shield points absorb damage first`
        : `+${shieldLabel} overshield (absorbs damage first)`,
    }),
    standardDurationLabel,
    durationLabels: Object.freeze({
      speed_boost: standardDurationLabel,
      rapid_fire: standardDurationLabel,
      unlimited_ammo: standardDurationLabel,
      vampire: standardDurationLabel,
      one_tap: standardDurationLabel,
      god_mode: standardDurationLabel,
      chain_lightning: standardDurationLabel,
      explosive_rounds: standardDurationLabel,
      bullet_time: standardDurationLabel,
      aimbot: standardDurationLabel,
      berserker: standardDurationLabel,
      health_boost: shieldPersists ? "Until depleted" : standardDurationLabel,
    }),
  });
}
