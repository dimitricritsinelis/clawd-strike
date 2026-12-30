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

test("two pickups in the same frame retain both effects across pause and expire once each", () => {
  const { manager, activations, expiries } = makeManager();
  manager.debugSetOrbCount(2, PLAYER_POSITION, new Vector3(0, 0, -1));
  assert.equal(manager.collectOrbAtIndex(0), "speed_boost");
  assert.equal(manager.collectOrbAtIndex(0), "rapid_fire");
  assert.equal(manager.collectOrbAtIndex(0), null);
  const active = manager.getActiveBuffs();
  assert.deepEqual(active.map(buff => buff.type), ["speed_boost", "rapid_fire"]);
  for (let i = 0; i < 120; i++) manager.update(0, PLAYER_POSITION);
  assert.deepEqual(manager.getActiveBuffs(), active);
  assert.deepEqual(activations, ["speed_boost", "rapid_fire"]);
  assert.deepEqual(expiries, []);
  manager.update(active[0]!.durationS, PLAYER_POSITION);
  assert.deepEqual(expiries, activations);
  assert.deepEqual(manager.getActiveBuffs(), []);
  manager.dispose();
});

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

test("the first regular orb is offensive by kill three, without granting it automatically", () => {
  const offered = new Set<BuffType>();
  const firstKills = new Set<number>();
  for (let seed = 1; seed <= 128; seed++) {
    const { manager, activations } = makeManager(seed);
    const first = Array.from({ length: 3 }, (_, i) => manager.onEnemyDeath(i, DROP_POSITION));
    const index = first.findIndex(result => result.dropped);
    const drop = first[index];
    if (!drop?.dropped) assert.fail("opening wave missed the guaranteed drop");
    offered.add(drop.type);
    firstKills.add(index + 1);
    assert.equal(manager.getWaveCarryoverSnapshot().pendingOrbCount, first.filter(r => r.dropped).length);
    assert.deepEqual(activations, []);
  }
  assert.deepEqual(firstKills, new Set([1, 2, 3]));
  assert.deepEqual(offered, new Set(["rapid_fire", "chain_lightning", "explosive_rounds"]));
});

test("after the opening drop the seventh consecutive miss still drops one orb, even across waves", () => {
  // Seed 2 rolls ten misses. Kill three forces the opening orb. Kill ten
  // must use the regular six-miss safeguard, even if the wave changes.
  const { manager } = makeManager(2);
  const opening = [0, 1, 2].map(i => manager.onEnemyDeath(i, DROP_POSITION));
  assert.deepEqual(opening.map(r => r.dropped), [false, false, true]);
  assert.equal(opening[2]!.forcedByPity, true);
  manager.onNewWave();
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
  assert.equal(manager.getWaveCarryoverSnapshot().pendingOrbCount, 2);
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
  // The first three rolls miss, so the opening orb is forced.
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

test("a new wave lifts short timers to ten seconds but leaves the Berserker clock and progress intact", () => {
  const { manager, activations, expiries } = makeManager(2);
  manager.debugActivateBuff("one_tap");
  manager.update(4, PLAYER_POSITION);
  manager.debugActivateBuff("god_mode");
  manager.debugActivateBuff("berserker");
  manager.debugActivateBuff("health_boost");
  manager.onEnemyDeath(0, DROP_POSITION);
  manager.update(10, PLAYER_POSITION);
  manager.debugActivateBuff("rapid_fire");
  manager.update(3, PLAYER_POSITION);
  const remaining = () => manager.getActiveBuffs().map(b => [b.type, b.remainingS]);
  assert.deepEqual(expiries, ["one_tap"]);
  assert.deepEqual(remaining(), [["god_mode", 2], ["berserker", 2], ["health_boost", 0], ["rapid_fire", 12]]);

  const before = manager.getActiveBuffs();
  const preview = manager.getNextWaveBuffs();
  assert.deepEqual(manager.getActiveBuffs(), before);
  manager.onNewWave();
  assert.deepEqual(manager.getActiveBuffs(), preview);
  assert.deepEqual(remaining(), [["god_mode", 10], ["berserker", 2], ["health_boost", 0], ["rapid_fire", 12]]);
  assert.equal(manager.getBerserkerKills(), 1);
  assert.deepEqual(activations, ["one_tap", "god_mode", "berserker", "health_boost", "rapid_fire"]);
  manager.update(10, PLAYER_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["rapid_fire", 2]]);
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
  for (const buff of manager.getActiveBuffs()) {
    if (buff.type !== "health_boost") {
      assert.equal(buff.durationS, 15);
      assert.equal(buff.remainingS, 15);
    }
  }
  manager.update(14.5, PLAYER_POSITION);
  assert.deepEqual(expiries, []);
  manager.update(.5, PLAYER_POSITION);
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
    const resultCount = tuning.openingDrop.byKill + (tuning.pity.maxConsecutiveMisses ?? 0) + 1;
    const results = Array.from({ length: resultCount }, (_, enemyIndex) => (
      manager.onEnemyDeath(enemyIndex, DROP_POSITION)
    ));

    if (profileId === "desktop-agent") {
      assert.deepEqual(tuning, {
        ...baselineTuning,
        selection: { rng: "seeded", recentExclusionCount: 2, carryAcrossWaves: true },
        standardDurationS: 12, waveStartMinimumS: 6, rushKillMultiplier: 2,
        fixedBerserker: false, killExtensionS: 0.5,
      });
    } else {
      assert.equal(tuning, baselineTuning);
    }
    assert.equal(results[2]?.forcedByPity, true);
    assert.equal(results.at(-1)?.forcedByPity, true, `${profileId} must retain pity protection`);
    manager.onNewWave();
    manager.update(0.1, PLAYER_POSITION);
    assert.equal(manager.getWaveCarryoverSnapshot().orbCount, 2);
    assert.deepEqual(manager.getActiveBuffs(), []);

    baselineResults ??= results;
    assert.deepEqual(results, baselineResults);
  }
});

test("all twelve powers share the opening wave pool evenly across seeded rolls", () => {
  const drops = runDropSequence(238, 35_000).flatMap(result => result.dropped ? [result.type] : []);
  assert.equal(BUFF_TYPES.length, 12);
  for (const type of BUFF_TYPES) {
    const share = drops.filter(drop => drop === type).length / drops.length;
    assert.ok(Math.abs(share - 1 / BUFF_TYPES.length) < 0.015, `${type} received ${share} of drops`);
  }
});

test("Berserker weights change eligible human drops only, preserving drop rolls and recent exclusions", () => {
  function sample(profile: "desktop-human" | "mobile-human" | "desktop-agent", wave: number, active?: BuffType) {
    const manager = new BuffManager(new Scene(), { seed: 42, tuning: getGameplayTuning(profile).buffs });
    if (active) manager.debugActivateBuff(active);
    const recent: BuffType[] = [];
    const drops: number[] = [];
    let eligible = 0;
    let berserkers = 0;
    for (let i = 0; i < 20000; i++) {
      const result = manager.onEnemyDeath(i, DROP_POSITION, wave);
      if (!result.dropped) continue;
      drops.push(i);
      assert.ok(!recent.includes(result.type));
      if (recent.length === 2 && !recent.includes("berserker")) {
        eligible++;
        if (result.type === "berserker") berserkers++;
      }
      recent.push(result.type);
      if (recent.length > 2) recent.shift();
    }
    return { drops, share: berserkers / eligible };
  }
  const control = sample("desktop-agent", 8, "berserker");
  assert.ok(Math.abs(control.share - 1 / 10) < .015);
  for (const profile of ["desktop-human", "mobile-human"] as const) {
    for (const [wave, active, expected] of [
      [4, "one_tap", 1 / 10], [5, "one_tap", 2 / 11], [7, "one_tap", 2 / 11],
      [8, undefined, 2 / 11], [8, "health_boost", 2 / 11], [8, "one_tap", 4 / 13],
    ] as const) {
      const { drops, share } = sample(profile, wave, active);
      assert.deepEqual(drops, control.drops);
      assert.ok(Math.abs(share - expected) < .015, `wave ${wave}, ${active}: ${share}`);
    }
    for (const wave of [1, 5, 8]) {
      const { drops, share } = sample(profile, wave, "berserker");
      assert.deepEqual(drops, control.drops);
      assert.equal(share, 0);
    }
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

test("human Berserker caps other timers at full without extending itself or refilling shields", () => {
  const { manager, activations } = makeManager(2);
  manager.debugActivateBuff("vampire");
  manager.update(15, PLAYER_POSITION);
  manager.debugActivateBuff("health_boost");
  manager.debugActivateBuff("bullet_time");
  manager.update(3, PLAYER_POSITION);
  manager.debugActivateBuff("berserker");
  const remaining = () => manager.getActiveBuffs().map(b => [b.type, b.remainingS]);
  manager.onEnemyDeath(0, DROP_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["bullet_time", 14], ["berserker", 15]]);
  for (let i = 1; i < 10; i++) manager.onEnemyDeath(i, DROP_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["bullet_time", 15], ["berserker", 15]]);
  assert.deepEqual(activations, ["vampire", "health_boost", "bullet_time", "berserker"]);
  manager.debugActivateBuff("bullet_time");
  manager.onNewWave();
  manager.update(0, PLAYER_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["bullet_time", 15], ["berserker", 15]]);
  manager.update(15, PLAYER_POSITION);
  manager.debugActivateBuff("aimbot");
  manager.onEnemyDeath(3, DROP_POSITION);
  assert.deepEqual(remaining(), [["health_boost", 0], ["aimbot", 15]]);
});

test("a duplicate human Berserker is consumed without resetting progress, replaying a pickup or refreshing time", () => {
  const { manager, activations } = makeManager();
  manager.debugActivateBuff("berserker");
  manager.onEnemyDeath(0, DROP_POSITION);
  manager.onEnemyDeath(1, DROP_POSITION);
  manager.update(14, PLAYER_POSITION);
  manager.debugSetOrbCount(BUFF_TYPES.length, DROP_POSITION, { x: 0, y: 0, z: 1 });
  assert.equal(manager.collectOrbAtIndex(BUFF_TYPES.indexOf("berserker")), "berserker");
  assert.equal(manager.getPerfSnapshot().orbCount, BUFF_TYPES.length - 1);
  assert.deepEqual(activations, ["berserker"]);
  assert.equal(manager.getActiveBuffs()[0]?.remainingS, 1);
  assert.equal(manager.getBerserkerKills(), 2);
  manager.onEnemyDeath(2, DROP_POSITION);
  manager.update(1, PLAYER_POSITION);
  assert.equal(manager.isBuffActive("berserker"), false);
  assert.equal(activations.length, 2, "the third kill still grants the bonus");
});

test("Berserker flies one missing offensive orb to the player after three kills per pickup", () => {
  const { manager } = makeManager(52);
  // Both players exclude active Berserker. Only one earns a bonus during this sequence.
  const control = new BuffManager(new Scene(), {
    seed: 52, tuning: { ...getGameplayTuning("desktop-human").buffs, berserkerBonusKills: 10 },
  });
  control.debugActivateBuff("berserker");
  const bonus: BuffType[] = [];
  manager.setOnBuffActivated((type, _context, orb) => {
    if (!orb?.berserkerBonus) return;
    assert.deepEqual(orb.getPosition(), { ...DROP_POSITION, y: 1 });
    bonus.push(type);
  });
  manager.debugActivateBuff("rapid_fire");
  manager.debugActivateBuff("explosive_rounds");
  manager.debugActivateBuff("berserker");
  for (let i = 0; i < 9; i++) {
    assert.deepEqual(manager.onEnemyDeath(i, DROP_POSITION), control.onEnemyDeath(i, DROP_POSITION));
    if (i === 1) {
      manager.onNewWave();
      manager.reapplyActiveBuffEffects();
    }
    manager.update(0, PLAYER_POSITION);
    if (i === 2) assert.equal(bonus.length, 0);
    manager.update(.016, PLAYER_POSITION);
    control.update(.016, PLAYER_POSITION);
    assert.equal(manager.getPerfSnapshot().orbCount, control.getPerfSnapshot().orbCount);
    assert.equal(bonus.length, i < 2 ? 0 : 1);
  }
  assert.deepEqual(bonus, ["chain_lightning"]);
  assert.equal(manager.getBerserkerKills(), 9);
  assert.equal(manager.debugActivateBuff("berserker"), "ignored");
  assert.equal(manager.getBerserkerKills(), 9);
  manager.update(15, PLAYER_POSITION);
  manager.debugActivateBuff("berserker");
  assert.equal(manager.getBerserkerKills(), 0);
  for (let i = 0; i < 5; i++) manager.onEnemyDeath(i, DROP_POSITION);
  manager.update(.016, PLAYER_POSITION);
  assert.equal(bonus.length, 2);
  manager.clearAllBuffs();
  manager.resetWaveProgress();
  assert.equal(manager.getBerserkerKills(), 0);
});

test("Berserker expires and retries without leaking partial or pending bonus progress", () => {
  const { manager } = makeManager();
  manager.debugActivateBuff("berserker");
  manager.onEnemyDeath(1, DROP_POSITION);
  manager.onEnemyDeath(2, DROP_POSITION);
  manager.update(17, PLAYER_POSITION);
  assert.equal(manager.getBerserkerKills(), 0);
  manager.debugActivateBuff("berserker");
  manager.onEnemyDeath(1, DROP_POSITION);
  manager.update(.01, PLAYER_POSITION);
  assert.deepEqual(manager.getActiveBuffs().map(b => b.type), ["berserker"]);
  manager.onEnemyDeath(2, DROP_POSITION);
  manager.onEnemyDeath(3, DROP_POSITION);
  manager.clearAllBuffs();
  manager.resetWaveProgress();
  manager.update(.01, PLAYER_POSITION);
  assert.deepEqual(manager.getWaveCarryoverSnapshot(), { activeBuffs: [], orbCount: 0, pendingOrbCount: 0 });
});

test("only assault Berserker can extend and refresh itself, preserving banked time", () => {
  for (const profile of ["desktop-agent", "desktop-human", "mobile-human"] as const) {
    const manager = new BuffManager(new Scene(), { tuning: getGameplayTuning(profile).buffs });
    manager.debugActivateBuff("one_tap");
    manager.debugActivateBuff("berserker");
    for (let kill = 0; kill < 3; kill++) manager.onEnemyDeath(kill, DROP_POSITION);
    const assault = profile === "desktop-agent";
    const expected = assault ? 13.5 : 15;
    assert.deepEqual(manager.getActiveBuffs().map(buff => buff.remainingS), [expected, expected]);
    assert.equal(manager.getBerserkerKills(), 3);
    assert.equal(manager.debugActivateBuff("berserker"), assault ? "refreshed" : "ignored");
    assert.equal(manager.getBerserkerKills(), assault ? 0 : 3);
    assert.deepEqual(manager.getActiveBuffs().map(buff => buff.remainingS), [expected, expected]);
    manager.dispose();
  }
});

test("ranked Agent drops repeat on the issued seed and never grant automatic aim", () => {
  const manager = new BuffManager(new Scene(), { seed: null, tuning: getGameplayTuning("desktop-agent").buffs });
  function sequence(seed: number) {
    manager.setAgentSeed(seed);
    manager.resetWaveProgress();
    const drops: BuffType[] = [];
    for (let i = 0; i < 600; i++) {
      const result = manager.onEnemyDeath(i, DROP_POSITION);
      if (result.dropped) drops.push(result.type);
    }
    manager.clearOrbs();
    return drops;
  }
  const first = sequence(738);
  assert.deepEqual(new Set(first), new Set(BUFF_TYPES.filter(type => type !== "aimbot")));
  assert.notDeepEqual(sequence(739), first);
  assert.deepEqual(sequence(738), first);
  assert.ok(runDropSequence(738, 600).some(drop => drop.dropped && drop.type === "aimbot"));
  manager.dispose();
});
