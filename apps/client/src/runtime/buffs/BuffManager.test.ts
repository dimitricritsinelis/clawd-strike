import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Scene, Vector3 } from "three";
import { BuffManager, type BuffDropResult } from "./BuffManager";
import type { BuffActivationContext } from "./BuffManager";
import {
  BUFF_TYPES,
  type BuffType,
} from "./BuffTypes";
import { DeterministicRng } from "../utils/Rng";
import { getGameplayTuning } from "../tuning/gameplayTuning";

const PLAYER_POSITION = { x: 0, y: 0, z: 0 } as const;
const DROP_POSITION = { x: 10, y: 0, z: 10 } as const;

function makeManager(seed = 1): {
  manager: BuffManager;
  activations: BuffType[];
  expiries: BuffType[];
} {
  const manager = new BuffManager(new Scene(), { seed });
  const activations: BuffType[] = [];
  const expiries: BuffType[] = [];
  manager.setOnBuffActivated((type) => activations.push(type));
  manager.setOnBuffExpired((type) => expiries.push(type));
  return { manager, activations, expiries };
}

function runDropSequence(seed: number, killCount: number): BuffDropResult[] {
  const { manager } = makeManager(seed);
  return Array.from({ length: killCount }, (_, enemyIndex) => (
    manager.onEnemyDeath(enemyIndex, DROP_POSITION)
  ));
}

test("identifying a pickup follows the shooting ray without collecting it", () => {
  const { manager, activations } = makeManager();
  const camera = new PerspectiveCamera(65, 1, .1, 100);
  camera.position.y = 1;
  const forward = new Vector3(0, 0, -1);
  manager.debugSetOrbCount(1, PLAYER_POSITION, forward);
  assert.equal(manager.aimedOrb(camera, forward)?.getBuffType(), "speed_boost");
  assert.deepEqual(activations, []);
  camera.rotation.y = Math.PI;
  assert.equal(manager.aimedOrb(camera, forward), null);
  manager.collectOrbAtIndex(0);
  camera.rotation.y = 0;
  assert.equal(manager.aimedOrb(camera, forward), null);
  assert.deepEqual(activations, ["speed_boost"]);
});

// Regression: re-picking up an already-active buff only refreshed the timer.
// For Iron Skin that meant a shield already shot off was never restored — the
// player paid for a pickup that visibly did nothing.
test("re-picking up an active buff re-applies its effect, not just the timer", () => {
  const { manager, activations } = makeManager();

  manager.debugActivateBuff("health_boost");
  assert.deepEqual(activations, ["health_boost"]);

  const result = manager.debugActivateBuff("health_boost");
  assert.equal(result, "refreshed");
  assert.deepEqual(
    activations,
    ["health_boost", "health_boost"],
    "refreshing must re-fire the activation handler so the shield is restored",
  );
});

test("refreshing a buff restores its full duration", () => {
  const { manager } = makeManager();
  manager.debugActivateBuff("speed_boost");
  const full = manager.getActiveBuffs()[0]!.durationS;

  manager.update(4, { x: 0, y: 0, z: 0 });
  const partial = manager.getActiveBuffs()[0]!.remainingS;
  assert.ok(partial < full, `expected the timer to burn down, got ${partial}/${full}`);

  manager.debugActivateBuff("speed_boost");
  assert.equal(manager.getActiveBuffs()[0]!.remainingS, full);
});

test("wave reapplication is distinct from activation and pickup refresh", () => {
  const manager = new BuffManager(new Scene(), { seed: 4 });
  const contexts: BuffActivationContext[] = [];
  manager.setOnBuffActivated((_type, context) => contexts.push(context));

  manager.debugActivateBuff("health_boost");
  manager.debugActivateBuff("health_boost");
  manager.reapplyActiveBuffEffects();

  assert.deepEqual(contexts, ["activated", "refreshed", "reapplied"]);
});

test("crossing a wave boundary grants no buffs for uncollected drops", () => {
  const { manager, activations } = makeManager();
  for (let i = 0; i < 10; i++) {
    manager.onEnemyDeath(i, DROP_POSITION);
    manager.update(0.1, PLAYER_POSITION);
  }
  const before = manager.getWaveCarryoverSnapshot();
  assert.ok(before.orbCount > 0);
  manager.onNewWave();
  manager.reapplyActiveBuffEffects();
  assert.deepEqual(manager.getWaveCarryoverSnapshot(), before);
  assert.deepEqual(manager.getActiveBuffs(), []);
  assert.deepEqual(activations, []);
});

test("clearing buffs expires every active buff exactly once", () => {
  const { manager, expiries } = makeManager();

  manager.debugActivateBuff("speed_boost");
  manager.debugActivateBuff("rapid_fire");
  manager.clearAllBuffs();

  assert.deepEqual(expiries.sort(), ["rapid_fire", "speed_boost"]);
  assert.deepEqual(manager.getActiveBuffs(), []);
});

test("drop outcomes and buff choices are deterministic for a run seed", () => {
  const firstRun = runDropSequence(0x51a7, 40);
  const replay = runDropSequence(0x51a7, 40);
  const differentSeed = runDropSequence(0x51a8, 40);
  const injectedManager = new BuffManager(new Scene(), {
    rng: new DeterministicRng(0x51a7),
  });
  const injectedReplay = Array.from({ length: 40 }, (_, enemyIndex) => (
    injectedManager.onEnemyDeath(enemyIndex, DROP_POSITION)
  ));

  assert.deepEqual(replay, firstRun);
  assert.deepEqual(injectedReplay, firstRun, "an injected root RNG should reproduce the same streams");
  assert.notDeepEqual(
    differentSeed,
    firstRun,
    "a distinct seed should not replay the same 40-kill drop sequence",
  );
});

test("a seventh consecutive would-be miss is converted into a guaranteed drop", () => {
  // Seed 2's first seven tagged drop-roll values are all >= 0.15. The first
  // six therefore miss and the seventh proves the dry-streak safeguard, which
  // is what guarantees at least one drop inside every 10-kill wave.
  const { manager } = makeManager(2);
  const maxMisses = getGameplayTuning("desktop-human").buffs.pity.maxConsecutiveMisses;
  assert.equal(maxMisses, 6);
  const results = Array.from({ length: (maxMisses ?? 0) + 1 }, (_, enemyIndex) => (
    manager.onEnemyDeath(enemyIndex, DROP_POSITION)
  ));

  assert.deepEqual(
    results.slice(0, 6),
    Array.from({ length: 6 }, () => ({ dropped: false, forcedByPity: false })),
  );
  const forced = results[6]!;
  assert.equal(forced.dropped, true);
  if (!forced.dropped) assert.fail("the seventh kill should have dropped a buff");
  assert.equal(forced.forcedByPity, true);
  assert.equal(manager.getWaveCarryoverSnapshot().pendingOrbCount, 1);
});

test("drop variety excludes both of the two most recent buff types", () => {
  const drops = runDropSequence(0xdecafbad, 120)
    .filter((result): result is Extract<BuffDropResult, { dropped: true }> => result.dropped)
    .map((result) => result.type);

  // Pity alone forces one drop per 7 kills, so 120 kills cannot yield fewer than 17.
  assert.ok(drops.length >= 17, `pity protection should yield at least 17 drops, got ${drops.length}`);
  for (let index = 0; index < drops.length; index += 1) {
    assert.notEqual(drops[index], drops[index - 1], "consecutive drops repeated a buff type");
    assert.notEqual(drops[index], drops[index - 2], "a buff repeated within the last two drops");
  }
});

test("restarting clears pending orbs and restores the seeded drop sequence", () => {
  // Seed 2 misses six times, so the seventh kill forces a drop.
  const { manager } = makeManager(2);
  const initial = Array.from({ length: 7 }, (_, enemyIndex) => (
    manager.onEnemyDeath(enemyIndex, DROP_POSITION)
  ));
  assert.equal(manager.getWaveCarryoverSnapshot().pendingOrbCount, 1);

  manager.clearAllBuffs();
  manager.resetWaveProgress();

  assert.equal(manager.getWaveCarryoverSnapshot().pendingOrbCount, 0);
  const replay = Array.from({ length: 7 }, (_, enemyIndex) => (
    manager.onEnemyDeath(enemyIndex, DROP_POSITION)
  ));
  assert.deepEqual(replay, initial, "a fresh run should replay from the injected seed");
});

test("dt=0 pauses buffs and leaves dropped-orb spawns untouched", () => {
  const { manager } = makeManager(18);
  manager.debugActivateBuff("speed_boost");
  const drop = manager.onEnemyDeath(0, DROP_POSITION);
  assert.equal(drop.dropped, true, "seed 18 should begin with a natural drop");

  const before = manager.getWaveCarryoverSnapshot();
  assert.equal(before.pendingOrbCount, 1);
  manager.update(0, PLAYER_POSITION);
  const after = manager.getWaveCarryoverSnapshot();

  assert.deepEqual(after, before, "paused simulation must not spawn, collect or age buff state");
});

test("dropped orbs expire on the profile lifetime using simulation time", () => {
  const tuning = {
    ...getGameplayTuning("desktop-human").buffs,
    orbLifetimeS: 0.25,
  };
  const manager = new BuffManager(new Scene(), { seed: 18, tuning });
  const drop = manager.onEnemyDeath(0, DROP_POSITION);
  assert.equal(drop.dropped, true, "seed 18 should begin with a natural drop");

  manager.update(0.1, PLAYER_POSITION);
  assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 1);
  manager.update(0.14, PLAYER_POSITION);
  assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 1);
  manager.update(0, PLAYER_POSITION);
  assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 1, "paused time must not age the orb");
  manager.update(0.02, PLAYER_POSITION);
  assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 0);
});

test("active buffs and dropped-orb state carry across a wave boundary", () => {
  const { manager } = makeManager(18);
  manager.debugActivateBuff("rapid_fire");
  const drop = manager.onEnemyDeath(0, DROP_POSITION);
  assert.equal(drop.dropped, true);
  const before = manager.getWaveCarryoverSnapshot();

  manager.onNewWave();

  assert.deepEqual(manager.getWaveCarryoverSnapshot(), before);
});

test("a final drop remains on the ground until the player walks over it", () => {
  const { manager, activations } = makeManager(18);
  const drop = manager.onEnemyDeath(9, DROP_POSITION);
  assert.equal(drop.dropped, true);
  if (!drop.dropped) assert.fail("seed 18 should begin with a natural drop");

  manager.update(0, DROP_POSITION);
  manager.onNewWave();
  manager.reapplyActiveBuffEffects();
  manager.update(0.1, PLAYER_POSITION);
  assert.deepEqual(activations, []);
  assert.deepEqual(manager.getWaveCarryoverSnapshot(), {
    activeBuffs: [], orbCount: 1, pendingOrbCount: 0,
  });

  manager.update(0.1, DROP_POSITION);
  assert.deepEqual(activations, [drop.type]);
  assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 0);
  assert.equal(manager.isBuffActive(drop.type), true);
});

test("shooting a dropped orb collects it once and only after a direct hit", () => {
  const { manager, activations } = makeManager(18);
  const drop = manager.onEnemyDeath(0, DROP_POSITION);
  if (!drop.dropped) assert.fail("seed 18 should begin with a natural drop");
  manager.update(0.1, PLAYER_POSITION);
  assert.equal(manager.checkRaycastHit(0, 1, 0, 0, 0, 1, 20).hit, false);
  assert.equal(manager.checkRaycastHit(10, 1, 0, 0, 0, 1, 5).hit, false);
  assert.deepEqual(activations, []);
  const hit = manager.checkRaycastHit(10, 1, 0, 0, 0, 1, 20);
  if (!hit.hit) assert.fail("the orb should be in range");
  assert.equal(manager.collectOrbAtIndex(hit.orbIndex), drop.type);
  assert.equal(manager.collectOrbAtIndex(hit.orbIndex), null);
  assert.deepEqual(activations, [drop.type]);
});

test("collected effects can stack and expire independently", () => {
  const { manager, activations, expiries } = makeManager(18);
  manager.debugSetOrbCount(BUFF_TYPES.length, PLAYER_POSITION, { x: 0, y: 0, z: 1 });
  for (const type of BUFF_TYPES) {
    assert.equal(manager.collectOrbAtIndex(0), type);
  }
  assert.deepEqual(activations, BUFF_TYPES);
  assert.equal(manager.getActiveBuffs().length, BUFF_TYPES.length);
  manager.update(10, PLAYER_POSITION);
  assert.deepEqual(expiries.sort(), BUFF_TYPES.filter(type => type !== "health_boost").sort());
  assert.deepEqual(manager.getActiveBuffs().map(buff => buff.type), ["health_boost"]);
});

test("Iron Skin has no timer and ends only when its shield is consumed", () => {
  const { manager, expiries } = makeManager();
  manager.debugActivateBuff("health_boost");

  manager.update(600, PLAYER_POSITION);
  assert.deepEqual(manager.getActiveBuffs(), [{
    type: "health_boost",
    remainingS: 0,
    durationS: 0,
    persistent: true,
  }]);
  assert.deepEqual(expiries, []);

  manager.consumeBuff("health_boost");
  assert.equal(manager.isBuffActive("health_boost"), false);
  assert.deepEqual(expiries, ["health_boost"]);
});

test("a timed Iron Skin still expires when the profile disables persistence", () => {
  const tuning = { ...getGameplayTuning("desktop-human").buffs, shieldPersistsUntilBroken: false };
  const manager = new BuffManager(new Scene(), { seed: 1, tuning });
  manager.debugActivateBuff("health_boost");
  manager.update(tuning.standardDurationS, PLAYER_POSITION);
  assert.equal(manager.isBuffActive("health_boost"), false);
});

test("all profiles use the same drop sequence without automatic activations", () => {
  const baselineTuning = getGameplayTuning("desktop-human").buffs;
  const profileIds = ["desktop-human", "mobile-human", "desktop-agent"] as const;
  let baselineResults: BuffDropResult[] | null = null;

  for (const profileId of profileIds) {
    const tuning = getGameplayTuning(profileId).buffs;
    const manager = new BuffManager(new Scene(), { seed: 2, tuning });
    const resultCount = (tuning.pity.maxConsecutiveMisses ?? 0) + 1;
    const results = Array.from({ length: resultCount }, (_, enemyIndex) => (
      manager.onEnemyDeath(enemyIndex, DROP_POSITION)
    ));

    assert.equal(tuning, baselineTuning);
    assert.equal(results.at(-1)?.dropped, true, `${profileId} must retain pity protection`);
    manager.onNewWave();
    manager.update(0.1, PLAYER_POSITION);
    assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 1);
    assert.deepEqual(manager.getActiveBuffs(), []);

    baselineResults ??= results;
    assert.deepEqual(results, baselineResults);
  }
});

test("all twelve powers share the drop pool evenly across seeded rolls", () => {
  const drops = runDropSequence(238, 35_000).flatMap(result => result.dropped ? [result.type] : []);
  assert.equal(BUFF_TYPES.length, 12);
  for (const type of BUFF_TYPES) {
    const share = drops.filter(drop => drop === type).length / drops.length;
    assert.ok(Math.abs(share - 1 / BUFF_TYPES.length) < 0.015, `${type} received ${share} of drops`);
  }
});

test("live retries reset the drop history without looping the same pickups", t => {
  t.mock.method(Math, "random", () => .5);
  const manager = new BuffManager(new Scene(), { seed: null });
  const play = () => Array.from({ length: 40 }, (_, i) => manager.onEnemyDeath(i, DROP_POSITION));
  const first = play();
  manager.clearAllBuffs();
  manager.resetWaveProgress();
  assert.notDeepEqual(play(), first);
});

test("Berserker extends itself and all live timers per kill without refilling shields or cutting off bonus time", () => {
  const { manager, activations } = makeManager(2);
  manager.debugActivateBuff("vampire");
  manager.update(10, PLAYER_POSITION);
  manager.debugActivateBuff("health_boost");
  manager.debugActivateBuff("bullet_time");
  manager.update(3, PLAYER_POSITION);
  manager.debugActivateBuff("berserker");
  for (let i = 0; i < 3; i++) manager.onEnemyDeath(i, DROP_POSITION);
  const remaining = () => manager.getActiveBuffs().map(b => [b.type, b.remainingS]);
  assert.deepEqual(remaining(), [["health_boost", 0], ["bullet_time", 13], ["berserker", 16]]);
  assert.deepEqual(activations, ["vampire", "health_boost", "bullet_time", "berserker"]);
  manager.debugActivateBuff("bullet_time");
  manager.onNewWave();
  manager.update(0, PLAYER_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["bullet_time", 13], ["berserker", 16]]);
  manager.update(16, PLAYER_POSITION);
  manager.debugActivateBuff("aimbot");
  manager.onEnemyDeath(3, DROP_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["aimbot", 10]]);
});
