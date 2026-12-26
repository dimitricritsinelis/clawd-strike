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
    speed_boost: "+20% speed",
    rapid_fire: "+25% RPM · +35% reload",
    unlimited_ammo: "Infinite ammo",
    health_boost: "30 shield",
    vampire: "+30 HP per kill",
    one_tap: "Lethal direct hits",
    god_mode: "Invincible",
    chain_lightning: "60 dmg · 8 m on kill",
    explosive_rounds: "40 splash dmg · 4 m",
    bullet_time: "40% enemy speed",
    aimbot: "Auto headshots",
    berserker: "+2s to timers per kill",
  });
  assert.deepEqual(copy.detailedEffects, {
    speed_boost: "+20% movement speed",
    rapid_fire: "+25% fire rate, +35% reload speed",
    unlimited_ammo: "Fire continuously without reloading",
    health_boost: "30 shield points absorb damage first",
    vampire: "Restore 30 HP per kill",
    one_tap: "Every direct hit kills, even leg shots",
    god_mode: "Take no damage to health or shield",
    chain_lightning: "Kills shock enemies within 8 m for 60 damage",
    explosive_rounds: "Bullet impacts deal 40 splash damage within 4 m",
    bullet_time: "Enemies move and fire at 40% speed",
    aimbot: "Shots target the visible head nearest your crosshair",
    berserker: "Each kill adds 2s to all active buff timers",
  });
  assert.equal(copy.standardDurationLabel, "10s");
  assert.deepEqual(copy.durationLabels, {
    speed_boost: "10s",
    rapid_fire: "10s",
    unlimited_ammo: "10s",
    health_boost: "Until depleted",
    vampire: "10s",
    one_tap: "10s",
    god_mode: "10s",
    chain_lightning: "10s",
    explosive_rounds: "10s",
    bullet_time: "10s",
    aimbot: "10s",
    berserker: "10s",
  });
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
      chainDamage: 35,
      chainRadiusM: 6,
      splashDamage: 20,
      splashRadiusM: 3.5,
      enemyTimeScale: 0.55,
      killExtensionS: 1.5,
    },
  };
  const copy = createBuffDisplayCopy(divergentTuning);

  assert.equal(copy.compactEffects.speed_boost, "+10% speed");
  assert.equal(copy.compactEffects.rapid_fire, "+11.1% RPM · +20% reload");
  assert.equal(copy.compactEffects.unlimited_ammo, "Standard ammo");
  assert.equal(copy.compactEffects.health_boost, "25 shield");
  assert.equal(copy.detailedEffects.health_boost, "+25 overshield (absorbs damage first)");
  assert.equal(copy.standardDurationLabel, "8s");
  assert.equal(copy.detailedEffects.rapid_fire, "+11.1% fire rate, +20% reload speed");
  assert.equal(copy.durationLabels.health_boost, "8s");
  assert.equal(copy.compactEffects.chain_lightning, "35 dmg · 6 m on kill");
  assert.equal(copy.compactEffects.explosive_rounds, "20 splash dmg · 3.5 m");
  assert.equal(copy.detailedEffects.chain_lightning, "Kills shock enemies within 6 m for 35 damage");
  assert.equal(copy.detailedEffects.explosive_rounds, "Bullet impacts deal 20 splash damage within 3.5 m");
  assert.equal(copy.compactEffects.bullet_time, "55% enemy speed");
  assert.equal(copy.compactEffects.berserker, "+1.5s to timers per kill");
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
