import type { BuffType } from "../buffs/BuffTypes";
import { bloodlustRates, type WeaponId } from "../combat/CombatKit";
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

/** Build all player-facing buff numbers from the run tuning and weapon. */
export function createBuffDisplayCopy(tuning: GameplayTuning, weapon: WeaponId = "ak47"): BuffDisplayCopy {
  const buffs = tuning.buffs;
  const speedPercent = (buffs.speedMultiplier - 1) * 100;
  const speedPercentLabel = formatDecimal(speedPercent, 1);
  const shieldLabel = formatDecimal(buffs.shieldHealth, 1);
  const shock = formatDecimal(buffs.shockDamage);
  const chain = formatDecimal(buffs.chainDamage);
  const reach = `${formatDecimal(buffs.chainRadiusM)} m`;
  const enemySpeed = `${formatDecimal(buffs.enemyTimeScale * 100)}%`;
  const killExtension = `${formatDecimal(buffs.killExtensionS)}s`;
  const standardDurationLabel = `${formatDecimal(buffs.standardDurationS, 1)}s`;
  const { base, step } = bloodlustRates(weapon, buffs);
  const rpm = formatDecimal(base, 0);
  const rpmPerKill = formatDecimal(step);
  const burst = formatDecimal(buffs.rushKillMultiplier);
  const maxHealth = formatDecimal(buffs.vampireMaxHealth);
  const maxRate = formatDecimal(buffs.rapidFireMaxRpm);
  const reloadRate = formatDecimal((buffs.rapidReloadSpeedMultiplier - 1) * 100, 1);
  const shieldPersists = buffs.shieldPersistsUntilBroken;
  const ammoCompact = buffs.freeReloads ? "Infinite ammo · Steady aim" : "Standard ammo";
  const ammoDetailed = buffs.freeReloads
    ? `Infinite ammo. Fire continuously for ${formatDecimal(buffs.steadyFireS)}s to remove spread and recoil`
    : "Standard ammo and reload rules";

  return Object.freeze({
    compactEffects: Object.freeze({
      speed_boost: `+${speedPercentLabel}% speed · ${burst}× on kill`,
      rapid_fire: `${rpm}–${maxRate} RPM · +${rpmPerKill}/kill`,
      unlimited_ammo: ammoCompact,
      vampire: `+${formatDecimal(buffs.vampireKillHeal)} HP/kill · ${maxHealth} max`,
      one_tap: "Pierces and kills in a line",
      god_mode: "Invincible · 360° shield",
      chain_lightning: `+${shock} on hit · ${reach} chain on kill`,
      explosive_rounds: `${formatDecimal(buffs.splashDamage)} splash dmg · ${formatDecimal(buffs.splashRadiusM)} m`,
      bullet_time: `${enemySpeed} enemy speed`,
      aimbot: "1 headshot per press",
      berserker: buffs.fixedBerserker
        ? `Other buffs +${killExtension}/kill · Orb at ${buffs.berserkerBonusKills}`
        : `+${killExtension} to timers/kill · Orb at ${buffs.berserkerBonusKills}`,
      health_boost: `${shieldLabel} shield`,
    }),
    detailedEffects: Object.freeze({
      speed_boost: `+${speedPercentLabel}% speed. Running keeps your aim steady. Kills grant ${burst}× base speed for ${formatDecimal(buffs.rushKillDurationS)}s`,
      rapid_fire: `${rpm} RPM, +${rpmPerKill} per kill up to ${maxRate}. Less recoil and +${reloadRate}% reload speed`,
      unlimited_ammo: ammoDetailed,
      vampire: `Heal ${formatDecimal(buffs.vampireKillHeal)} HP per kill, up to ${maxHealth}. When it ends, HP above ${formatDecimal(tuning.player.economy.maxHealth)} drains at ${formatDecimal(buffs.overhealDecayPerS)}/s`,
      one_tap: "Each shot kills every enemy in its path until it hits cover",
      god_mode: "A 360° shield blocks all hits and preserves Iron Skin",
      chain_lightning: `+${shock} damage on nonlethal hits. Kills chain ${chain} damage to exposed enemies within ${reach}`,
      explosive_rounds: `Impacts deal ${formatDecimal(buffs.splashDamage)} damage to other exposed enemies within ${formatDecimal(buffs.splashRadiusM)} m`,
      bullet_time: `Enemies move and fire at ${enemySpeed} speed. Their bullets travel at ${formatDecimal(buffs.slowBulletSpeedMps)} m/s`,
      aimbot: "Tracks the visible head closest to your crosshair. Release fire after each locked shot",
      berserker: buffs.fixedBerserker
        ? `Each kill adds ${killExtension} to other timers, up to ${standardDurationLabel}. Berserker cannot refresh. Auto-collect one bonus orb at ${buffs.berserkerBonusKills} kills`
        : `+${killExtension} per kill to all buff timers. Auto-collect one bonus orb at ${buffs.berserkerBonusKills} kills`,
      health_boost: shieldPersists
        ? `Absorb ${shieldLabel} damage before losing HP. Pick up Iron Skin again to refill`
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
