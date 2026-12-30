import assert from "node:assert/strict";
import test from "node:test";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { GAMEPLAY_TUNINGS } from "../tuning/gameplayTuning";
import { Game, type WeaponShotPayload } from "./Game";

function range(killOnShot = false, profile: keyof typeof GAMEPLAY_TUNINGS = "desktop-agent") {
  const rounds: WeaponShotPayload[] = [];
  const game = new Game({
    controlMode: profile === "desktop-agent" ? "agent" : "human", gameplayTuning: GAMEPLAY_TUNINGS[profile],
    mapId: "bazaar-map", seedOverride: 7, deferInputBindings: true, mountEl: {} as HTMLElement,
    createEnvironmentMap: () => null,
    onWeaponShot: shot => {
      rounds.push(shot);
      if (killOnShot) game.onCombatBuffKill();
    },
  });
  const world = new WorldColliders([
    { id: "floor", kind: "floor_slab", min: { x:-50, y:-1, z:-50 }, max: { x:50, y:0, z:50 } },
    { id: "wall", kind: "wall", min: { x:-50, y:0, z:-10 }, max: { x:50, y:5, z:-9 } },
  ], { x: -50, y: -50, w: 100, h: 100 });
  game["worldColliders"] = world;
  game["playerController"].setWorld(world);
  game.debugSetPlayerPose({ x: 0, y: 0, z: 0 }, 0);
  game["enemyManager"]!.update = () => {};
  return { game, rounds };
}

test("human Rush keeps its steady speed and refreshes a 1.5-second 8.4 m/s burst on either input", () => {
  for (const profile of ["desktop-human", "mobile-human"] as const) {
    const { game } = range(false, profile);
    if (profile === "desktop-human") {
      game.setPointerLocked(true);
      game["pressedKeys"].add("KeyD");
    } else {
      game.setMobileActive(true);
      game.feedMobileInput({ moveX: 1, moveZ: 0, lookDeltaX: 0, lookDeltaY: 0,
        fire: false, firePressed: false, jump: false, reload: false, crouch: false });
    }
    game.setAdrenalineRush(true);
    game.update(.1);
    assert.ok(Math.abs(game.getSpeedMps() - 7.2) < 1e-9);
    game.onCombatBuffKill();
    game.update(.1);
    assert.ok(Math.abs(game.getSpeedMps() - 8.4) < 1e-9);
    game.onCombatBuffKill();
    game.onCombatBuffKill();
    assert.equal(game.getRushRemainingS(), 1.5);
    const start = game.getPlayerPosition().x;
    for (let frame = 0; frame < 90; frame++) game.update(1 / 60);
    assert.ok(Math.abs(game.getPlayerPosition().x - start - 12.6) < 1e-8);
    game.update(1 / 60);
    assert.ok(Math.abs(game.getSpeedMps() - 7.2) < 1e-9);
  }
});

test("Assault Rush cuts ground inertia, refreshes at twice normal speed and ends on the simulation clock", () => {
  const { game } = range();
  game.setAdrenalineRush(true);
  game.applyAgentAction({ moveX: 1 });
  game.update(.01);
  assert.ok(Math.abs(game.getPlayerPosition().x - .072) < 1e-9);
  game.onCombatBuffKill();
  game.update(.1);
  assert.equal(game.getSpeedMps(), 12);
  assert.equal(game.getRushRemainingS(), 1.4);
  game.onCombatBuffKill();
  game.onCombatBuffKill();
  game.update(0);
  assert.equal(game.getRushRemainingS(), 1.5);
  game.setAdrenalineRush(true);
  for (let i = 0; i < 15; i++) game.update(.1);
  assert.equal(game.getSpeedMps(), 12);
  assert.equal(game.getRushRemainingS(), 0);
  game.update(.01);
  assert.ok(Math.abs(game.getSpeedMps() - 7.2) < 1e-9);
  game.applyAgentAction({ moveX: 0 });
  game.update(.01);
  assert.equal(game.getSpeedMps(), 0);
  game.onCombatBuffKill();
  game.setAdrenalineRush(false);
  game.onCombatBuffKill();
  assert.equal(game.getRushRemainingS(), 0);
  game.applyAgentAction({ moveX: 1 });
  game.update(.1);
  assert.equal(game.getSpeedMps(), 6);
});

test("Rush while running matches a standing shot exactly and retains airborne spread", () => {
  const runner = range(), still = range();
  runner.game.setAdrenalineRush(true);
  runner.game.onCombatBuffKill();
  runner.game.applyAgentAction({ moveX: 1 });
  runner.game.update(.01);
  assert.equal(runner.game.hasFirstShotAccuracy(), true);
  for (const { game } of [runner, still]) {
    game.applyAgentAction({ fire: true });
    for (let i = 0; i < 4; i++) game.update(.1);
  }
  assert.deepEqual(runner.rounds.map(r => r.direction), still.rounds.map(r => r.direction));
  assert.deepEqual(runner.game.getYawPitchDeg(), still.game.getYawPitchDeg());
  runner.game.applyAgentAction({ jump: true });
  runner.game.update(.1);
  assert.ok(runner.game["weaponSpreadDeg"] > 2.5);
});

test("Bloodlust accelerates the next round immediately, caps and reapplies without losing kills", () => {
  const { game, rounds } = range(true);
  game.setBloodlust(true);
  assert.equal(game.getBloodlustRpm(), 900);
  game.applyAgentAction({ fire: true });
  game.update(.01);
  assert.equal(game.getBloodlustRpm(), 1000);
  game.update(.06);
  assert.equal(game.getBloodlustRpm(), 1100);
  game.setBloodlust(true);
  assert.equal(game.getBloodlustRpm(), 1100);
  game.update(60 / 1100);
  assert.equal(game.getBloodlustRpm(), 1200);
  game.update(.1);
  assert.equal(game.getBloodlustRpm(), 1200);
  assert.deepEqual(rounds.map(s => Math.round(s.recoilScale! * 100)), [85, 70, 55, 40, 40]);
  assert.equal(game.getAmmoSnapshot().mag, 25);
  let duration = 0;
  game.setWeaponCallbacks({ onReloadStart: s => { duration = s; } });
  game.applyAgentAction({ fire: false, reload: true });
  game.update(.01);
  assert.equal(duration, 1.7 / 1.35);
  game.setBloodlust(false);
  game.onCombatBuffKill();
  assert.equal(game.getBloodlustRpm(), 0);
  game.setBloodlust(true);
  assert.equal(game.getBloodlustRpm(), 900);
});

test("Bottomless steadies each due round even across slow frames, then releases or expires", () => {
  const { game, rounds } = range();
  game.setWeaponFreeReloads(true);
  game.setBloodlust(true);
  for (let i = 0; i < 3; i++) game.onCombatBuffKill();
  game.applyAgentAction({ moveX: 1, fire: true });
  game.update(.01);
  for (let i = 0; i < 5; i++) {
    game.setWeaponFreeReloads(true);
    game.update(.1);
  }
  assert.deepEqual(rounds.map(s => Math.round(s.recoilScale! * 100)), [40,36,32,28,24,20,16,12,8,4,0]);
  assert.equal(game.getSteadyFireProgress(), 1);
  assert.equal(game.hasFirstShotAccuracy(), true);
  const aim = game.getYawPitchDeg();
  for (let i = 0; i < 5; i++) game.update(.1);
  assert.deepEqual(game.getYawPitchDeg(), aim);
  assert.equal(game["weaponSpreadDeg"], 0);
  assert.equal(game["weaponLastShotRecoilPitchDeg"], 0);
  assert.equal(rounds.at(-1)?.colliderId, "wall");
  assert.equal(game.getAmmoSnapshot().mag, 30);
  game.applyAgentAction({ fire: false });
  game.update(.01);
  assert.equal(game.getSteadyFireProgress(), 0);
  game.applyAgentAction({ fire: true });
  game.update(.05);
  assert.equal(rounds.at(-1)?.recoilScale, .4);
  game.update(.1);
  game.setWeaponFreeReloads(false);
  assert.equal(game.getSteadyFireProgress(), 0);
  game.update(.1);
  assert.equal(game.getAmmoSnapshot().mag, 28);
});

test("a wave reset carries active ramps, a retry removes them", () => {
  const { game } = range();
  const apply = () => {
    game.setWeaponFreeReloads(true);
    game.setBloodlust(true);
    game.setAdrenalineRush(true);
  };
  game.setEnemyNewWaveCallback(apply);
  apply();
  game.onCombatBuffKill();
  game.applyAgentAction({ fire: true });
  game.update(.01);
  game.update(.1);
  game.setFreezeInput(true);
  game.update(0);
  game["enemyManager"]!["onNewWave"]!(2);
  assert.equal(game.getSteadyFireProgress(), .2);
  assert.equal(game.getBloodlustRpm(), 1000);
  assert.equal(game.getRushRemainingS(), 1.39);
  game.restartRun();
  assert.equal(game.getSteadyFireProgress(), 0);
  assert.equal(game.getBloodlustRpm(), 0);
  assert.equal(game.getRushRemainingS(), 0);
});

for (const [weapon, rpm, ramp] of [
  ["ak47", 600, [900, 1000, 1100, 1200]],
  ["m4", 750, [975, 1050, 1125, 1200]],
  ["smg", 960, [1050, 1100, 1150, 1200]],
] as const) {
  test(weapon + " accelerates on every Bloodlust tier and restores its own cadence", () => {
    const { game, rounds } = range();
    game.setCombatKit({ weapon, squad: "british" });
    game.setBloodlust(true);
    for (const rate of ramp) {
      assert.equal(game.getBloodlustRpm(), rate);
      game.onCombatBuffKill();
    }
    game.setBloodlust(false);
    game.applyAgentAction({ fire: true });
    game.update(.01);
    game.update(60 / rpm - .001);
    assert.equal(rounds.length, 1);
    game.update(.001);
    assert.equal(rounds.length, 2);
    assert.ok(rounds.every(shot => shot.weapon === weapon));
  });
}
