import assert from "node:assert/strict";
import test from "node:test";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { DESKTOP_HUMAN_GAMEPLAY_TUNING as tuning } from "../tuning/gameplayTuning";
import { Game } from "./Game";

function player() {
  return new Game({
    controlMode: "agent", gameplayTuning: tuning, mapId: "bazaar-map", seedOverride: 2,
    deferInputBindings: true, mountEl: {} as HTMLElement, createEnvironmentMap: () => null,
  });
}

test("Vampire fills a separate 50 HP reserve and normal healing never cuts it off", () => {
  const game = player();
  game.setOvershield(17);
  assert.equal(game.restorePlayerHealth(8), 0);
  assert.equal(game.restorePlayerHealth(30, true), 30);
  assert.equal(game.getPlayerHealth(), 130);
  assert.equal(game.restorePlayerHealth(60, true), 20);
  assert.equal(game.restorePlayerHealth(30, true), 0);
  assert.equal(game.getPlayerHealth(), 150);
  assert.equal(game.decayOverheal(0), 0);
  assert.equal(game.decayOverheal(.5), 5);
  assert.equal(game.restorePlayerHealth(8), 0);
  assert.equal(game.getPlayerHealth(), 145);
  assert.equal(game.decayOverheal(20), 45);
  assert.equal(game.getPlayerHealth(), 100);
  assert.equal(game.getOvershield(), 17);
});

test("the last Vampire kill carries into the next wave and never revives a lethal hit", () => {
  const game = player();
  game.restorePlayerHealth(30, true);
  game.setEnemyNewWaveCallback(() => {});
  game["enemyManager"]!["onNewWave"]!(2);
  assert.equal(game.getPlayerHealth(), 130);
  game["playerHealth"] = 0;
  game["isDead"] = true;
  assert.equal(game.restorePlayerHealth(30, true), 0);
  assert.equal(game.getPlayerHealth(), 0);
  game.restartRun();
  assert.equal(game.getPlayerHealth(), 100);
});

test("incoming fire spends Iron Skin before Vampire health and only effective healing reaches the cap", () => {
  const game = player();
  const world = new WorldColliders([], { x: -10, y: -10, w: 20, h: 20 });
  game["worldColliders"] = world;
  game["playerController"].setWorld(world);
  game.debugSetPlayerPose({ x: 0, y: 0, z: 0 }, 0);
  const enemies = game["enemyManager"]!;
  enemies.update = () => {};
  enemies.getPlayerHealthDelta = () => 20;
  game.restorePlayerHealth(60, true);
  game.setOvershield(30);
  game.update(.016);
  assert.equal(game.getOvershield(), 10);
  assert.equal(game.getPlayerHealth(), 150);
  game.update(.016);
  assert.equal(game.getOvershield(), 0);
  assert.equal(game.getPlayerHealth(), 140);
  assert.equal(game.restorePlayerHealth(30, true), 10);
  game.update(0);
  assert.equal(game.getPlayerHealth(), 150);
  game.update(.016);
  assert.equal(game.getPlayerHealth(), 130);
  assert.equal(game.decayOverheal(1), 10);
  assert.equal(game.getPlayerHealth(), 120);
});

test("reserve drains whole HP across frame rates and clears cleanly between pickups", () => {
  for (const fps of [30, 60, 144]) {
    const game = player();
    game.restorePlayerHealth(30, true);
    for (let i = 0; i < fps; i++) {
      game.decayOverheal(1 / fps);
      assert.ok(Number.isInteger(game.getPlayerHealth()));
    }
    assert.equal(game.getPlayerHealth(), 120);
    game.decayOverheal(.09);
    game.clearOverheal();
    assert.equal(game.getPlayerHealth(), 100);
    game.restorePlayerHealth(30, true);
    assert.equal(game.decayOverheal(.01), 0);
    assert.equal(game.getPlayerHealth(), 130);
  }
});
