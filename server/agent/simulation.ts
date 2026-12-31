import { AGENT_HZ, AGENT_TICKS, AgentTurnBudget, MAX_ACTIONS, SPRINT_ACTIONS, packControl, unpackControl, type VerifiedResult } from "../../apps/shared/agentRanked.js";
import { sha256Hex } from "../highScoreSecurity.js";
import { getWavesCleared, SHARED_CHAMPION_SCORE_RULESET } from "../../apps/shared/highScore.js";
import { Game } from "../../apps/client/src/runtime/game/Game.js";
import { advanceCourse, applyCombatBuff, killRecovery, resolveCombatShot } from "../../apps/client/src/runtime/game/agentCombat.js";
import { LocalRunStats } from "../../apps/client/src/runtime/game/LocalRunStats.js";
import { PlayerGait } from "../../apps/client/src/runtime/game/PlayerGait.js";
import type { AgentAction } from "../../apps/client/src/runtime/input/AgentAction.js";
import { BuffManager } from "../../apps/client/src/runtime/buffs/BuffManager.js";
import type { RuntimeColliderAabb } from "../../apps/client/src/runtime/sim/collision/WorldColliders.js";
import { parseAnchorsSpec, parseBlockoutSpec } from "../../apps/client/src/runtime/map/spec/parseMapSpec.js";
import { getGameplayTuning } from "../../apps/client/src/runtime/tuning/gameplayTuning.js";
import map from "../../apps/client/public/maps/bazaar-map/map_spec.json" with { type: "json" };
import colliders from "./colliders.json" with { type: "json" };

const blockout = parseBlockoutSpec(map);
const anchors = parseAnchorsSpec(map);
const tuning = getGameplayTuning("desktop-agent");
const DT = 1 / (AGENT_TICKS * AGENT_HZ);

type Result = VerifiedResult & { headshotsPerWave: number[] };
type Actions = readonly AgentAction[];

/**
 * Re-run the recorded controls against installed Bazaar physics. The request
 * handler validates the input schema. Only a complete run from spawn to death
 * or the time limit is eligible. No client-reported outcome enters the score.
 */
export function replayAgentRun(seed: number, actions: Actions): Result | null {
  return validRun(seed, actions) ? simulate(seed, actions).next().value : null;
}

// A single ticket can reuse its live world once. Eviction or a mismatch
// always falls back to a complete replay. Both paths check the entire tape.
export function createAgentReplay(): typeof replayAgentRun {
  let warm: { seed: number; prefix: string; world: ReturnType<typeof simulate> } | undefined;
  return (seed, actions) => {
    const previous = warm;
    warm = undefined;
    if (!validRun(seed, actions)) return null;
    if (previous && previous.seed === seed && actions.length > SPRINT_ACTIONS &&
        previous.prefix === sprintDigest(actions)) {
      return previous.world.next(actions).value;
    }
    const world = simulate(seed, actions);
    const step = world.next();
    if (!step.done) {
      const prefix = sprintDigest(actions);
      if (prefix) warm = { seed, prefix, world };
    }
    return step.value;
  };
}

function sprintDigest(actions: Actions): string | undefined {
  const controls = actions.slice(0, SPRINT_ACTIONS).map(packControl);
  // The API supplies unpacked integer tuples. Partial controls from local
  // callers can instead hold prior movement or fire and must replay cold.
  for (const [i, control] of controls.entries()) {
    const canonical = unpackControl(control);
    for (const key of Object.keys(canonical) as (keyof AgentAction)[]) {
      if (actions[i]![key] !== canonical[key]) return undefined;
    }
  }
  return sha256Hex(JSON.stringify(controls));
}

function validRun(seed: number, actions: Actions): boolean {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 0xffffffff) return false;
  if (!actions.length || actions.length > MAX_ACTIONS) return false;
  // Reject an impossible recording before constructing the world. Never
  // repair the inputs and award a score for a different run.
  const turns = new AgentTurnBudget();
  for (const action of actions) {
    const yaw = packControl(action)[2];
    if (turns.limit(yaw) !== yaw) return false;
    turns.spend(yaw);
  }
  return true;
}

function* simulate(seed: number, actions: Actions): Generator<Result, Result | null, Actions> {
  const stats = new LocalRunStats(tuning.identity);
  const gait = new PlayerGait();
  const headshotsPerWave: number[] = [];
  let pendingHeal = 0;
  let pendingAmmo = 0;
  let hearingTimer = 0;
  const game = new Game({
    simulationOnly: true, controlMode: "agent", gameplayTuning: tuning, mapId: blockout.mapId,
    seedOverride: null, createEnvironmentMap: () => null,
    onWeaponShot(shot) {
      game.reportPlayerGunshot();
      stats.recordShotFired();
      const { orbHit, result } = resolveCombatShot(game, buffs, shot);
      if (result?.hits.length) stats.recordShotHit();
      if (orbHit.hit) buffs.collectOrbAtIndex(orbHit.orbIndex);
    },
  });
  const buffs = new BuffManager(game.scene, { seed, tuning: tuning.buffs, canReach: point => game.canSeeImpact(point) });
  game.setAgentSeed(seed);
  buffs.setAgentSeed(seed);
  buffs.setOnBuffActivated((type, context) => applyCombatBuff(game, tuning.buffs, type, context));
  buffs.setOnBuffExpired(type => applyCombatBuff(game, tuning.buffs, type, "expired"));
  game.setEnemyKillCallback((_name, headshot, position, index) => {
    game.onCombatBuffKill();
    pendingHeal += killRecovery(game, buffs.isBuffActive("vampire"), tuning);
    pendingAmmo += tuning.player.economy.killReserveAmmo;
    buffs.onEnemyDeath(index, position, game.getWaveNumber());
    const wave = getWavesCleared(stats.kills, SHARED_CHAMPION_SCORE_RULESET, tuning.identity);
    headshotsPerWave[wave] = (headshotsPerWave[wave] ?? 0) + Number(headshot);
    stats.recordKill(headshot, true);
  });
  game.installColliders(blockout, anchors, colliders as RuntimeColliderAabb[]);
  game.spawnEnemies();
  const course = game.course!;
  for (let tick = 0; tick < actions.length * AGENT_TICKS; tick++) {
    if (tick % AGENT_TICKS === 0) game.applyAgentAction(actions[tick / AGENT_TICKS]!);
    const from = game.getPlayerPosition();
    if (!buffs.isBuffActive("vampire")) game.decayOverheal(DT);
    game.update(DT);
    if (pendingHeal) game.restorePlayerHealth(pendingHeal, buffs.isBuffActive("vampire"));
    if (pendingAmmo) game.grantWeaponReserveAmmo(pendingAmmo);
    pendingHeal = pendingAmmo = 0;
    advanceCourse(game, buffs, stats);
    // A qualifying sprint has its own receipt even if overtime is interrupted.
    const checkpoint = actions.length === SPRINT_ACTIONS && tick + 1 === SPRINT_ACTIONS * AGENT_TICKS;
    if (game.getIsDead() || course.expired || checkpoint) {
      if (Math.floor(tick / AGENT_TICKS) + 1 !== actions.length) return null;
      const receipt: Result = {
        ticks: tick + 1, score: stats.score, kills: stats.kills, headshots: stats.headshots,
        headshotsPerWave: [...headshotsPerWave], shotsFired: stats.shotsFired, shotsHit: stats.shotsHit,
        sprintScore: course.sprintScore ?? stats.score, qualified: course.overtime > 0,
        pace: [...course.pace], hunts: course.hunts, overtime: checkpoint ? 0 : course.overtime,
        endReason: game.getIsDead() ? "death" : "time-up",
      };
      if (!checkpoint || !receipt.qualified) return receipt;
      // Release the sprint inputs while suspended. Resume before gait and
      // buff updates for the final sprint tick, as in a continuous replay.
      actions = [];
      actions = yield receipt;
    }
    const pos = game.getPlayerPosition();
    gait.update(pos.x - from.x, pos.z - from.z, game.getYawPitchDeg().yaw * Math.PI / 180,
      DT, game.getGrounded(), game.getUnblockedSpeedMps());
    if (gait.stepSpeedMps <= .5) hearingTimer = 0;
    else if ((hearingTimer -= DT) <= 0) {
      hearingTimer = gait.stepSpeedMps > 4.5 ? .45 : .65;
      game.reportPlayerFootstep(gait.stepSpeedMps, game.isPlayerCrouched());
    }
    buffs.update(DT, pos);
    if (buffs.isBuffActive("health_boost") && game.getOvershield() <= 0) buffs.consumeBuff("health_boost");
  }
  return null;
}
