import assert from "node:assert/strict";
import test from "node:test";
import type { ActiveBuffSnapshot } from "../buffs/BuffManager";
import { DESKTOP_HUMAN_GAMEPLAY_TUNING } from "../tuning/gameplayTuning";
import { createBuffDisplayCopy } from "./BuffDisplayCopy";
import { buffTimeLabel, getDisplayedBuffTypes, shieldLabel } from "./BuffTextHud";

function active(type: ActiveBuffSnapshot["type"]): ActiveBuffSnapshot {
  return { type, remainingS: 15, durationS: 15, persistent: false };
}

test("buff effect text matches the shared gameplay baseline", () => {
  const copy = createBuffDisplayCopy(DESKTOP_HUMAN_GAMEPLAY_TUNING);

  assert.deepEqual(copy.compactEffects, {
    speed_boost: "+20% speed · 1.4× on kill",
    rapid_fire: "900–1200 RPM · +100/kill",
    unlimited_ammo: "Infinite ammo · Steady aim",
    health_boost: "30 shield",
    vampire: "+30 HP/kill · 150 max",
    one_tap: "Pierces and kills in a line",
    god_mode: "Invincible · 360° shield",
    chain_lightning: "+25 on hit · 14 m chain on kill",
    explosive_rounds: "40 splash dmg · 4 m",
    bullet_time: "25% enemy speed",
    aimbot: "1 headshot per press",
    berserker: "Other buffs +2s/kill · Orb at 3",
  });
  assert.deepEqual(copy.detailedEffects, {
    speed_boost: "+20% speed. Running keeps your aim steady. Kills grant 1.4× base speed for 1.5s",
    rapid_fire: "900 RPM, +100 per kill up to 1200. Less recoil and +35% reload speed",
    unlimited_ammo: "Infinite ammo. Fire continuously for 0.5s to remove spread and recoil",
    health_boost: "Absorb 30 damage before losing HP. Pick up Iron Skin again to refill",
    vampire: "Heal 30 HP per kill, up to 150. When it ends, HP above 100 drains at 10/s",
    one_tap: "Each shot kills every enemy in its path until it hits cover",
    god_mode: "A 360° shield blocks all hits and preserves Iron Skin",
    chain_lightning: "+25 damage on nonlethal hits. Kills chain 60 damage to exposed enemies within 14 m",
    explosive_rounds: "Impacts deal 40 damage to other exposed enemies within 4 m",
    bullet_time: "Enemies move and fire at 25% speed. Their bullets travel at 10 m/s",
    aimbot: "Tracks the visible head closest to your crosshair. Release fire after each locked shot",
    berserker: "Each kill adds 2s to other timers, up to 15s. Berserker cannot refresh. Auto-collect one bonus orb at 3 kills",
  });
  assert.equal(copy.standardDurationLabel, "15s");
  assert.deepEqual(copy.durationLabels, {
    speed_boost: "15s",
    rapid_fire: "15s",
    unlimited_ammo: "15s",
    health_boost: "Until depleted",
    vampire: "15s",
    one_tap: "15s",
    god_mode: "15s",
    chain_lightning: "15s",
    explosive_rounds: "15s",
    bullet_time: "15s",
    aimbot: "15s",
    berserker: "15s",
  });
});

test("Bloodlust guide and picker show the selected weapon's starting rate and step", () => {
  for (const [weapon, base, step] of [["m4", 975, 75], ["smg", 1050, 50], ["ak47", 900, 100]] as const) {
    const copy = createBuffDisplayCopy(DESKTOP_HUMAN_GAMEPLAY_TUNING, weapon);
    assert.equal(copy.compactEffects.rapid_fire, `${base}–1200 RPM · +${step}/kill`);
    assert.equal(copy.detailedEffects.rapid_fire, `${base} RPM, +${step} per kill up to 1200. Less recoil and +35% reload speed`);
  }
});

test("buff copy follows a future profile tuning instead of retaining baseline numbers", () => {
  const divergentTuning = {
    ...DESKTOP_HUMAN_GAMEPLAY_TUNING,
    buffs: {
      ...DESKTOP_HUMAN_GAMEPLAY_TUNING.buffs,
      standardDurationS: 8,
      speedMultiplier: 1.1,
      rapidFireIntervalS: 0.09,
      rapidReloadSpeedMultiplier: 1.2,
      freeReloads: false,
      shieldHealth: 25,
      shieldPersistsUntilBroken: false,
      shockDamage: 15,
      chainDamage: 35,
      chainRadiusM: 6,
      splashDamage: 20,
      splashRadiusM: 3.5,
      enemyTimeScale: 0.55,
      killExtensionS: 1.5,
    },
  };
  const copy = createBuffDisplayCopy(divergentTuning);

  assert.equal(copy.compactEffects.speed_boost, "+10% speed · 1.4× on kill");
  assert.equal(copy.compactEffects.rapid_fire, "667–1200 RPM · +100/kill");
  assert.equal(copy.compactEffects.unlimited_ammo, "Standard ammo");
  assert.equal(copy.compactEffects.health_boost, "25 shield");
  assert.equal(copy.detailedEffects.health_boost, "+25 overshield (absorbs damage first)");
  assert.equal(copy.standardDurationLabel, "8s");
  assert.equal(copy.detailedEffects.rapid_fire, "667 RPM, +100 per kill up to 1200. Less recoil and +20% reload speed");
  assert.equal(copy.durationLabels.health_boost, "8s");
  assert.equal(copy.compactEffects.chain_lightning, "+15 on hit · 6 m chain on kill");
  assert.equal(copy.compactEffects.explosive_rounds, "20 splash dmg · 3.5 m");
  assert.equal(copy.detailedEffects.chain_lightning, "+15 damage on nonlethal hits. Kills chain 35 damage to exposed enemies within 6 m");
  assert.equal(copy.detailedEffects.explosive_rounds, "Impacts deal 20 damage to other exposed enemies within 3.5 m");
  assert.equal(copy.compactEffects.bullet_time, "55% enemy speed");
  assert.equal(copy.compactEffects.berserker, "Other buffs +1.5s/kill · Orb at 3");
  assert.match(copy.detailedEffects.berserker, /adds 1.5s to other timers, up to 8s/);
  assert.equal(copy.durationLabels.aimbot, "8s");
});

test("a single pickup displays only its own effect", () => {
  assert.deepEqual(getDisplayedBuffTypes([active("rapid_fire")]), ["rapid_fire"]);
});

test("displayed active effects stay unique and follow canonical HUD order", () => {
  assert.deepEqual(
    getDisplayedBuffTypes([
      active("health_boost"),
      active("speed_boost"),
      active("health_boost"),
    ]),
    ["speed_boost", "health_boost"],
  );
});

test("buff captions round up active seconds and show remaining shield instead of an expiry", () => {
  const speed = active("speed_boost");
  assert.equal(buffTimeLabel({ ...speed, remainingS: 7.1 }), "8s");
  assert.equal(buffTimeLabel({ ...speed, remainingS: 0.01 }), "1s");
  const ironSkin = { ...active("health_boost"), persistent: true, remainingS: 0 };
  assert.equal(buffTimeLabel(ironSkin), "");
  assert.equal(shieldLabel(17, 30), "17 / 30 shield");
  assert.equal(buffTimeLabel(active("health_boost")), "15s");
});
