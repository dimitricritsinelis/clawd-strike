import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  GAMEPLAY_BALANCE_BASELINE_FINGERPRINT,
  GAMEPLAY_PROFILE_IDS,
  resolveGameplayProfileIdentity,
} from "../../../../shared/gameplayProfile";
import {
  SHARED_CHAMPION_FIRE_INTERVAL_S,
  SHARED_CHAMPION_WAVE_ENEMY_COUNT,
} from "../../../../shared/highScore";
import {
  DESKTOP_HUMAN_BALANCE_BASELINE,
  DESKTOP_AGENT_GAMEPLAY_TUNING,
  DESKTOP_HUMAN_GAMEPLAY_TUNING,
  GAMEPLAY_TUNINGS,
  MOBILE_HUMAN_GAMEPLAY_TUNING,
  getGameplayTuning,
  resolveGameplayTuning,
  validateGameplayTuning,
  type GameplayTuning,
} from "./gameplayTuning";

function assertDeepFrozen(value: unknown, visited = new Set<object>()): void {
  if (typeof value !== "object" || value === null || visited.has(value)) return;
  visited.add(value);
  assert.equal(Object.isFrozen(value), true, "every profile container must be frozen");
  for (const child of Object.values(value)) assertDeepFrozen(child, visited);
}

test("registry has one valid, revisioned tuning for every canonical profile id", () => {
  assert.deepEqual(Object.keys(GAMEPLAY_TUNINGS), GAMEPLAY_PROFILE_IDS);

  for (const profileId of GAMEPLAY_PROFILE_IDS) {
    const tuning = getGameplayTuning(profileId);
    assert.equal(tuning.identity.profileId, profileId);
    assert.match(tuning.identity.tuningRevision, /^[a-z0-9-]+-r\d+$/);
    assert.equal(validateGameplayTuning(tuning).length, 0);
  }

  for (const tuning of Object.values(GAMEPLAY_TUNINGS)) {
    assert.equal(tuning.validationStatus, "approved");
  }
});

test("environment resolver selects each supported profile", () => {
  assert.equal(
    resolveGameplayTuning({ controlMode: "human", isMobile: true }),
    MOBILE_HUMAN_GAMEPLAY_TUNING,
  );
  assert.equal(
    resolveGameplayTuning({ controlMode: "human", isMobile: false }),
    DESKTOP_HUMAN_GAMEPLAY_TUNING,
  );
  assert.equal(
    resolveGameplayTuning({ controlMode: "agent", isMobile: false }),
    DESKTOP_AGENT_GAMEPLAY_TUNING,
  );
});

test("mobile agent request stays rejected instead of silently applying desktop tuning", () => {
  const identityResolution = resolveGameplayProfileIdentity({
    controlMode: "agent",
    isMobile: true,
  });

  assert.equal(identityResolution.supported, false);
  if (identityResolution.supported) assert.fail("mobile agent unexpectedly resolved as supported");
  assert.equal(identityResolution.reason, "mobile-agent-unsupported");
  assert.equal(identityResolution.resolvedProfileId, "desktop-agent");
  assert.throws(
    () => resolveGameplayTuning({ controlMode: "agent", isMobile: true }),
    /unsupported profile: mobile-agent-unsupported/,
  );
});

test("registry, profiles, nested records, and tuples are immutable", () => {
  assertDeepFrozen(GAMEPLAY_TUNINGS);
  assertDeepFrozen(DESKTOP_HUMAN_BALANCE_BASELINE);

  assert.throws(() => {
    (DESKTOP_HUMAN_GAMEPLAY_TUNING.enemy.combat.reactionTimeSByTier as unknown as number[])[0] = 0;
  }, TypeError);
  assert.throws(() => {
    (DESKTOP_HUMAN_GAMEPLAY_TUNING.flow as unknown as { intermissionDurationS: number })
      .intermissionDurationS = 0;
  }, TypeError);
  assert.equal(DESKTOP_HUMAN_GAMEPLAY_TUNING.enemy.combat.reactionTimeSByTier[0], 0.8);
  assert.equal(DESKTOP_HUMAN_GAMEPLAY_TUNING.flow.intermissionDurationS, 3);
});

test("canonical shared baseline encodes the approved progressive difficulty", () => {
  const tuning = DESKTOP_HUMAN_GAMEPLAY_TUNING;

  assert.deepEqual(tuning.waves.tierProgression.waveBands, [
    { minWave: 1, maxWaveInclusive: 1, tier: 0 },
    { minWave: 2, maxWaveInclusive: 2, tier: 1 },
    { minWave: 3, maxWaveInclusive: 3, tier: 2 },
    { minWave: 4, maxWaveInclusive: 5, tier: 3 },
    { minWave: 6, maxWaveInclusive: 7, tier: 4 },
    { minWave: 8, maxWaveInclusive: null, tier: 5 },
  ]);
  assert.deepEqual(tuning.waves.tierProgression.elapsedTierBonusThresholdsS, [30, 60, 100]);
  assert.deepEqual(tuning.waves.simultaneousAttackerLimitByTier, [2, 2, 3, 3, 4, 5]);
  assert.deepEqual(tuning.waves.burstStartStaggerMsByTier, [450, 400, 350, 300, 250, 200]);
  assert.deepEqual(tuning.waves.pressure.waveBands, [
    { minWave: 1, maxWaveInclusive: 2, searchStartS: 9, fullPressureS: 55 },
    { minWave: 3, maxWaveInclusive: 4, searchStartS: 8, fullPressureS: 45 },
    { minWave: 5, maxWaveInclusive: 6, searchStartS: 8, fullPressureS: 38 },
    { minWave: 7, maxWaveInclusive: null, searchStartS: 8, fullPressureS: 32 },
  ]);

  assert.equal(tuning.enemy.combat.damagePerHit, 20);
  assert.equal(tuning.enemy.combat.spreadModel, "circular");
  assert.deepEqual(tuning.enemy.combat.reactionTimeSByTier, [0.8, 0.65, 0.5, 0.4, 0.32, 0.26]);
  assert.deepEqual(tuning.enemy.combat.spreadDegByTier, [11, 8.5, 6.5, 5, 4, 3.5]);
  assert.equal(tuning.enemy.combat.requiresAimAlignment, true);
  assert.equal(tuning.enemy.combat.requiresDirectSightToFire, true);
  assert.equal(tuning.enemy.combat.aimToleranceDeg, 8);
  assert.deepEqual(tuning.enemy.combat.movingSpreadMultiplierByTier, [1.7, 1.6, 1.5, 1.4, 1.3, 1.2]);
  assert.deepEqual(tuning.enemy.combat.postMovementSettleSByTier, [0.3, 0.25, 0.2, 0, 0, 0]);
  assert.equal(tuning.enemy.movement.formationSpacingM, 1.45);
  assert.deepEqual(tuning.enemy.movement.strafeAmplitudeMByTier, [0.375, 0.4875, 0.8, 0.95, 1.1, 1.25]);
  assert.deepEqual(tuning.enemy.movement.strafeSpeedMpsByTier, [0.9, 1.125, 1.9, 2.3, 2.7, 3.0]);
  assert.deepEqual(tuning.enemy.movement.defensiveHesitationSByTier, [0.4, 0.4, 0, 0, 0, 0]);
  assert.deepEqual(tuning.enemy.movement.strafeFlipIntervalSByTier, [1.8, 1.5, 1.2, 1.0, 0.85, 0.7]);

  assert.equal(tuning.enemy.perception.visionConeDeg, 120);
  assert.equal(tuning.enemy.perception.proximityAwarenessM, 4);
  assert.deepEqual(tuning.enemy.perception.visionRangeMByTier, [70, 75, 80, 85, 90, 95]);
  assert.equal(tuning.enemy.perception.lineOfSightBreakGraceS, 0.175);
  assert.deepEqual(tuning.enemy.perception.reacquire, { enabled: true, minimumDelayS: 0.2 });
  assert.deepEqual(tuning.enemy.perception.hearing.gunshotRangeMByTier, [32, 36, 40, 44, 50, 56]);
  assert.equal(tuning.enemy.perception.hearing.crouchRangeMultiplier, 0.25);

  assert.deepEqual(tuning.player.economy, {
    maxHealth: 100,
    waveStartHealth: 100,
    magazineCapacity: 30,
    waveStartReserve: 120,
    reserveCapacity: 150,
    killHeal: 8,
    killReserveAmmo: 6,
    regeneration: { enabled: false, delayS: 0, healthPerS: 0, cap: 100 },
    resetHealthEachWave: true,
    resetAmmoEachWave: true,
    resetOvershieldEachWave: false,
  });
  assert.equal(tuning.buffs.dropChancePerKill, 0.15);
  assert.deepEqual(tuning.buffs.openingDrop, { byKill: 3, types: ["rapid_fire", "explosive_rounds", "chain_lightning"] });
  assert.deepEqual(tuning.buffs.pity, {
    enabled: true,
    maxConsecutiveMisses: 6,
    carryAcrossWaves: true,
  });
  assert.deepEqual(tuning.buffs.selection, {
    rng: "seeded",
    recentExclusionCount: 2,
    berserker: { fromWave: 5, weight: 2, stackedFromWave: 8, stackedWeight: 4 },
    carryAcrossWaves: true,
  });
  assert.deepEqual(tuning.buffs.waveCarry, {
    activeBuffs: true,
    droppedOrbs: true,
  });
  assert.equal(tuning.buffs.speedMultiplier, 1.2);
  assert.equal(tuning.buffs.rushKillMultiplier, 1.4);
  assert.equal(tuning.buffs.rushKillDurationS, 1.5);
  assert.equal(tuning.buffs.rapidFireIntervalS, 60 / 900);
  assert.equal(tuning.buffs.rapidFireRpmPerKill, 100);
  assert.equal(tuning.buffs.rapidFireMaxRpm, 1200);
  assert.equal(tuning.buffs.steadyFireS, .5);
  assert.equal(tuning.buffs.vampireMaxHealth, 150);
  assert.equal(tuning.buffs.overhealDecayPerS, 10);
  assert.equal(tuning.buffs.enemyTimeScale, .25);
  assert.equal(tuning.buffs.slowBulletSpeedMps, 10);
  assert.equal(tuning.buffs.berserkerBonusKills, 3);
  assert.equal(tuning.buffs.fixedBerserker, true);
  assert.equal(tuning.buffs.rapidReloadSpeedMultiplier, 1.35);
  assert.equal(tuning.buffs.freeReloads, true);
  assert.equal(tuning.buffs.vampireKillHeal, 30);
  assert.equal(tuning.buffs.shockDamage, 25);
  assert.equal(tuning.buffs.chainRadiusM, 14);
  assert.equal(tuning.buffs.chainDamage, 60);
  assert.equal(tuning.buffs.splashRadiusM, 4);
  assert.equal(tuning.buffs.splashDamage, 40);
  assert.equal(tuning.buffs.killExtensionS, 2);
  assert.equal(tuning.buffs.shieldHealth, 30);
  assert.equal(tuning.buffs.shieldPersistsUntilBroken, true);
  assert.equal(tuning.buffs.standardDurationS, 15);
  assert.equal(tuning.buffs.waveStartMinimumS, 10);
  assert.equal(tuning.buffs.orbLifetimeS, 15);
  assert.deepEqual(tuning.flow, {
    intermissionDurationS: 3,
    skipAvailableAfterS: 1,
    autoAdvance: true,
    showRoundSummary: true,
    freezeSimulationDuringIntermission: true,
    deathRestart: {
      autoRespawnS: null,
      restartOnBackdropClick: false,
      releasePointerLock: true,
    },
  });
});

test("human profiles share the exact Desktop Human balance baseline", () => {
  for (const tuning of [DESKTOP_HUMAN_GAMEPLAY_TUNING, MOBILE_HUMAN_GAMEPLAY_TUNING]) {
    assert.equal(tuning.waves, DESKTOP_HUMAN_BALANCE_BASELINE.waves);
    assert.equal(tuning.enemy, DESKTOP_HUMAN_BALANCE_BASELINE.enemy);
    assert.equal(tuning.player, DESKTOP_HUMAN_BALANCE_BASELINE.player);
    assert.equal(tuning.buffs, DESKTOP_HUMAN_BALANCE_BASELINE.buffs);
    assert.equal(tuning.flow, DESKTOP_HUMAN_BALANCE_BASELINE.flow);
    assert.deepEqual(
      {
        waves: tuning.waves,
        enemy: tuning.enemy,
        player: tuning.player,
        buffs: tuning.buffs,
        flow: tuning.flow,
      },
      DESKTOP_HUMAN_BALANCE_BASELINE,
    );
  }

  // Touch availability is a platform capability, not a balance divergence.
  assert.equal(MOBILE_HUMAN_GAMEPLAY_TUNING.touch.enabled, true);
  assert.equal(DESKTOP_HUMAN_GAMEPLAY_TUNING.touch.enabled, false);
  assert.equal(DESKTOP_AGENT_GAMEPLAY_TUNING.touch.enabled, false);
});

test("shared score validation bounds track the fastest baseline mechanics", () => {
  const tunings = Object.values(GAMEPLAY_TUNINGS);
  assert.equal(
    SHARED_CHAMPION_FIRE_INTERVAL_S,
    Math.min(...tunings.map((tuning) => 60 / tuning.buffs.rapidFireMaxRpm)),
  );
  for (const tuning of tunings) {
    assert.equal(tuning.waves.maxLiveEnemies, SHARED_CHAMPION_WAVE_ENEMY_COUNT);
  }
});

test("human fingerprint tracks human mechanics while the complete assault profile remains unchanged", () => {
  const actualFingerprint = createHash("sha256")
    .update(JSON.stringify(DESKTOP_HUMAN_BALANCE_BASELINE))
    .digest("hex")
    .slice(0, 12);

  assert.equal(actualFingerprint, GAMEPLAY_BALANCE_BASELINE_FINGERPRINT);
  assert.equal(createHash("sha256").update(JSON.stringify(DESKTOP_AGENT_GAMEPLAY_TUNING)).digest("hex"),
    "b221facd2fdc9dd6a64d26510abf7a018e6174851b441179e9c26320b1f4aaae", "Agent Assault r19");
  for (const tuning of [DESKTOP_HUMAN_GAMEPLAY_TUNING, MOBILE_HUMAN_GAMEPLAY_TUNING]) {
    assert.match(
      tuning.identity.tuningRevision,
      new RegExp(`-baseline-${actualFingerprint}-r\\d+$`),
      `${tuning.identity.profileId} must use the current baseline fingerprint in its run revision`,
    );
  }
});

test("validation reports unsafe numeric changes", () => {
  const invalid = structuredClone(DESKTOP_HUMAN_GAMEPLAY_TUNING) as unknown as GameplayTuning;
  (invalid.enemy.movement as { formationSpacingM: number }).formationSpacingM = 0;
  (invalid.enemy.combat as unknown as { damagePerHit: number }).damagePerHit = -1;
  (invalid.waves as unknown as { maxLiveEnemies: number }).maxLiveEnemies = 11;
  (invalid.buffs.openingDrop as { byKill: number }).byKill = 0;
  (invalid.buffs.openingDrop as { types: readonly string[] }).types = ["god_mode"];
  (invalid.buffs as unknown as { dropChancePerKill: number }).dropChancePerKill = 2;
  (invalid.buffs as { waveStartMinimumS: number }).waveStartMinimumS = 16;
  (invalid.buffs.selection.berserker as { stackedWeight: number }).stackedWeight = 1;
  (invalid.flow as unknown as { skipAvailableAfterS: number }).skipAvailableAfterS = 6;
  (invalid.touch.aimAssist as unknown as { enabled: boolean }).enabled = true;

  const errors = validateGameplayTuning(invalid);
  assert.ok(errors.includes("enemy.movement.formationSpacingM must be positive"));
  assert.ok(errors.includes("enemy.combat.damagePerHit must be positive"));
  assert.ok(errors.includes("waves.maxLiveEnemies is structural and must remain 10"));
  assert.ok(errors.includes("buffs.openingDrop.byKill must fall within the first wave"));
  assert.ok(errors.includes("buffs.openingDrop must offer offensive buffs"));
  assert.ok(errors.includes("buffs.dropChancePerKill must be in [0, 1]"));
  assert.ok(errors.includes("buffs.waveStartMinimumS cannot exceed standardDurationS"));
  assert.ok(errors.includes("Berserker waves and weights must be positive, nondecreasing integers"));
  assert.ok(errors.includes("flow.skipAvailableAfterS must be within the intermission"));
  assert.ok(errors.includes("touch.aimAssist.enabled is unsupported by the runtime"));
  assert.equal(Object.isFrozen(errors), true);
});

test("assault accelerates search and limits Berserker sustain without changing damage or human waves", () => {
  const a = DESKTOP_AGENT_GAMEPLAY_TUNING;
  const h = DESKTOP_HUMAN_GAMEPLAY_TUNING;
  assert.equal(a.enemy, h.enemy);
  assert.deepEqual(a.buffs, {
    ...h.buffs,
    selection: { rng: "seeded", recentExclusionCount: 2, carryAcrossWaves: true },
    standardDurationS: 12, waveStartMinimumS: 6, rushKillMultiplier: 2,
    fixedBerserker: false, killExtensionS: 0.5,
  });
  assert.deepEqual(a.player.economy, { ...h.player.economy, killHeal: 4, resetHealthEachWave: false, resetAmmoEachWave: false });
  assert.equal(a.flow.intermissionDurationS, 0);
  assert.equal(a.flow.autoAdvance, false);
  assert.equal(a.flow.showRoundSummary, false);
  assert.equal(a.waves.pressure.waveBands[0]?.searchStartS, 2);
  assert.deepEqual(a.waves.tierProgression.waveBands.map(band => band.tier), [1, 2, 3, 4, 5]);
  assert.deepEqual(a.waves.simultaneousAttackerLimitByTier.slice(1), [2, 3, 3, 4, 5]);
});
