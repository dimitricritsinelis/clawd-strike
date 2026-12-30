import { AGENT_HZ, AGENT_TICKS, AgentTurnBudget, MAX_ACTIONS, packControl, type VerifiedResult } from "../../apps/shared/agentRanked.js";
import { getWavesCleared, SHARED_CHAMPION_SCORE_RULESET } from "../../apps/shared/highScore.js";
import { Game } from "../../apps/client/src/runtime/game/Game.js";
import { applyCombatBuff, resolveCombatShot } from "../../apps/client/src/runtime/game/agentCombat.js";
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
const LIMIT = AGENT_TICKS * MAX_ACTIONS;
const DT = 1 / (AGENT_TICKS * AGENT_HZ);

type Result = VerifiedResult & { headshotsPerWave: number[] };

/**
 * Re-run the recorded controls against installed Bazaar physics. The request
 * handler validates the input schema. Only a complete run from spawn to death
 * or the time limit is eligible. No client-reported outcome enters the score.
 */
export function replayAgentRun(seed: number, actions: readonly AgentAction[]): Result | null {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 0xffffffff) return null;
  if (!actions.length || actions.length > MAX_ACTIONS) return null;
  // Reject an impossible recording before constructing the world. Never
  // repair the inputs and award a score for a different run.
  const turns = new AgentTurnBudget();
  for (const action of actions) {
    const yaw = packControl(action)[2];
    if (turns.limit(yaw) !== yaw) return null;
    turns.spend(yaw);
  }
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
  const buffs = new BuffManager(game.scene, { seed, tuning: tuning.buffs });
  game.setAgentSeed(seed);
  buffs.setAgentSeed(seed);
  buffs.setOnBuffActivated((type, context) => applyCombatBuff(game, tuning.buffs, type, context));
  buffs.setOnBuffExpired(type => applyCombatBuff(game, tuning.buffs, type, "expired"));
  game.setEnemyKillCallback((_name, headshot, position, index) => {
    game.onCombatBuffKill();
    pendingHeal += buffs.isBuffActive("vampire") ? tuning.buffs.vampireKillHeal : tuning.player.economy.killHeal;
    pendingAmmo += tuning.player.economy.killReserveAmmo;
    buffs.onEnemyDeath(index, position, game.getWaveNumber());
    const wave = getWavesCleared(stats.kills, SHARED_CHAMPION_SCORE_RULESET, tuning.identity);
    headshotsPerWave[wave] = (headshotsPerWave[wave] ?? 0) + Number(headshot);
    stats.recordKill(headshot);
  });
  game.installColliders(blockout, anchors, colliders as RuntimeColliderAabb[]);
  game.spawnEnemies();
  for (let tick = 0; tick < actions.length * AGENT_TICKS; tick++) {
    if (tick % AGENT_TICKS === 0) game.applyAgentAction(actions[tick / AGENT_TICKS]!);
    const from = game.getPlayerPosition();
    if (!buffs.isBuffActive("vampire")) game.decayOverheal(DT);
    game.update(DT);
    if (pendingHeal) game.restorePlayerHealth(pendingHeal, buffs.isBuffActive("vampire"));
    if (pendingAmmo) game.grantWeaponReserveAmmo(pendingAmmo);
    pendingHeal = pendingAmmo = 0;
    if (game.getIsDead() || tick + 1 === LIMIT) {
      if (Math.floor(tick / AGENT_TICKS) + 1 !== actions.length) return null;
      return {
        ticks: tick + 1, score: stats.score, kills: stats.kills, headshots: stats.headshots,
        headshotsPerWave, shotsFired: stats.shotsFired, shotsHit: stats.shotsHit,
        endReason: game.getIsDead() ? "death" : "time-up",
      };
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
