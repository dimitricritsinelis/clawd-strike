import type { SquadId } from "../combat/CombatKit";
import { resolvePlayerShot, type ShotBuffs } from "../combat/playerShot";
import { ENEMY_HEAD_CENTER_M, isEnemyHeadHeight } from "../combat/enemyHitZone";
import { raycastFirstHit } from "../sim/collision/raycastAabb";
import type { Ak47ShotEvent } from "../weapons/Ak47FireController";
import { ASSAULT_CALL_S, getAssaultStage } from "../../../../shared/agentAssault";
import { OVERTIME_SECONDS, SPRINT_SECONDS } from "../../../../shared/agentRanked";
import { getWaveEnemyCount, SHARED_CHAMPION_WAVE_ENEMY_COUNT as MAX_LIVE_ENEMIES } from "../../../../shared/highScore";
import { ENEMY_HEIGHT_M } from "./enemyDimensions";
import { clamp01 } from "../utils/math";
import { Mesh, PerspectiveCamera, Scene, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { computeListenerSpatial, createShotEnclosureSampler, type EnemyAk47ShotOptions, type WeaponAudio } from "../audio/WeaponAudio";
import { closestPass, footingAt } from "../audio/worldSounds";
import { RaiderCallsigns } from "./RaiderCallsigns";
import { RaiderFormation } from "./RaiderFormation";
import { assaultBurstSpacing } from "./AssaultTactics";
import { EnemyCalls } from "./EnemyCalls";
import type {
  RuntimeAnchorsSpec,
  RuntimeAuthoredSpawn,
  RuntimeBlockoutSpec,
  RuntimeBlockoutZone,
} from "../map/spec/types";
import { PLAYER_EYE_HEIGHT_M, PLAYER_HEIGHT_M, PLAYER_WIDTH_M } from "../sim/PlayerController";
import { intersectsAabb, setAabbFromFootPosition, type MutableAabb } from "../sim/collision/Aabb";
import { rayVsAabb } from "../sim/collision/rayVsAabb";
import type { WorldColliderEntry, WorldColliders } from "../sim/collision/WorldColliders";
import {
  DESKTOP_HUMAN_GAMEPLAY_TUNING,
  type GameplayTuning,
} from "../tuning/gameplayTuning";
import { DeterministicRng, deriveSubSeed, resolveRuntimeSeed } from "../utils/Rng";
import type { RuntimeSpawnId } from "../utils/UrlParams";
import {
  EnemyController,
  ENEMY_EYE_HEIGHT_M,
  ENEMY_HALF_WIDTH_M,
  ENEMY_MIN_NODE_RADIUS_M,
  clampEnemyTier,
  resolveEnemyTierProfile,
  type EnemyAabb,
  type EnemyDebugSnapshot,
  type EnemyDirective,
  type EnemyHitReaction,
  type EnemyId,
  type EnemyPerceptionEvent,
  type EnemyRole,
  type EnemyState,
  type EnemyShotImpact,
  type EnemyTarget,
} from "./EnemyController";
import type { EnemyNameplate, OverlapsHud } from "./EnemyNameplate";
import { EnemyProjectiles } from "./EnemyProjectiles";
import { EnemyVisual, type EnemyVisualHitReaction } from "./EnemyVisual";
import {
  buildTacticalGraph,
  findZoneForPoint,
  findNearestTacticalNode,
  findTacticalPath,
  type TacticalGraph,
  type TacticalLane,
  type TacticalNode,
} from "./TacticalGraph";
import { createLineOfSightScratch, hasLineOfSight } from "./enemyLineOfSight";
import { PerceptionRaycaster } from "./perceptionHits";
import type { SceneView } from "../../agent/sceneView";
import { agentScreen, screenCell, type AgentScreen, type ScreenCell, type ScreenTarget } from "../../agent/sight";

const PLAYER_HALF_WIDTH_M = PLAYER_WIDTH_M * 0.5;
const FIXED_SPAWN_JITTER_M = 1.5;
const ADAPTIVE_SPAWN_JITTER_M = 0.75;
const SCORE_IMPROVEMENT_THRESHOLD = 0.75;
const LONG_SIGHT_OVERWATCH_RANGE_M = 18;
const FINAL_SEARCH_COUNT = 3;
const FINAL_COMBAT_SEARCH_S = 15;
const RESERVE_PAIR_KILLS = 3;
const RESERVE_MIN_RANGE_M = 18;
const RESERVE_TARGET_RANGE_M = 22;
const RESERVE_MIN_SPACING_M = 4;
const HUNT_PAIR_INTERVAL_S = 5;
const VISIBLE_FALL_GRACE_S = 0.65;
const CONTACT_LIFETIME_S = 8;
const FOOTSTEP_LIFETIME_S = 3;
const RADIO_INTERVAL_S = 0.35;
const HELD_POSITION_S = 1.25;
const HUNT_MIN_OVERWATCH_RANGE_M = 1.8;
const ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M = [26, 24, 22, 20, 18] as const;
const ADAPTIVE_RESPAWN_EMERGENCY_DISTANCE_M = 0;
const ADAPTIVE_RESPAWN_MAX_VISIBLE_BOTS = 1;
const ADAPTIVE_RESPAWN_TIGHT_CLUSTER_M = 4;
const ADAPTIVE_RESPAWN_NEAR_CLUSTER_M = 7;
const INITIAL_SPAWN_MIN_PER_LANE = 2;
const INITIAL_SPAWN_TARGET_PER_LANE = 3;
const INITIAL_SPAWN_MAX_PER_LANE = 4;
const SPAWN_MIN_SEPARATION_M = ENEMY_HALF_WIDTH_M * 2 + 0.02;
const LIVE_BOT_MIN_SEPARATION_M = ENEMY_HALF_WIDTH_M * 2;
const LIVE_BOT_DEPENETRATION_PASSES = 3;
const TACTICAL_LANES: readonly TacticalLane[] = ["west", "main", "east"] as const;
const WALKABLE_ZONE_TYPES = new Set(["spawn_plaza", "main_lane_segment", "side_hall", "connector", "cut"]);
const SPAWN_SEARCH_DIRECTIONS = [
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
  { x: 0, z: -1 },
  { x: Math.SQRT1_2, z: Math.SQRT1_2 },
  { x: -Math.SQRT1_2, z: Math.SQRT1_2 },
  { x: -Math.SQRT1_2, z: -Math.SQRT1_2 },
  { x: Math.SQRT1_2, z: -Math.SQRT1_2 },
] as const;
const SPAWN_SEARCH_RING_FACTORS = [0, 0.35, 0.7, 1] as const;
const SPAWN_ZONE_MARGIN_M = ENEMY_HALF_WIDTH_M + 0.05;
const SPAWN_BOUNDS_MARGIN_M = ENEMY_HALF_WIDTH_M + 0.05;
const SPAWN_ELEVATION_EPSILON_M = 0.05;

/**
 * Full directive planning (node scoring, pathfinding, search-belief updates) is
 * far more expensive than steering/aim/fire, so each enemy re-plans on a
 * staggered ~6.7Hz cadence instead of every frame. New direct sight or taking
 * damage forces an immediate re-plan; between plans the cached directive only
 * has its per-frame sight flag and age refreshed.
 */
export const DIRECTIVE_PLAN_INTERVAL_S = 0.15;
/** Idle bots face the strongest zone belief; below this they fall back to the node's exposure yaw. */
const FOCUS_BELIEF_MIN = 0.16;
/** A belief zone this close to the bot's own node gives no useful facing. */
const FOCUS_BELIEF_MIN_DISTANCE_M = 6;

const STATE_COMMIT_S: Record<EnemyState, number> = {
  HOLD: 1.0,
  OVERWATCH: 1.0,
  ROTATE: 0.75,
  INVESTIGATE: 0.75,
  PEEK: 0.9,
  PRESSURE: 0.6,
  FALLBACK: 0.8,
  RELOAD: 0.8,
};

export type VisibleTarget = {
  id: string;
  yawOffsetDeg: number;
  pitchOffsetDeg: number;
  callingBackup?: true;
};

// Stable IDs seed movement, formations and voices independently of display names.
const ENEMY_SPAWN_CONFIG = [
  { id: "enemy_ghost", x: 4.75, z: 20 },
  { id: "enemy_viper", x: 45.25, z: 20 },
  { id: "enemy_wolf", x: 27, z: 41 },
  { id: "enemy_raven", x: 4.75, z: 45 },
  { id: "enemy_hawk", x: 45.25, z: 45 },
  { id: "enemy_cobra", x: 25, z: 59 },
  { id: "enemy_panther", x: 4.75, z: 60 },
  { id: "enemy_fox", x: 45.25, z: 60 },
  { id: "enemy_eagle", x: 25, z: 75 },
  { id: "enemy_lynx", x: 20, z: 75 },
] as const;

const ROLE_TEMPLATE: readonly EnemyRole[] = [
  "anchor",
  "anchor",
  "rifler",
  "rifler",
  "rifler",
  "rifler",
  "flanker",
  "flanker",
  "roamer",
  "roamer",
] as const;

if (ENEMY_SPAWN_CONFIG.length !== MAX_LIVE_ENEMIES) {
  throw new Error(`[enemy-manager] ENEMY_SPAWN_CONFIG length ${ENEMY_SPAWN_CONFIG.length} does not match MAX_LIVE_ENEMIES ${MAX_LIVE_ENEMIES}`);
}

if (ROLE_TEMPLATE.length !== MAX_LIVE_ENEMIES) {
  throw new Error(`[enemy-manager] ROLE_TEMPLATE length ${ROLE_TEMPLATE.length} does not match MAX_LIVE_ENEMIES ${MAX_LIVE_ENEMIES}`);
}

type ContactSource = "visual" | "footstep" | "gunshot" | "radio" | "hunt";

type BlackboardContact = {
  x: number;
  y: number;
  z: number;
  timeS: number;
  observedSinceS?: number;
  zoneId: string | null;
  lane: TacticalLane;
  radiusM: number;
  confidence: number;
  sourceEnemyId?: string;
  source: ContactSource;
  kind?: ContactSource;
  precise: boolean;
  shared: boolean;
};

type BlackboardState = {
  lastSeenPlayer: BlackboardContact | null;
  lastHeardPlayer: BlackboardContact | null;
  occupiedNodeIds: Map<string, string>;
  assignedRoleByEnemyId: Map<string, EnemyRole>;
  roleRankByEnemyId: Map<string, number>;
  currentTier: number;
};

type NodeSelection = {
  node: TacticalNode | null;
  score: number;
};

type DirectiveMemory = {
  state: EnemyState;
  targetNodeId: string | null;
  moveNodeId: string | null;
  fromNodeId: string | null;
  score: number;
  startedAtS: number;
  commitUntilS: number;
  hadDirectSight: boolean;
  finishSearch: SquadTask | undefined;
  cover: { point: { x: number; z: number }; dashAtS: number; untilS: number; reload: boolean; reason: string } | undefined;
};

type PressureProfile = {
  normalized: number;
  overwatchRangeM: number;
  flankBudget: number;
  sharedTrust: number;
  collapseWeight: number;
  commitScale: number;
  radioDelayScale: number;
  overdueCollapseS: number;
  searchRadiusBonusM: number;
  fullHunt: boolean;
};

type SharedContactReport = {
  targetEnemyId: string;
  deliverAtS: number;
  contact: BlackboardContact;
};

type SpawnRequest = {
  mode: "initial" | "respawn";
  playerPos?: { x: number; y: number; z: number } | null;
  playerSpawnId?: RuntimeSpawnId;
};

type SpawnPlacement = {
  spawnX: number;
  spawnY: number;
  spawnZ: number;
  nodeId: string | null;
  zoneId: string | null;
  lane: TacticalLane | null;
  nodeType: TacticalNode["nodeType"] | "authored";
  distanceToPlayerM: number | null;
  visibleToPlayer: boolean;
};

type SpawnFootprint = Pick<SpawnPlacement, "spawnX" | "spawnZ">;

type FinalizedSpawnPlacement = SpawnPlacement & {
  spawnDebug: EnemySpawnDebugSnapshot;
};

type SpawnValidation = {
  valid: boolean;
  spawnY: number;
  withinPlayableBounds: boolean;
  insideExpectedZone: boolean;
  actualZoneId: string | null;
  expectedZoneId: string | null;
  blockingColliderIds: string[];
};

type SpawnResolution = {
  spawnX: number;
  spawnY: number;
  spawnZ: number;
  zoneId: string | null;
  searchDistanceM: number;
  validation: SpawnValidation;
};

type SpawnSearchOptions = {
  expectedZoneId?: string | null;
  requireWalkableZone: boolean;
  occupiedPlacements?: readonly SpawnFootprint[];
};

type SpawnCorrectionKind = "none" | "same-lane-fallback" | "global-fallback";

type EnemySpawnDebugSnapshot = {
  spawnX: number;
  spawnY: number;
  spawnZ: number;
  actualZoneId: string | null;
  expectedZoneId: string | null;
  withinPlayableBounds: boolean;
  insideExpectedZone: boolean;
  blockingColliderIds: string[];
  elevated: boolean;
  valid: boolean;
  correctionKind: SpawnCorrectionKind;
  fallbackNodeId: string | null;
};

type AdaptiveSpawnCandidate = SpawnPlacement & {
  node: TacticalNode;
  nodeId: string;
  zoneId: string;
  lane: TacticalLane;
  nodeType: TacticalNode["nodeType"];
  distanceToPlayerM: number;
};

type PreparedSpawn = Pick<AdaptiveSpawnCandidate, "node" | "spawnX" | "spawnY" | "spawnZ">;

type RespawnPhase = {
  distanceFloorM: number;
  allowAdjacentZones: boolean;
  allowPlayerZone: boolean;
  maxVisibleBots: number;
};

type SearchPhase = "caution" | "probe" | "sweep" | "collapse" | "pinch";

type SearchBelief = {
  destination: TacticalNode;
  score: number;
  reason: string;
  phase: SearchPhase;
  taskKind: SquadTask["kind"];
};

type ZoneSearchState = {
  zoneId: string;
  belief: number;
  reason: string;
  lastClearedAtS: number | null;
};

type SquadTask = {
  enemyId: string;
  untilS: number;
  arrivedAtS?: number;
  entryId?: string;
  advancing?: boolean;
  kind: "hold" | "clear" | "contain" | "flank";
  zoneId: string;
  lane: TacticalLane;
  reason: string;
};

type ScoringMode = "caution" | "search" | "contain" | "collapse";

export type EnemySpawnTelemetry = {
  mode: "authored-fixed" | "adaptive";
  distanceFloorM: number | null;
  minDistanceToPlayerM: number | null;
  visibleCount: number;
  selectedNodeIds: string[];
  playerZoneId: string | null;
  usedAdjacentZoneFallback: boolean;
  usedVisibilityFallback: boolean;
  usedPlayerZoneEmergencyFallback: boolean;
  usedDistanceEmergencyFallback: boolean;
  correctedPlacements: number;
};

export type EnemyRayHit = {
  hit: true; enemyId: string; distance: number; hitX: number; hitY: number; hitZ: number; feetY: number;
};
export type EnemyHitResult = EnemyRayHit | { hit: false };

export type EnemyKillCallback = (
  name: string,
  isHeadshot: boolean,
  deathPos: { x: number; y: number; z: number },
  enemyIndex: number,
) => void;

/**
 * Render-only reaction for a hit: the bullet's own horizontal direction when
 * the shooter supplied it, else the line from the player to the enemy (the
 * only shooter that damages enemies). Null when there was no hit.
 */
export function resolveVisualHitReaction(
  reaction: EnemyHitReaction | null,
  enemyPos: Readonly<{ x: number; z: number }>,
  playerPos: Readonly<{ x: number; z: number }>,
): EnemyVisualHitReaction | null {
  if (!reaction) return null;
  const impact = reaction.impact;
  if (impact && Math.hypot(impact.dirX, impact.dirZ) > 1e-6) {
    return {
      dirX: impact.dirX, dirZ: impact.dirZ, headshot: reaction.headshot,
      hitX: impact.hitX, hitY: impact.hitY, hitZ: impact.hitZ,
      ...(impact.oneTap && { oneTap: true }),
    };
  }
  return { dirX: enemyPos.x - playerPos.x, dirZ: enemyPos.z - playerPos.z, headshot: reaction.headshot };
}

export type EnemyManagerDebugSnapshot = {
  waveNumber: number;
  waveElapsedS: number;
  tier: number;
  aliveCount: number;
  remainingCount: number;
  graphNodeCount: number;
  searchPhase: SearchPhase;
  topSearchZones: Array<{
    zoneId: string;
    score: number;
    reason: string;
    lastClearedAgeS: number | null;
  }>;
  squadTasks: SquadTask[];
  roleCounts: Record<EnemyRole, number>;
  lastSeenPlayer: BlackboardContact | null;
  lastHeardPlayer: BlackboardContact | null;
  occupiedNodeIds: string[];
  preventedFriendlyFireCount: number;
  lastSpawn: EnemySpawnTelemetry | null;
  enemies: EnemyDebugSnapshot[];
};

const NO_RESPAWN_BLOCKERS: readonly EnemyAabb[] = [];

function distanceSq(aX: number, aZ: number, bX: number, bZ: number): number {
  const dx = aX - bX;
  const dz = aZ - bZ;
  return dx * dx + dz * dz;
}

function distanceM(aX: number, aZ: number, bX: number, bZ: number): number {
  return Math.hypot(aX - bX, aZ - bZ);
}

function laneFromPosition(x: number): TacticalLane {
  if (x <= 14.5) return "west";
  if (x >= 35.5) return "east";
  return "main";
}

function safeCopyContact(contact: BlackboardContact | null): BlackboardContact | null {
  if (!contact) return null;
  return { ...contact };
}

function safeCopySpawnTelemetry(telemetry: EnemySpawnTelemetry | null): EnemySpawnTelemetry | null {
  if (!telemetry) return null;
  return {
    ...telemetry,
    selectedNodeIds: [...telemetry.selectedNodeIds],
  };
}

function zoneCenter(zone: { rect: { x: number; y: number; w: number; h: number } }): { x: number; z: number } {
  return {
    x: zone.rect.x + zone.rect.w * 0.5,
    z: zone.rect.y + zone.rect.h * 0.5,
  };
}

function createLaneUsageMap(): Map<TacticalLane, number> {
  return new Map(TACTICAL_LANES.map((lane) => [lane, 0]));
}

function zoneSearchSeedReason(phase: SearchPhase, source: string): string {
  return `${phase}:${source}`;
}

export function resolveEnemyTier(waveNumber: number, waveElapsedS: number): number {
  return resolveEnemyTierForTuning(
    waveNumber,
    waveElapsedS,
    DESKTOP_HUMAN_GAMEPLAY_TUNING,
  );
}

export function resolveEnemyTierForTuning(
  waveNumber: number,
  waveElapsedS: number,
  tuning: GameplayTuning,
): number {
  if (waveNumber <= 0) return 0;
  const progression = tuning.waves.tierProgression;
  const band = progression.waveBands.find((candidate) => (
    waveNumber >= candidate.minWave
    && (candidate.maxWaveInclusive === null || waveNumber <= candidate.maxWaveInclusive)
  )) ?? progression.waveBands[progression.waveBands.length - 1]!;
  const elapsedBonus = progression.elapsedTierBonusThresholdsS.reduce(
    (bonus, thresholdS) => bonus + (waveElapsedS >= thresholdS ? 1 : 0),
    0,
  );
  return clampEnemyTier(Math.min(progression.maxTier, band.tier + elapsedBonus));
}

export type EnemyPressureTiming = Readonly<{
  searchStartS: number;
  fullPressureS: number;
}>;

export function resolveEnemyPressureTiming(
  waveNumber: number,
  tuning: GameplayTuning,
): EnemyPressureTiming {
  const normalizedWave = Math.max(1, Math.trunc(waveNumber));
  const bands = tuning.waves.pressure.waveBands;
  const band = bands.find((candidate) => (
    normalizedWave >= candidate.minWave
    && (candidate.maxWaveInclusive === null || normalizedWave <= candidate.maxWaveInclusive)
  )) ?? bands[bands.length - 1]!;
  return {
    searchStartS: band.searchStartS,
    fullPressureS: band.fullPressureS,
  };
}

export function selectNextAttackTokenHolder(
  candidateIds: readonly string[],
  heldIds: ReadonlySet<string>,
  startIndex: number,
): Readonly<{ enemyId: string | null; nextIndex: number }> {
  if (candidateIds.length === 0) return { enemyId: null, nextIndex: 0 };
  const normalizedStart = ((Math.trunc(startIndex) % candidateIds.length) + candidateIds.length) % candidateIds.length;
  for (let offset = 0; offset < candidateIds.length; offset += 1) {
    const index = (normalizedStart + offset) % candidateIds.length;
    const enemyId = candidateIds[index]!;
    if (!heldIds.has(enemyId)) {
      return { enemyId, nextIndex: (index + 1) % candidateIds.length };
    }
  }
  return { enemyId: null, nextIndex: normalizedStart };
}

export function resolveFullHuntFirePermission(
  hasDirectSight: boolean,
  tuning: GameplayTuning,
): boolean {
  return tuning.enemy.combat.requiresDirectSightToFire ? hasDirectSight : true;
}

export class EnemyManager {
  private readonly scene: Scene;
  private readonly sharedLoader: GLTFLoader | null;
  private agentSeed: number | null = null;
  private readonly gameplayTuning: GameplayTuning;
  private controllers: EnemyController[] = [];
  private visuals: EnemyVisual[] = [];
  private squad: SquadId = "raiders";

  /** A full restart creates the next squad. Wave respawns reuse it. */
  setSquad(squad: SquadId): void {
    this.squad = squad;
  }
  private readonly nextFootstepAtS = new Float64Array(MAX_LIVE_ENEMIES);
  private nextHeardStepS = 0;
  private nextHeardShotS = 0;
  onEnemySound?: (kind: "footstep" | "gunshot", bearing: number) => void;
  private nameplatesVisible = true;
  private readonly labels: EnemyNameplate[] = [];
  private readonly labelSight = createLineOfSightScratch();
  private readonly labelBlockers: EnemyAabb[] = [];
  private visualsVisible = true;
  private readonly publicTargetIds = new WeakMap<EnemyController, string>();
  private readonly rankedSight = new Set<EnemyController>();
  private nextPublicTargetId = 1;
  private perceptionRaycaster?: PerceptionRaycaster;

  getVisibleTargets(camera: PerspectiveCamera, view: true | AgentScreen, image?: SceneView): ScreenTarget[];
  getVisibleTargets(camera: PerspectiveCamera): VisibleTarget[];
  getVisibleTargets(camera: PerspectiveCamera, view?: true | AgentScreen, image?: SceneView): (ScreenTarget | VisibleTarget)[] {
    const screen = view === true ? agentScreen(camera) : view;
    this.rankedSight.clear();
    const world = this.worldCollidersRef;
    if (!world || !this.visualsVisible) return [];
    camera.updateMatrixWorld(true);
    const raycaster = this.perceptionRaycaster ??= new PerceptionRaycaster();
    const observation = raycaster.beginObservation();
    let meshes: Mesh[] | undefined;
    raycaster.camera = camera;
    raycaster.layers.mask = camera.layers.mask;
    const point = new Vector3();
    const projected = new Vector3();
    const direction = new Vector3();
    const forward = camera.getWorldDirection(new Vector3());
    const cameraYaw = Math.atan2(-forward.x, -forward.z);
    const cameraPitch = Math.atan2(forward.y, Math.hypot(forward.x, forward.z));
    const scratch = createLineOfSightScratch();
    const blockers = this.controllers.filter((controller) => !controller.isDead()).map((controller) => controller.getAabb());
    // A falling corpse stays rendered for its death fall; it must not occlude.
    const deadVisuals = this.visuals.filter((_, index) => this.controllers[index]?.isDead());
    const targets: (ScreenTarget | VisibleTarget)[] = [];
    const firstSurface = image && new Vector3();
    for (let index = 0; index < this.controllers.length; index += 1) {
      const controller = this.controllers[index]!;
      const visual = this.visuals[index];
      if (controller.isDead() || !visual) continue;
      const bounds = controller.getAabb();
      // A single exposed point at a corner isn't a readable silhouette.
      // Managed controllers require two distinct samples of the visible mesh.
      // Manual practice retains its existing one-ray angular interface.
      let firstCell: ScreenCell | undefined;
      for (const heightFraction of screen ? [.6, .72, .9, .83] : [.6, .9]) {
        point.set((bounds.minX + bounds.maxX) / 2, bounds.minY + (bounds.maxY - bounds.minY) * heightFraction, (bounds.minZ + bounds.maxZ) / 2);
        projected.copy(point).project(camera);
        if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) continue;
        if (!hasLineOfSight(camera.position, 0, point, 0, world, blockers, scratch, bounds.id)) continue;
        direction.copy(point).sub(camera.position).normalize();
        raycaster.set(camera.position, direction);
        raycaster.near = camera.near;
        raycaster.far = camera.position.distanceTo(point) + ENEMY_HALF_WIDTH_M;
        // Empty corridors and fully covered opponents need no mesh walk.
        // Build a fresh list only after a live shot can reach this sample.
        const combatHit = this.checkRaycastHit(camera.position, direction, raycaster.far);
        if (!combatHit.hit || combatHit.enemyId !== bounds.id) continue;
        if (!meshes) {
          this.scene.updateMatrixWorld(true);
          const visible: Mesh[] = [];
          this.scene.traverseVisible(object => {
            if (object instanceof Mesh && object.layers.test(camera.layers)) visible.push(object);
          });
          meshes = visible;
        }
        const hit = raycaster.perceptionHits(meshes, observation).find((entry) => {
          const material = (entry.object as Mesh).material;
          const faceMaterial = Array.isArray(material) ? material[entry.face?.materialIndex ?? 0] : material;
          return faceMaterial?.visible && faceMaterial.opacity > 0
            && !deadVisuals.some((dead) => dead.ownsRenderedObject(entry.object));
        });
        if (!hit || !visual.ownsRenderedObject(hit.object)) continue;
        if (screen && !firstCell) {
          firstCell = screenCell(screen, projected, camera.aspect) ?? undefined;
          firstSurface?.copy(hit.point);
          continue;
        }
        if (this.ranked) this.rankedSight.add(controller);
        let id = this.publicTargetIds.get(controller);
        if (!id) {
          id = `target-${this.nextPublicTargetId++}`;
          this.publicTargetIds.set(controller, id);
        }
        const target = {
          id,
          ...(this.assaultCall?.caller === controller ? { callingBackup: true as const } : {}),
        };
        if (firstCell) {
          if (image && firstSurface) {
            image.surface(firstSurface, .22, controller.isFiring() ? 2 : 1);
            image.surface(hit.point, .18, target.callingBackup ? 7 : 2);
          }
          targets.push({ ...target, ...firstCell });
        } else {
          const yawDelta = cameraYaw - Math.atan2(-direction.x, -direction.z);
          targets.push({
            ...target,
            yawOffsetDeg: Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta)) * 180 / Math.PI,
            pitchOffsetDeg: (Math.atan2(direction.y, Math.hypot(direction.x, direction.z)) - cameraPitch) * 180 / Math.PI,
          });
        }
        break;
      }
    }
    return targets;
  }

  setNameplatesVisible(visible: boolean): void {
    this.nameplatesVisible = visible;
    if (!visible) for (const visual of this.visuals) visual.nameSprite.visible = false;
  }

  layoutNameplates(camera: PerspectiveCamera, viewportHeight: number, overlapsHud?: OverlapsHud): void {
    if (!this.nameplatesVisible || !this.visualsVisible) return;
    camera.updateMatrixWorld();
    const labels = this.labels;
    labels.length = 0;
    const ranked = this.ranked;
    const world = this.worldCollidersRef;
    const blockers = this.labelBlockers;
    blockers.length = 0;
    for (const enemy of this.controllers) {
      if (!enemy.isDead()) blockers.push(enemy.getAabb());
    }
    for (let i = 0; i < this.visuals.length; i++) {
      const label = this.visuals[i]!.nameSprite;
      const enemy = this.controllers[i]!;
      if (enemy.isDead() || (ranked && !this.rankedSight.has(enemy))) label.visible = false;
      else if (label.projectLabel(camera, viewportHeight)) {
        // The public observation admits ranked markers only after the mesh
        // is visible. Recheck cheap combat cover on every frame so a newly
        // blocked name or radio V cannot linger until the next decision.
        const pos = enemy.getPosition();
        const exposed = world && (
          hasLineOfSight(camera.position, 0, pos, enemy.getHeightM() * .9, world, blockers, this.labelSight, enemy.id)
          || hasLineOfSight(camera.position, 0, pos, enemy.getHeightM() * .6, world, blockers, this.labelSight, enemy.id)
        );
        if (ranked && !exposed) continue;
        label.setExposure(!!exposed, this.assaultCall?.caller === enemy);
        labels.push(label);
      }
    }
    // Keep every V, but let reachable targets claim space before covered ones.
    labels.sort((a, b) => Number(b.exposed) - Number(a.exposed) || a.depth - b.depth);
    for (const label of labels) label.place(labels, viewportHeight * camera.aspect, overlapsHud);
  }

  setVisualsVisible(visible: boolean): void {
    this.visualsVisible = visible;
    for (const visual of this.visuals) visual.setRenderVisible(visible);
  }
  private weaponAudio: WeaponAudio | null = null;
  private enemyCalls = new EnemyCalls();
  private callsigns = new RaiderCallsigns();
  private readonly formation = new RaiderFormation();
  private readonly audioLosScratch = createLineOfSightScratch();
  private shotEnclosure?: (x: number, z: number) => number;
  /** Main camera used to pan enemy gunshots; null keeps them centred. */
  private audioListener: { matrixWorld: { elements: ArrayLike<number> } } | null = null;
  private onEnemyKilled: EnemyKillCallback | null = null;

  private readonly deathFadeStarted = new Map<number, number>();
  private waveNames: readonly string[] = [];
  private readonly reserveIndexByEnemyId = new Map<string, number>();
  private reserves = 0;
  private readonly assault: boolean;
  private huntZoneId: string | null = null;
  private reportedPosition: BlackboardContact | null = null;
  private nextHuntPairS = 0;
  private pressureStep = 0;
  private assaultKills = 0;
  private assaultArrivals = 0;
  private assaultCall: { caller: EnemyController; endS: number; zoneId: string } | null = null;
  private onAssaultCall?: (event: "started" | "interrupted" | "completed") => void;
  private nextPairS = 0;
  private nextCallS = 0;
  private backupZone: string | null = null;
  private backupDue = false;
  private waveSeed = 0;
  private preparedSpawns: PreparedSpawn[] | null = null;
  private waveNumber = 0;
  private waveRespawnTimer: number | null = null;
  private waveElapsedS = 0;
  private worldCollidersRef: WorldColliders | null = null;
  private onNewWave: ((wave: number) => void) | null = null;
  private tacticalGraph: TacticalGraph | null = null;
  private calloutMap: RuntimeBlockoutSpec | null = null;
  private authoredEnemySpawns: RuntimeAuthoredSpawn[] = [];
  private tacticalMapId = "bazaar-map";
  private lastSpawnTelemetry: EnemySpawnTelemetry | null = null;
  private searchPhase: SearchPhase = "caution";
  private closingWave = false;
  private loneSurvivor = false;
  private readonly lastReportAtS = new Map<string, number>();
  private assumedPlayerSpawnZoneId: string | null = null;
  private debugPlayerIntelSuppressedUntilS = 0;

  private readonly aabbScratch: EnemyAabb[] = [];
  private readonly targetPool: EnemyTarget[];
  private readonly targetsScratch: EnemyTarget[] = [];
  private currentPlayerHeightM = PLAYER_HEIGHT_M;
  private currentPlayerEyeHeightM = PLAYER_EYE_HEIGHT_M;
  private readonly playerAabb: EnemyAabb = {
    id: "player",
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
  };
  private readonly spawnValidationAabb: MutableAabb = {
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
  };
  private readonly spawnCollisionScratch: WorldColliderEntry[] = [];
  private playerHealthDelta = 0;
  private godMode = false;
  private preventedFriendlyFireCount = 0;
  private readonly spawnDebugByEnemyId = new Map<string, EnemySpawnDebugSnapshot>();

  private readonly blackboard: BlackboardState = {
    lastSeenPlayer: null,
    lastHeardPlayer: null,
    occupiedNodeIds: new Map<string, string>(),
    assignedRoleByEnemyId: new Map<string, EnemyRole>(),
    roleRankByEnemyId: new Map<string, number>(),
    currentTier: 0,
  };

  private readonly lastDirectiveByEnemyId = new Map<string, EnemyDirective>();
  private readonly directiveMemoryByEnemyId = new Map<string, DirectiveMemory>();
  private readonly nextPlanAtSByEnemyId = new Map<string, number>();
  private readonly healthAtLastPlanByEnemyId = new Map<string, number>();
  private readonly localKnowledgeByEnemyId = new Map<string, BlackboardContact>();
  private readonly sharedKnowledgeByEnemyId = new Map<string, BlackboardContact>();
  private readonly pendingSharedReports: SharedContactReport[] = [];
  private readonly zoneSearchStateByZoneId = new Map<string, ZoneSearchState>();
  private readonly squadTaskByEnemyId = new Map<string, SquadTask>();
  private readonly openingOrders = new Map<string, { target: TacticalNode; startS: number; untilS?: number; hunt?: boolean }>();
  private readonly respawnLosScratch = createLineOfSightScratch();
  private readonly tacticalPathCache = new Map<string, readonly string[]>();
  private readonly zoneDistanceCache = new Map<string, Map<string, number>>();
  private framePressureProfile: PressureProfile | null = null;
  private readonly attackTokenHolders = new Set<string>();
  private readonly startedAttackTokenHolders = new Set<string>();
  private nextAttackTokenCandidateIndex = 0;
  private nextAttackTokenGrantAtS: number | null = 0;
  private readonly lastPlayerPosition = { x: 0, y: 0, z: 0 };
  private readonly viewerEye = new Vector3();
  private hasLastPlayerPosition = false;

  constructor(
    scene: Scene,
    gameplayTuning: GameplayTuning = DESKTOP_HUMAN_GAMEPLAY_TUNING,
    simulationOnly = false,
    private readonly headlessAgent = false,
  ) {
    this.scene = scene;
    this.gameplayTuning = gameplayTuning;
    this.assault = gameplayTuning.identity.profileId === "desktop-agent";
    if (gameplayTuning.waves.maxLiveEnemies !== MAX_LIVE_ENEMIES) {
      throw new Error(
        `[enemy-manager] tuning requests ${gameplayTuning.waves.maxLiveEnemies} enemies, runtime owns ${MAX_LIVE_ENEMIES}`,
      );
    }
    this.projectiles = new EnemyProjectiles(gameplayTuning, bearing =>
      this.handlePlayerHit(bearing, gameplayTuning.enemy.combat.damagePerHit));
    this.sharedLoader = simulationOnly ? null : new GLTFLoader();
    this.targetPool = Array.from({ length: MAX_LIVE_ENEMIES + 1 }, () => ({
      id: "",
      team: "enemy",
      position: { x: 0, y: 0, z: 0 },
      health: 0,
      aimHeightM: ENEMY_EYE_HEIGHT_M,
    }));
    this.targetPool[0]!.id = "player";
    this.targetPool[0]!.team = "player";
  }

  onPlayerHit: ((bearing: number, damage: number) => void) | null = null;
  readonly projectiles: EnemyProjectiles;
  private readonly previousPlayerAabb = { ...this.playerAabb };
  private handlePlayerHit(bearing: number, damage: number): void {
    // Both hitscan and slow rounds sample the shield on the contact frame.
    const dealt = this.godMode ? 0 : damage;
    this.playerHealthDelta += dealt;
    this.onPlayerHit?.(bearing, dealt);
  }

  private readonly handleEnemyShot = (targetId: string, damage: number, x: number, z: number): void => {
    if (targetId === "player") {
      // Fixed world bearing from the shot, never track a shooter after impact.
      this.handlePlayerHit(Math.atan2(x - this.lastPlayerPosition.x, this.lastPlayerPosition.z - z), damage);
    } else {
      this.preventedFriendlyFireCount += 1;
    }
  };

  private readonly handlePerception = (event: EnemyPerceptionEvent): void => {
    if (this.isPlayerIntelSuppressed()) return;
    if (event.kind !== "seen-player") return;
    const pressureProfile = this.framePressureProfile;
    if (!pressureProfile) return;
    const contact = this.createContactEstimate(event.position, "visual", 1.2, 1.0, event.enemyId, true, false);
    this.blackboard.lastSeenPlayer = contact;
    this.storeKnowledge(this.localKnowledgeByEnemyId, event.enemyId, contact);
    this.queueSharedContactReports(event.enemyId, contact, pressureProfile);
  };

  setAudio(audio: WeaponAudio, listener: { matrixWorld: { elements: ArrayLike<number> } } | null = null): void {
    this.weaponAudio = audio;
    this.audioListener = listener;
  }

  setAgentSeed(seed: number): void {
    this.agentSeed = seed;
    // The callsign drives posture and uniform fit. A different silhouette
    // can hide a target behind it. Rewind this independent stream for each
    // managed attempt, including retries that reuse the visual pool.
    if (this.assault) this.callsigns = new RaiderCallsigns(deriveSubSeed(seed, "raider-appearance"));
    this.rankedSight.clear();
  }

  private get ranked(): boolean {
    return this.assault && this.agentSeed !== null;
  }

  // A fast opening streak cannot skip the initial aiming window.
  private get managedDuels(): boolean {
    return this.ranked && this.waveElapsedS >= 20 && this.blackboard.currentTier >= 2;
  }

  private get assaultTempo(): number {
    return 1 + .12 * this.pressureStep;
  }

  // A sighting or audible gunshot must reach a living squadmate first.
  // Radio copies can arrive late or out of order. Count each source event
  // once and forget an old position when the shooter relocates or goes quiet.
  private noteReportedPosition(report: BlackboardContact): void {
    const last = this.reportedPosition;
    if (last && report.timeS <= last.timeS) return;
    if (last && report.timeS - last.timeS <= CONTACT_LIFETIME_S && report.zoneId === last.zoneId
        && last.x === report.x && last.z === report.z) {
      last.timeS = report.timeS;
    } else this.reportedPosition = { ...report, observedSinceS: report.timeS };
  }

  private get heldApproach(): boolean {
    const contact = this.reportedPosition;
    // Only change the approach after three reinforcement cycles at the same
    // reported landmark. Leave the active fight over the public hunt alone.
    return !!contact && contact.zoneId !== this.huntZoneId && this.waveElapsedS - contact.timeS <= CONTACT_LIFETIME_S
      && contact.timeS - (contact.observedSinceS ?? contact.timeS) >= 3 * HUNT_PAIR_INTERVAL_S;
  }

  /** Raiders can contest the advertised room even without a player sighting. */
  setHuntZone(zoneId: string | null): void {
    if (zoneId === this.huntZoneId) return;
    this.huntZoneId = zoneId;
    this.nextHuntPairS = 0;
    for (const [id, order] of this.openingOrders) {
      if (order.hunt) this.openingOrders.delete(id);
    }
    // A quiet street produces no casualties and therefore no new reserves.
    // When the destination rotates, send nearby idle patrols ahead on foot.
    // Leave radio orders, active contacts and the opening rush intact.
    if (!this.ranked || !zoneId || !this.tacticalGraph || this.waveElapsedS < 1) return;
    const room = this.tacticalGraph.zoneById.get(zoneId);
    if (!room) return;
    const center = zoneCenter(room);
    const idle: { slot: number; distance: number }[] = [];
    for (const [slot, bot] of this.controllers.entries()) {
      if (bot.isDead() || bot.hasDirectSight() || bot.isReloading() || this.assaultCall?.caller === bot) continue;
      if ((this.openingOrders.get(bot.id)?.untilS ?? 0) > this.waveElapsedS) continue;
      const pos = bot.getPosition();
      idle.push({ slot, distance: distanceM(pos.x, pos.z, center.x, center.z) });
    }
    idle.sort((a, b) => a.distance - b.distance);
    if (idle.length >= 2) this.dispatchAssaultPair(idle[0]!.slot, idle[1]!.slot, zoneId, true);
  }

  setKillCallback(cb: EnemyKillCallback): void {
    this.onEnemyKilled = cb;
  }

  setAssaultCallCallback(callback: (event: "started" | "interrupted" | "completed") => void): void {
    this.onAssaultCall = callback;
  }

  getAssaultStatus() {
    return {
      stage: getAssaultStage(this.assaultKills, this.waveElapsedS),
      alive: this.getRemainingCount(),
      callRemainingS: this.assaultCall ? Math.max(0, this.assaultCall.endS - this.waveElapsedS) : 0,
    };
  }

  setNewWaveCallback(cb: (wave: number) => void): void {
    this.onNewWave = cb;
  }

  setTacticalContext(blockout: RuntimeBlockoutSpec, anchors: RuntimeAnchorsSpec | null): void {
    this.calloutMap = blockout;
    if (this.sharedLoader) this.shotEnclosure = createShotEnclosureSampler(blockout);
    this.tacticalMapId = blockout.mapId;
    this.tacticalGraph = buildTacticalGraph(blockout, anchors);
    this.preparedSpawns = null;
    this.tacticalPathCache.clear();
    this.zoneDistanceCache.clear();
    this.authoredEnemySpawns = (blockout.authoredSpawns ?? [])
      .filter((spawn) => spawn.kind === "enemy")
      .slice(0, MAX_LIVE_ENEMIES);
    this.initializeSearchState();
  }

  getWaveNumber(): number {
    return this.waveNumber;
  }

  getWaveElapsedS(): number {
    return this.waveElapsedS;
  }

  getDebugSnapshot(): EnemyManagerDebugSnapshot {
    const roleCounts: Record<EnemyRole, number> = {
      anchor: 0,
      rifler: 0,
      flanker: 0,
      roamer: 0,
    };
    const topSearchZones = Array.from(this.zoneSearchStateByZoneId.values())
      .sort((a, b) => b.belief - a.belief || a.zoneId.localeCompare(b.zoneId))
      .slice(0, 5)
      .map((zone) => ({
        zoneId: zone.zoneId,
        score: Number(zone.belief.toFixed(3)),
        reason: zone.reason,
        lastClearedAgeS: zone.lastClearedAtS === null ? null : Number((this.waveElapsedS - zone.lastClearedAtS).toFixed(2)),
      }));
    const squadTasks = Array.from(this.squadTaskByEnemyId.values())
      .sort((a, b) => a.enemyId.localeCompare(b.enemyId))
      .map((task) => ({ ...task }));
    const enemies = this.controllers
      .filter((controller) => !controller.isDead())
      .map((controller) => ({
        ...controller.getDebugSnapshot(),
        spawnValidation: this.spawnDebugByEnemyId.get(controller.id) ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

    for (const enemy of enemies) {
      roleCounts[enemy.role] += 1;
    }

    return {
      waveNumber: this.waveNumber,
      waveElapsedS: this.waveElapsedS,
      tier: this.blackboard.currentTier,
      aliveCount: enemies.length,
      remainingCount: enemies.length + this.reserves,
      graphNodeCount: this.tacticalGraph?.nodes.length ?? 0,
      searchPhase: this.searchPhase,
      topSearchZones,
      squadTasks,
      roleCounts,
      lastSeenPlayer: safeCopyContact(this.blackboard.lastSeenPlayer),
      lastHeardPlayer: safeCopyContact(this.blackboard.lastHeardPlayer),
      occupiedNodeIds: Array.from(this.blackboard.occupiedNodeIds.keys()).sort((a, b) => a.localeCompare(b)),
      preventedFriendlyFireCount: this.preventedFriendlyFireCount,
      lastSpawn: safeCopySpawnTelemetry(this.lastSpawnTelemetry),
      enemies,
    };
  }

  allDead(): boolean {
    return !this.assault && !this.reserves && this.controllers.length > 0 && this.controllers.every((controller) => controller.isDead());
  }

  getRemainingCount(): number {
    let count = this.reserves;
    for (const controller of this.controllers) if (!controller.isDead()) count++;
    return count;
  }

  getWaveCountdownS(): number | null {
    return this.waveRespawnTimer;
  }

  finishFalls(dt: number): void {
    for (const visual of this.visuals) visual.updateDeathFade(dt, this.viewerEye);
  }

  spawn(worldColliders: WorldColliders, request: SpawnRequest = { mode: "initial" }): void {
    if (this.worldCollidersRef !== worldColliders || !this.preparedSpawns) {
      this.preparedSpawns = this.prepareSpawnPoints(worldColliders);
    }
    this.worldCollidersRef = worldColliders;
    this.projectiles.clear();
    this.assaultKills = 0;
    this.assaultArrivals = 0;
    this.assaultCall = null;
    this.nextPairS = 0;
    this.nextCallS = 0;
    this.nextHuntPairS = 0;
    this.pressureStep = 0;
    this.reportedPosition = null;
    this.backupZone = null;
    this.backupDue = false;
    this.waveNumber = this.assault ? 1 : this.waveNumber + 1;
    this.waveRespawnTimer = null;
    this.waveElapsedS = 0;
    this.nextFootstepAtS.fill(0);
    this.nextHeardStepS = this.nextHeardShotS = 0;
    this.enemyCalls = new EnemyCalls();
    this.formation.reset();
    this.playerHealthDelta = 0;
    this.preventedFriendlyFireCount = 0;
    this.deathFadeStarted.clear();
    this.rankedSight.clear();
    this.blackboard.lastSeenPlayer = null;
    this.blackboard.lastHeardPlayer = null;
    this.blackboard.occupiedNodeIds.clear();
    this.blackboard.currentTier = this.assault ? 1 : 0;
    this.lastDirectiveByEnemyId.clear();
    this.directiveMemoryByEnemyId.clear();
    this.nextPlanAtSByEnemyId.clear();
    this.healthAtLastPlanByEnemyId.clear();
    this.localKnowledgeByEnemyId.clear();
    this.sharedKnowledgeByEnemyId.clear();
    this.pendingSharedReports.length = 0;
    this.lastReportAtS.clear();
    this.squadTaskByEnemyId.clear();
    this.spawnDebugByEnemyId.clear();
    this.attackTokenHolders.clear();
    this.startedAttackTokenHolders.clear();
    this.nextAttackTokenCandidateIndex = 0;
    this.nextAttackTokenGrantAtS = 0;
    this.assumedPlayerSpawnZoneId = request.mode === "initial" && request.playerPos
      ? this.resolveRequestedPlayerSpawnZoneId(request.playerPos, request.playerSpawnId)
      : null;
    this.searchPhase = "caution";
    this.closingWave = false;
    this.loneSurvivor = false;
    this.framePressureProfile = null;
    this.debugPlayerIntelSuppressedUntilS = 0;
    this.initializeSearchState();

    if (
      this.controllers.length > 0 &&
      (this.controllers.length !== MAX_LIVE_ENEMIES || (this.sharedLoader && this.visuals.length !== MAX_LIVE_ENEMIES))
    ) {
      this.dispose(this.scene);
    }

    const mapSeed = resolveRuntimeSeed(this.tacticalMapId, this.agentSeed);
    const waveSeed = deriveSubSeed(mapSeed, `wave_${this.waveNumber}`);
    this.waveSeed = waveSeed;
    const spawnBatch =
      request.mode === "respawn" && this.waveNumber > 1 && request.playerPos
        ? this.resolveAdaptiveRespawnPlacements(worldColliders, request.playerPos, waveSeed) ?? this.resolveFixedSpawnPlacements(worldColliders, request.playerPos)
        : request.mode === "initial" && request.playerPos
          ? this.resolveInitialSpawnPlacements(worldColliders, request.playerPos, request.playerSpawnId, waveSeed) ?? this.resolveFixedSpawnPlacements(worldColliders, request.playerPos)
          : this.resolveFixedSpawnPlacements(worldColliders, null);
    const finalizedSpawnBatch = this.finalizeSpawnPlacements(
      spawnBatch,
      worldColliders,
      request.playerPos ?? null,
    );
    this.lastSpawnTelemetry = finalizedSpawnBatch.telemetry;
    const names = this.callsigns.nextWave(getWaveEnemyCount(this.waveNumber));
    this.waveNames = names;
    this.reserves = names.length - MAX_LIVE_ENEMIES;
    this.reserveIndexByEnemyId.clear();

    if (this.controllers.length === 0) {
      for (let i = 0; i < MAX_LIVE_ENEMIES; i += 1) {
        const name = names[i]!;
        const placement = finalizedSpawnBatch.placements[i]!;
        const id: EnemyId = ENEMY_SPAWN_CONFIG[i]!.id;
        const seed = deriveSubSeed(waveSeed, id);
        const controller = new EnemyController(
          id,
          name,
          placement.spawnX,
          placement.spawnZ,
          seed,
          placement.spawnY,
          this.gameplayTuning,
        );
        const pooled = this.visuals[i];
        if (pooled) {
          pooled.nameSprite.rename(name);
          pooled.reset();
          pooled.update(placement.spawnX, placement.spawnY, placement.spawnZ,
            controller.getYaw(), true, 0, true, worldColliders.traversalSurfaces);
        } else if (this.sharedLoader) {
          const visual = new EnemyVisual(name, this.scene, this.sharedLoader, this.headlessAgent);
          visual.setSquad(this.squad);
          visual.setRenderVisible(this.visualsVisible);
          this.visuals.push(visual);
        }
        this.controllers.push(controller);
        this.spawnDebugByEnemyId.set(id, placement.spawnDebug);
      }
    } else {
      for (let i = 0; i < MAX_LIVE_ENEMIES; i += 1) {
        const placement = finalizedSpawnBatch.placements[i]!;
        const controller = this.controllers[i]!;
        const visual = this.visuals[i];
        const seed = deriveSubSeed(waveSeed, controller.id);
        this.publicTargetIds.delete(controller);
        controller.reset(placement.spawnX, placement.spawnZ, seed, placement.spawnY, names[i]!);
        visual?.nameSprite.rename(controller.name);
        visual?.reset();
        this.spawnDebugByEnemyId.set(controller.id, placement.spawnDebug);
      }
    }

    this.assignRoles(waveSeed);
    this.assignOpeningRoutes();
  }

  reportPlayerGunshot(position: { x: number; y: number; z: number }): void {
    if (this.isPlayerIntelSuppressed()) return;
    this.reportHeardContact(
      position,
      "gunshot",
      this.gameplayTuning.enemy.perception.hearing.gunshotRangeMByTier[clampEnemyTier(this.blackboard.currentTier)]!,
      5.2,
      0.72,
    );
  }

  reportPlayerFootstep(
    position: { x: number; y: number; z: number },
    speedMps: number,
    isCrouched = false,
  ): void {
    if (this.isPlayerIntelSuppressed()) return;
    if (speedMps <= 0.4) return;
    const speedFactor = clamp01((speedMps - 0.4) / 4);
    const hearing = this.gameplayTuning.enemy.perception.hearing;
    const crouchMultiplier = isCrouched ? hearing.crouchRangeMultiplier : 1;
    const hearRangeM = (
      hearing.footstepBaseRangeM
      + speedFactor * hearing.footstepSpeedBonusRangeM
    ) * crouchMultiplier;
    this.reportHeardContact(
      position,
      "footstep",
      hearRangeM,
      4.2 + speedFactor * 2.4,
      0.58 + speedFactor * 0.14,
    );
  }

  private assignRoles(waveSeed: number): void {
    this.blackboard.assignedRoleByEnemyId.clear();
    this.blackboard.roleRankByEnemyId.clear();

    const rng = new DeterministicRng(deriveSubSeed(waveSeed, "roles"));
    const indices = this.controllers.map((_, index) => index);
    for (let i = indices.length - 1; i > 0; i -= 1) {
      const swapIndex = rng.int(0, i + 1);
      const current = indices[i]!;
      indices[i] = indices[swapIndex]!;
      indices[swapIndex] = current;
    }

    const roleRanks: Record<EnemyRole, number> = {
      anchor: 0,
      rifler: 0,
      flanker: 0,
      roamer: 0,
    };

    for (let i = 0; i < indices.length; i += 1) {
      const controller = this.controllers[indices[i]!]!;
      const role = ROLE_TEMPLATE[i] ?? "rifler";
      this.blackboard.assignedRoleByEnemyId.set(controller.id, role);
      this.blackboard.roleRankByEnemyId.set(controller.id, roleRanks[role]);
      roleRanks[role] += 1;
    }
  }

  private resolveFixedSpawnPlacements(
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number } | null,
  ): { placements: SpawnPlacement[]; telemetry: EnemySpawnTelemetry } {
    const placements: SpawnPlacement[] = [];
    const authoredSpawns = this.authoredEnemySpawns.length === MAX_LIVE_ENEMIES
      ? this.authoredEnemySpawns
      : null;

    for (let index = 0; index < MAX_LIVE_ENEMIES; index += 1) {
      const config = ENEMY_SPAWN_CONFIG[index]!;
      const authored = authoredSpawns?.[index] ?? null;
      const baseX = authored?.x ?? config.x;
      const baseZ = authored?.y ?? config.z;
      const resolution = this.resolveSafeSpawnPoint(
        baseX,
        baseZ,
        FIXED_SPAWN_JITTER_M,
        worldColliders,
        {
          expectedZoneId: authored?.zoneId ?? null,
          requireWalkableZone: true,
          occupiedPlacements: placements,
        },
      );
      const spawnX = resolution?.spawnX ?? baseX;
      const spawnY = resolution?.spawnY
        ?? worldColliders.traversalSurfaces.sample(baseX, baseZ)?.elevationM
        ?? 0;
      const spawnZ = resolution?.spawnZ ?? baseZ;
      const zoneId = resolution?.zoneId ?? this.findWalkableZoneIdForPoint(spawnX, spawnZ);
      const distanceToPlayerM = playerPos ? distanceM(spawnX, spawnZ, playerPos.x, playerPos.z) : null;
      const zone = zoneId ? this.tacticalGraph?.zoneById.get(zoneId) ?? null : null;
      placements.push({
        spawnX,
        spawnY,
        spawnZ,
        nodeId: null,
        zoneId,
        lane: zone?.macroLane ?? (zoneId ? laneFromPosition(spawnX) : null),
        nodeType: "authored" as const,
        distanceToPlayerM,
        visibleToPlayer: false,
      });
    }

    return {
      placements,
      telemetry: {
        mode: "authored-fixed",
        distanceFloorM: null,
        minDistanceToPlayerM: null,
        visibleCount: 0,
        selectedNodeIds: [],
        playerZoneId: null,
        usedAdjacentZoneFallback: false,
        usedVisibilityFallback: false,
        usedPlayerZoneEmergencyFallback: false,
        usedDistanceEmergencyFallback: false,
        correctedPlacements: 0,
      },
    };
  }

  private resolveInitialSpawnPlacements(
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number },
    playerSpawnId: RuntimeSpawnId | undefined,
    waveSeed: number,
  ): { placements: SpawnPlacement[]; telemetry: EnemySpawnTelemetry } | null {
    const candidates = this.buildSpawnCandidates(worldColliders, playerPos);
    if (!candidates || candidates.length < MAX_LIVE_ENEMIES) {
      return null;
    }

    const playerZoneId = this.resolveRequestedPlayerSpawnZoneId(playerPos, playerSpawnId);
    const mapMidZ = (worldColliders.playableBounds.minZ + worldColliders.playableBounds.maxZ) * 0.5;
    const playerStartsSouth = playerSpawnId ? playerSpawnId === "A" : playerPos.z <= mapMidZ;
    const oppositeSideCandidates = candidates.filter((candidate) => {
      // Keep the opening wave in the original lanes. The expanded flanks
      // remain available to search, pursuit and subsequent waves.
      if (candidate.node.tags.includes("garden-circuit")) return false;
      if (!this.isStrictlyHiddenInitialCandidate(candidate, playerPos, worldColliders)) return false;
      if (playerZoneId && candidate.zoneId === playerZoneId) return false;
      return playerStartsSouth ? candidate.spawnZ > mapMidZ : candidate.spawnZ < mapMidZ;
    });

    if (oppositeSideCandidates.length < MAX_LIVE_ENEMIES) {
      return null;
    }

    const laneTargets = this.buildInitialLaneTargets(oppositeSideCandidates);
    if (!laneTargets) {
      return null;
    }

    const placements = this.pickInitialSpawnSet(oppositeSideCandidates, laneTargets, waveSeed);
    if (!placements) {
      return null;
    }

    // The opening squad can push the known starting room, never the
    // live position of a silent player. Prefer short concealed routes.
    if (this.assault && playerZoneId && this.tacticalGraph) {
      const goal = this.tacticalGraph.zoneCenterNodeIds.get(playerZoneId);
      this.viewerEye.set(playerPos.x, playerPos.y + this.currentPlayerEyeHeightM, playerPos.z);
      const leads: AdaptiveSpawnCandidate[] = [];
      const ordered = candidates.filter(c => !c.visibleToPlayer && c.zoneId !== playerZoneId
        && c.distanceToPlayerM >= RESERVE_MIN_RANGE_M && c.distanceToPlayerM <= 38
        && this.concealedEntry(c, worldColliders))
        .map(c => ({ c, path: this.findTacticalPathCached(c.nodeId, goal ?? null) }))
        .filter(({ path }) => path.length > 1 && path.at(-1) === goal)
        .map(({ c, path }) => ({ c, length: this.routeLength(path) }))
        .sort((a, b) => a.length - b.length);
      for (const { c } of ordered) {
        // A second line follows the scouts through a different gate.
        if (leads.length >= 4 && c.distanceToPlayerM < 30) continue;
        if (leads.some(p => distanceSq(c.spawnX, c.spawnZ, p.spawnX, p.spawnZ) < RESERVE_MIN_SPACING_M ** 2)) continue;
        if (this.hasSpawnFootprintConflict(c.spawnX, c.spawnZ, placements)) continue;
        leads.push(c);
        if (leads.length === 6) break;
      }
      placements.splice(0, leads.length, ...leads);
    }

    const minDistanceToPlayerM = placements.reduce((best, placement) => Math.min(best, placement.distanceToPlayerM), Number.POSITIVE_INFINITY);
    const visibleCount = placements.reduce((count, placement) => count + (placement.visibleToPlayer ? 1 : 0), 0);

    return {
      placements,
      telemetry: {
        mode: "adaptive",
        distanceFloorM: null,
        minDistanceToPlayerM: Number.isFinite(minDistanceToPlayerM) ? minDistanceToPlayerM : null,
        visibleCount,
        selectedNodeIds: placements.map((placement) => placement.nodeId),
        playerZoneId,
        usedAdjacentZoneFallback: false,
        usedVisibilityFallback: false,
        usedPlayerZoneEmergencyFallback: false,
        usedDistanceEmergencyFallback: false,
        correctedPlacements: 0,
      },
    };
  }

  private resolveAdaptiveRespawnPlacements(
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number },
    waveSeed: number,
  ): { placements: SpawnPlacement[]; telemetry: EnemySpawnTelemetry } | null {
    const candidates = this.buildSpawnCandidates(worldColliders, playerPos);
    if (!candidates || candidates.length < MAX_LIVE_ENEMIES) {
      return null;
    }

    for (const phase of this.buildAdaptiveRespawnPhases()) {
      const playerZone = findZoneForPoint(this.tacticalGraph, playerPos.x, playerPos.z, playerPos.y);
      const adjacentZones = new Set<string>(playerZone ? this.tacticalGraph?.zoneAdjacency.get(playerZone.id) ?? [] : []);
      const placements = this.pickAdaptiveRespawnSet(candidates, phase, playerZone?.id ?? null, adjacentZones, waveSeed);
      if (!placements) continue;

      const minDistanceToPlayerM = placements.reduce((best, placement) => Math.min(best, placement.distanceToPlayerM), Number.POSITIVE_INFINITY);
      const visibleCount = placements.reduce((count, placement) => count + (placement.visibleToPlayer ? 1 : 0), 0);

      return {
        placements,
        telemetry: {
          mode: "adaptive",
          distanceFloorM: phase.distanceFloorM,
          minDistanceToPlayerM: Number.isFinite(minDistanceToPlayerM) ? minDistanceToPlayerM : null,
          visibleCount,
          selectedNodeIds: placements.map((placement) => placement.nodeId),
          playerZoneId: playerZone?.id ?? null,
          usedAdjacentZoneFallback: phase.allowAdjacentZones,
          usedVisibilityFallback: phase.maxVisibleBots > 0,
          usedPlayerZoneEmergencyFallback: phase.allowPlayerZone,
          usedDistanceEmergencyFallback: phase.distanceFloorM < ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M[ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M.length - 1]!,
          correctedPlacements: 0,
        },
      };
    }

    return null;
  }

  // Jitter, collision and floor resolution depend only on the installed map.
  // Initial waves and reserves share that work, never a cached sight result.
  private prepareSpawnPoints(world: WorldColliders): PreparedSpawn[] {
    const points: PreparedSpawn[] = [];
    for (const node of this.tacticalGraph?.nodes ?? []) {
      const point = this.resolveSafeSpawnPoint(node.x, node.z, ADAPTIVE_SPAWN_JITTER_M, world, {
        expectedZoneId: node.zoneId,
        requireWalkableZone: true,
      });
      if (point) points.push({ node, spawnX: point.spawnX, spawnY: point.spawnY, spawnZ: point.spawnZ });
    }
    return points;
  }

  private buildSpawnCandidates(
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number },
  ): AdaptiveSpawnCandidate[] | null {
    if (!this.preparedSpawns) return null;
    return this.preparedSpawns.map(({ node, spawnX, spawnY, spawnZ }) => ({
      node,
      nodeId: node.id,
      zoneId: node.zoneId,
      lane: node.lane,
      nodeType: node.nodeType,
      spawnX,
      spawnY,
      spawnZ,
      distanceToPlayerM: distanceM(spawnX, spawnZ, playerPos.x, playerPos.z),
      visibleToPlayer: hasLineOfSight(
        playerPos,
        this.currentPlayerEyeHeightM,
        { x: spawnX, y: spawnY, z: spawnZ },
        ENEMY_EYE_HEIGHT_M,
        worldColliders,
        NO_RESPAWN_BLOCKERS,
        this.respawnLosScratch,
      ),
    }));
  }

  private buildAdaptiveRespawnPhases(): RespawnPhase[] {
    const phases: RespawnPhase[] = [];

    for (const distanceFloorM of ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M) {
      phases.push({
        distanceFloorM,
        allowAdjacentZones: false,
        allowPlayerZone: false,
        maxVisibleBots: 0,
      });
    }
    for (const distanceFloorM of ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M) {
      phases.push({
        distanceFloorM,
        allowAdjacentZones: true,
        allowPlayerZone: false,
        maxVisibleBots: 0,
      });
    }
    for (const distanceFloorM of ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M) {
      phases.push({
        distanceFloorM,
        allowAdjacentZones: true,
        allowPlayerZone: false,
        maxVisibleBots: ADAPTIVE_RESPAWN_MAX_VISIBLE_BOTS,
      });
    }
    for (const distanceFloorM of ADAPTIVE_RESPAWN_DISTANCE_FLOORS_M) {
      phases.push({
        distanceFloorM,
        allowAdjacentZones: true,
        allowPlayerZone: true,
        maxVisibleBots: ADAPTIVE_RESPAWN_MAX_VISIBLE_BOTS,
      });
    }
    phases.push({
      distanceFloorM: ADAPTIVE_RESPAWN_EMERGENCY_DISTANCE_M,
      allowAdjacentZones: true,
      allowPlayerZone: true,
      maxVisibleBots: ADAPTIVE_RESPAWN_MAX_VISIBLE_BOTS,
    });

    return phases;
  }

  private pickAdaptiveRespawnSet(
    candidates: readonly AdaptiveSpawnCandidate[],
    phase: RespawnPhase,
    playerZoneId: string | null,
    adjacentZones: ReadonlySet<string>,
    waveSeed: number,
  ): AdaptiveSpawnCandidate[] | null {
    const selected: AdaptiveSpawnCandidate[] = [];
    const selectedNodeIds = new Set<string>();
    const laneUsage = createLaneUsageMap();
    const zoneUsage = new Map<string, number>();
    let visibleCount = 0;

    for (let pickIndex = 0; pickIndex < MAX_LIVE_ENEMIES; pickIndex += 1) {
      let bestCandidate: AdaptiveSpawnCandidate | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;

      for (const candidate of candidates) {
        if (selectedNodeIds.has(candidate.nodeId)) continue;
        if (candidate.distanceToPlayerM < phase.distanceFloorM) continue;
        if (!phase.allowPlayerZone && playerZoneId && candidate.zoneId === playerZoneId) continue;
        if (!phase.allowAdjacentZones && adjacentZones.has(candidate.zoneId)) continue;
        if (candidate.visibleToPlayer && visibleCount >= phase.maxVisibleBots) continue;
        if (this.hasSpawnFootprintConflict(candidate.spawnX, candidate.spawnZ, selected)) continue;

        const score = this.scoreAdaptiveRespawnCandidate(candidate, selected, laneUsage, zoneUsage, waveSeed, pickIndex);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = candidate;
        }
      }

      if (!bestCandidate) return null;

      selected.push(bestCandidate);
      selectedNodeIds.add(bestCandidate.nodeId);
      laneUsage.set(bestCandidate.lane, (laneUsage.get(bestCandidate.lane) ?? 0) + 1);
      zoneUsage.set(bestCandidate.zoneId, (zoneUsage.get(bestCandidate.zoneId) ?? 0) + 1);
      if (bestCandidate.visibleToPlayer) {
        visibleCount += 1;
      }
    }

    return selected;
  }

  private buildInitialLaneTargets(
    candidates: readonly AdaptiveSpawnCandidate[],
  ): ReadonlyMap<TacticalLane, number> | null {
    const availableByLane = createLaneUsageMap();
    for (const candidate of candidates) {
      availableByLane.set(candidate.lane, (availableByLane.get(candidate.lane) ?? 0) + 1);
    }

    const totalAvailable = Array.from(availableByLane.values()).reduce((sum, count) => sum + count, 0);
    if (totalAvailable < MAX_LIVE_ENEMIES) {
      return null;
    }

    const targets = createLaneUsageMap();
    let remaining = MAX_LIVE_ENEMIES;

    for (const lane of TACTICAL_LANES) {
      const baseTarget = Math.min(INITIAL_SPAWN_MIN_PER_LANE, availableByLane.get(lane) ?? 0);
      targets.set(lane, baseTarget);
      remaining -= baseTarget;
    }

    while (remaining > 0) {
      let assigned = false;
      for (const lane of TACTICAL_LANES) {
        const current = targets.get(lane) ?? 0;
        const available = availableByLane.get(lane) ?? 0;
        const laneCap = Math.min(available, INITIAL_SPAWN_TARGET_PER_LANE);
        if (current >= laneCap) continue;
        targets.set(lane, current + 1);
        remaining -= 1;
        assigned = true;
        if (remaining === 0) break;
      }
      if (!assigned) break;
    }

    while (remaining > 0) {
      let assigned = false;
      const lanesByHeadroom = [...TACTICAL_LANES].sort((a, b) => {
        const aHeadroom = (availableByLane.get(a) ?? 0) - (targets.get(a) ?? 0);
        const bHeadroom = (availableByLane.get(b) ?? 0) - (targets.get(b) ?? 0);
        return bHeadroom - aHeadroom;
      });
      for (const lane of lanesByHeadroom) {
        const current = targets.get(lane) ?? 0;
        const available = availableByLane.get(lane) ?? 0;
        const laneCap = Math.min(available, INITIAL_SPAWN_MAX_PER_LANE);
        if (current >= laneCap) continue;
        targets.set(lane, current + 1);
        remaining -= 1;
        assigned = true;
        if (remaining === 0) break;
      }
      if (!assigned) {
        return null;
      }
    }

    return targets;
  }

  private pickInitialSpawnSet(
    candidates: readonly AdaptiveSpawnCandidate[],
    laneTargets: ReadonlyMap<TacticalLane, number>,
    waveSeed: number,
  ): AdaptiveSpawnCandidate[] | null {
    const pickOrder: TacticalLane[] = [];
    const remainingByLane = new Map(laneTargets);
    while (pickOrder.length < MAX_LIVE_ENEMIES) {
      let appended = false;
      for (const lane of TACTICAL_LANES) {
        const remaining = remainingByLane.get(lane) ?? 0;
        if (remaining <= 0) continue;
        pickOrder.push(lane);
        remainingByLane.set(lane, remaining - 1);
        appended = true;
        if (pickOrder.length === MAX_LIVE_ENEMIES) break;
      }
      if (!appended) {
        return null;
      }
    }

    const selected: AdaptiveSpawnCandidate[] = [];
    const selectedNodeIds = new Set<string>();
    const laneUsage = createLaneUsageMap();
    const zoneUsage = new Map<string, number>();

    for (let pickIndex = 0; pickIndex < pickOrder.length; pickIndex += 1) {
      const desiredLane = pickOrder[pickIndex]!;
      let bestCandidate: AdaptiveSpawnCandidate | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;

      for (const candidate of candidates) {
        if (candidate.lane !== desiredLane) continue;
        if (selectedNodeIds.has(candidate.nodeId)) continue;
        if (this.hasSpawnFootprintConflict(candidate.spawnX, candidate.spawnZ, selected)) continue;

        const score = this.scoreInitialSpawnCandidate(candidate, selected, laneUsage, zoneUsage, waveSeed, pickIndex, laneTargets);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = candidate;
        }
      }

      if (!bestCandidate) {
        return null;
      }

      selected.push(bestCandidate);
      selectedNodeIds.add(bestCandidate.nodeId);
      laneUsage.set(bestCandidate.lane, (laneUsage.get(bestCandidate.lane) ?? 0) + 1);
      zoneUsage.set(bestCandidate.zoneId, (zoneUsage.get(bestCandidate.zoneId) ?? 0) + 1);
    }

    return selected;
  }

  private scoreAdaptiveRespawnCandidate(
    candidate: AdaptiveSpawnCandidate,
    selected: readonly AdaptiveSpawnCandidate[],
    laneUsage: ReadonlyMap<TacticalLane, number>,
    zoneUsage: ReadonlyMap<string, number>,
    waveSeed: number,
    pickIndex: number,
  ): number {
    let score = candidate.distanceToPlayerM * 0.18;
    score += candidate.node.coverScore * 2.4;
    score += candidate.node.flankScore * 0.45;

    switch (candidate.nodeType) {
      case "spawn_cover":
        score += 3.9;
        break;
      case "cover_cluster":
      case "hall_entry":
      case "connector_entry":
        score += 2.7;
        break;
      case "breach":
      case "pre_peek":
        score += 1.4;
        break;
      case "open_node":
        score -= 2.9;
        break;
      case "zone_center":
      default:
        score += 0.8;
        break;
    }

    score -= (laneUsage.get(candidate.lane) ?? 0) * 1.35;
    score -= (zoneUsage.get(candidate.zoneId) ?? 0) * 2.0;

    let nearestSelectedM = Number.POSITIVE_INFINITY;
    for (const other of selected) {
      nearestSelectedM = Math.min(nearestSelectedM, distanceM(candidate.spawnX, candidate.spawnZ, other.spawnX, other.spawnZ));
    }
    if (nearestSelectedM < ADAPTIVE_RESPAWN_TIGHT_CLUSTER_M) {
      score -= 4.5;
    } else if (nearestSelectedM < ADAPTIVE_RESPAWN_NEAR_CLUSTER_M) {
      score -= 1.8;
    }

    if (candidate.visibleToPlayer) {
      score -= 8.5;
    }

    const noiseRng = new DeterministicRng(deriveSubSeed(waveSeed, `adaptive-score:${pickIndex}:${candidate.nodeId}`));
    score += noiseRng.range(-0.45, 0.45);
    return score;
  }

  private scoreInitialSpawnCandidate(
    candidate: AdaptiveSpawnCandidate,
    selected: readonly AdaptiveSpawnCandidate[],
    laneUsage: ReadonlyMap<TacticalLane, number>,
    zoneUsage: ReadonlyMap<string, number>,
    waveSeed: number,
    pickIndex: number,
    laneTargets: ReadonlyMap<TacticalLane, number>,
  ): number {
    let score = candidate.distanceToPlayerM * 0.14;
    score += candidate.node.coverScore * 3.4;
    score += candidate.node.flankScore * 0.7;

    switch (candidate.nodeType) {
      case "spawn_cover":
        score += 4.8;
        break;
      case "cover_cluster":
      case "hall_entry":
      case "connector_entry":
        score += 3.6;
        break;
      case "breach":
      case "pre_peek":
        score += 1.1;
        break;
      case "open_node":
        score -= 6.5;
        break;
      case "zone_center":
      default:
        score += 0.2;
        break;
    }

    const laneTarget = laneTargets.get(candidate.lane) ?? 0;
    const laneCount = laneUsage.get(candidate.lane) ?? 0;
    if (laneCount < laneTarget) {
      score += (laneTarget - laneCount) * 0.35;
    }

    score -= (zoneUsage.get(candidate.zoneId) ?? 0) * 2.6;

    let nearestSelectedM = Number.POSITIVE_INFINITY;
    for (const other of selected) {
      nearestSelectedM = Math.min(nearestSelectedM, distanceM(candidate.spawnX, candidate.spawnZ, other.spawnX, other.spawnZ));
    }
    if (nearestSelectedM < ADAPTIVE_RESPAWN_TIGHT_CLUSTER_M) {
      score -= 8.5;
    } else if (nearestSelectedM < ADAPTIVE_RESPAWN_NEAR_CLUSTER_M) {
      score -= 3.9;
    } else if (nearestSelectedM < 10) {
      score -= 1.4;
    }

    if (candidate.distanceToPlayerM < 24) {
      score -= 3.5;
    }

    const noiseRng = new DeterministicRng(deriveSubSeed(waveSeed, `initial-score:${pickIndex}:${candidate.nodeId}`));
    score += noiseRng.range(-0.2, 0.2);
    return score;
  }

  private isStrictlyHiddenInitialCandidate(
    candidate: AdaptiveSpawnCandidate,
    playerPos: { x: number; y: number; z: number },
    worldColliders: WorldColliders,
  ): boolean {
    const samplePoints = [
      { x: candidate.spawnX, z: candidate.spawnZ },
      { x: candidate.node.x, z: candidate.node.z },
      { x: candidate.node.x - 0.75, z: candidate.node.z },
      { x: candidate.node.x + 0.75, z: candidate.node.z },
      { x: candidate.node.x, z: candidate.node.z - 0.75 },
      { x: candidate.node.x, z: candidate.node.z + 0.75 },
    ];

    return samplePoints.every((sample) => {
      const hiddenFromPlayerView = !hasLineOfSight(
        playerPos,
        this.currentPlayerEyeHeightM,
        { x: sample.x, y: 0, z: sample.z },
        ENEMY_EYE_HEIGHT_M,
        worldColliders,
        NO_RESPAWN_BLOCKERS,
        this.respawnLosScratch,
      );
      const hiddenFromEnemyAim = !hasLineOfSight(
        { x: sample.x, y: 0, z: sample.z },
        ENEMY_EYE_HEIGHT_M,
        playerPos,
        ENEMY_EYE_HEIGHT_M,
        worldColliders,
        NO_RESPAWN_BLOCKERS,
        this.respawnLosScratch,
      );
      return hiddenFromPlayerView && hiddenFromEnemyAim;
    });
  }

  private resolveRequestedPlayerSpawnZoneId(
    playerPos: { x: number; y: number; z: number },
    playerSpawnId: RuntimeSpawnId | undefined,
  ): string | null {
    const pointZoneId = findZoneForPoint(this.tacticalGraph, playerPos.x, playerPos.z, playerPos.y)?.id ?? null;
    if (pointZoneId) {
      return pointZoneId;
    }
    if (!this.tacticalGraph || !playerSpawnId) {
      return null;
    }
    const spawnToken = playerSpawnId === "B" ? "SPAWN_B" : "SPAWN_A";
    for (const zone of this.tacticalGraph.zoneById.values()) {
      if (zone.type === "spawn_plaza" && zone.id.includes(spawnToken)) {
        return zone.id;
      }
    }
    return null;
  }

  private findWalkableZoneForPoint(x: number, z: number, y?: number): RuntimeBlockoutZone | null {
    const zone = findZoneForPoint(this.tacticalGraph, x, z, y);
    if (!zone || !WALKABLE_ZONE_TYPES.has(zone.type)) {
      return null;
    }
    return zone;
  }

  private findWalkableZoneIdForPoint(x: number, z: number): string | null {
    return this.findWalkableZoneForPoint(x, z)?.id ?? null;
  }

  private hasSpawnFootprintConflict(
    spawnX: number,
    spawnZ: number,
    placements: readonly SpawnFootprint[],
    minimumDistanceM = SPAWN_MIN_SEPARATION_M,
  ): boolean {
    const minimumDistanceSq = minimumDistanceM * minimumDistanceM;
    return placements.some((placement) => distanceSq(spawnX, spawnZ, placement.spawnX, placement.spawnZ) < minimumDistanceSq);
  }

  private isInsideSpawnFootprint(
    zone: RuntimeBlockoutZone,
    x: number,
    z: number,
  ): boolean {
    return (
      x >= zone.rect.x + SPAWN_ZONE_MARGIN_M
      && x <= zone.rect.x + zone.rect.w - SPAWN_ZONE_MARGIN_M
      && z >= zone.rect.y + SPAWN_ZONE_MARGIN_M
      && z <= zone.rect.y + zone.rect.h - SPAWN_ZONE_MARGIN_M
    );
  }

  private validateSpawnPoint(
    baseX: number,
    baseZ: number,
    worldColliders: WorldColliders,
    expectedZoneId: string | null,
  ): SpawnValidation {
    const spawnY = worldColliders.traversalSurfaces.sample(baseX, baseZ)?.elevationM ?? 0;
    const playableBounds = worldColliders.playableBounds;
    const withinPlayableBounds = (
      baseX >= playableBounds.minX + SPAWN_BOUNDS_MARGIN_M
      && baseX <= playableBounds.maxX - SPAWN_BOUNDS_MARGIN_M
      && baseZ >= playableBounds.minZ + SPAWN_BOUNDS_MARGIN_M
      && baseZ <= playableBounds.maxZ - SPAWN_BOUNDS_MARGIN_M
    );

    const actualZone = this.findWalkableZoneForPoint(baseX, baseZ, spawnY);
    const expectedZone = expectedZoneId
      ? this.tacticalGraph?.zoneById.get(expectedZoneId) ?? null
      : actualZone;
    const insideExpectedZone = expectedZone ? this.isInsideSpawnFootprint(expectedZone, baseX, baseZ) : false;

    setAabbFromFootPosition(this.spawnValidationAabb, baseX, spawnY, baseZ, ENEMY_HALF_WIDTH_M, ENEMY_HEIGHT_M);
    worldColliders.queryCandidates(this.spawnValidationAabb, this.spawnCollisionScratch);
    const blockingColliderIds: string[] = [];
    for (const collider of this.spawnCollisionScratch) {
      if (collider.kind !== "wall" && collider.kind !== "prop") continue;
      if (!intersectsAabb(this.spawnValidationAabb, collider)) continue;
      blockingColliderIds.push(collider.id);
    }

    return {
      valid: withinPlayableBounds && insideExpectedZone && blockingColliderIds.length === 0,
      spawnY,
      withinPlayableBounds,
      insideExpectedZone,
      actualZoneId: actualZone?.id ?? null,
      expectedZoneId,
      blockingColliderIds,
    };
  }

  private resolveSafeSpawnPoint(
    baseX: number,
    baseZ: number,
    searchRadiusM: number,
    worldColliders: WorldColliders,
    options: SpawnSearchOptions,
  ): SpawnResolution | null {
    let best: SpawnResolution | null = null;

    for (const ringFactor of SPAWN_SEARCH_RING_FACTORS) {
      const radius = searchRadiusM * ringFactor;
      const offsets = radius === 0
        ? [{ x: 0, z: 0 }]
        : SPAWN_SEARCH_DIRECTIONS.map((direction) => ({
            x: direction.x * radius,
            z: direction.z * radius,
          }));

      for (const offset of offsets) {
        const spawnX = baseX + offset.x;
        const spawnZ = baseZ + offset.z;
        if (this.hasSpawnFootprintConflict(spawnX, spawnZ, options.occupiedPlacements ?? [])) {
          continue;
        }
        const validation = this.validateSpawnPoint(
          spawnX,
          spawnZ,
          worldColliders,
          options.expectedZoneId ?? null,
        );
        if (options.requireWalkableZone && validation.actualZoneId === null) {
          continue;
        }
        if (!validation.valid) {
          continue;
        }

        const resolution: SpawnResolution = {
          spawnX,
          spawnY: validation.spawnY,
          spawnZ,
          zoneId: validation.actualZoneId,
          searchDistanceM: Math.hypot(offset.x, offset.z),
          validation,
        };
        if (resolution.searchDistanceM === 0) return resolution;
        if (!best || resolution.searchDistanceM < best.searchDistanceM) {
          best = resolution;
        }
      }
    }

    return best;
  }

  private createSpawnDebugSnapshot(
    spawnX: number,
    spawnY: number,
    spawnZ: number,
    validation: SpawnValidation,
    correctionKind: SpawnCorrectionKind,
    fallbackNodeId: string | null,
  ): EnemySpawnDebugSnapshot {
    return {
      spawnX,
      spawnY,
      spawnZ,
      actualZoneId: validation.actualZoneId,
      expectedZoneId: validation.expectedZoneId,
      withinPlayableBounds: validation.withinPlayableBounds,
      insideExpectedZone: validation.insideExpectedZone,
      blockingColliderIds: [...validation.blockingColliderIds],
      elevated: Math.abs(spawnY) > SPAWN_ELEVATION_EPSILON_M,
      valid: validation.valid,
      correctionKind,
      fallbackNodeId,
    };
  }

  private createPlacementFromNode(
    node: TacticalNode,
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number } | null,
    occupiedPlacements: readonly SpawnFootprint[] = [],
  ): SpawnPlacement | null {
    const resolution = this.resolveSafeSpawnPoint(
      node.x,
      node.z,
      ADAPTIVE_SPAWN_JITTER_M,
      worldColliders,
      {
        expectedZoneId: node.zoneId,
        requireWalkableZone: true,
        occupiedPlacements,
      },
    );
    if (!resolution) {
      return null;
    }

    return {
      spawnX: resolution.spawnX,
      spawnY: resolution.spawnY,
      spawnZ: resolution.spawnZ,
      nodeId: node.id,
      zoneId: node.zoneId,
      lane: node.lane,
      nodeType: node.nodeType,
      distanceToPlayerM: playerPos ? distanceM(resolution.spawnX, resolution.spawnZ, playerPos.x, playerPos.z) : null,
      visibleToPlayer: playerPos
        ? hasLineOfSight(
            playerPos,
            this.currentPlayerEyeHeightM,
            { x: resolution.spawnX, y: resolution.spawnY, z: resolution.spawnZ },
            ENEMY_EYE_HEIGHT_M,
            worldColliders,
            NO_RESPAWN_BLOCKERS,
            this.respawnLosScratch,
          )
        : false,
    };
  }

  private resolveFallbackPlacement(
    placement: SpawnPlacement,
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number } | null,
    usedNodeIds: ReadonlySet<string>,
    occupiedPlacements: readonly SpawnFootprint[],
  ): { placement: SpawnPlacement; correctionKind: SpawnCorrectionKind; fallbackNodeId: string | null } | null {
    if (!this.tacticalGraph) {
      return null;
    }

    const findCandidate = (lane: TacticalLane | null): SpawnPlacement | null => {
      let best: SpawnPlacement | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const node of this.tacticalGraph?.nodes ?? []) {
        if (lane && node.lane !== lane) continue;
        if (usedNodeIds.has(node.id)) continue;
        const candidate = this.createPlacementFromNode(node, worldColliders, playerPos, occupiedPlacements);
        if (!candidate) continue;
        const candidateDistance = distanceM(candidate.spawnX, candidate.spawnZ, placement.spawnX, placement.spawnZ);
        if (candidateDistance < bestDistance) {
          best = candidate;
          bestDistance = candidateDistance;
        }
      }
      return best;
    };

    const sameLaneCandidate = placement.lane ? findCandidate(placement.lane) : null;
    if (sameLaneCandidate) {
      return {
        placement: sameLaneCandidate,
        correctionKind: "same-lane-fallback",
        fallbackNodeId: sameLaneCandidate.nodeId,
      };
    }

    const globalCandidate = findCandidate(null);
    if (!globalCandidate) {
      return null;
    }
    return {
      placement: globalCandidate,
      correctionKind: "global-fallback",
      fallbackNodeId: globalCandidate.nodeId,
    };
  }

  private finalizeSpawnPlacements(
    spawnBatch: { placements: SpawnPlacement[]; telemetry: EnemySpawnTelemetry },
    worldColliders: WorldColliders,
    playerPos: { x: number; y: number; z: number } | null,
  ): { placements: FinalizedSpawnPlacement[]; telemetry: EnemySpawnTelemetry } {
    const usedNodeIds = new Set<string>(
      spawnBatch.placements
        .map((placement) => placement.nodeId)
        .filter((nodeId): nodeId is string => typeof nodeId === "string"),
    );
    let correctedPlacements = 0;
    const placements: FinalizedSpawnPlacement[] = [];

    for (let index = 0; index < spawnBatch.placements.length; index += 1) {
      const placement = spawnBatch.placements[index]!;
      let resolvedPlacement = placement;
      let correctionKind: SpawnCorrectionKind = "none";
      let fallbackNodeId: string | null = null;
      let validation = this.validateSpawnPoint(
        placement.spawnX,
        placement.spawnZ,
        worldColliders,
        placement.zoneId,
      );
      let overlapsExistingPlacement = this.hasSpawnFootprintConflict(
        placement.spawnX,
        placement.spawnZ,
        placements,
      );

      if (!validation.valid || overlapsExistingPlacement) {
        const nextUsedNodeIds = new Set(usedNodeIds);
        if (placement.nodeId) {
          nextUsedNodeIds.delete(placement.nodeId);
        }
        const fallback = this.resolveFallbackPlacement(
          placement,
          worldColliders,
          playerPos,
          nextUsedNodeIds,
          placements,
        );
        // Spawn resolution runs inside the frame loop. Throwing here used to
        // take the whole run down over a placement nobody would have noticed;
        // a slightly imperfect spawn is strictly better than a dead game.
        if (!fallback) {
          console.warn(
            `[enemy-spawn] no safe placement for index ${index}; using the authored placement as-is`,
          );
          if (resolvedPlacement.nodeId) {
            usedNodeIds.add(resolvedPlacement.nodeId);
          }
          placements.push({
            ...resolvedPlacement,
            spawnDebug: this.createSpawnDebugSnapshot(
              resolvedPlacement.spawnX,
              resolvedPlacement.spawnY,
              resolvedPlacement.spawnZ,
              validation,
              correctionKind,
              fallbackNodeId,
            ),
          });
          continue;
        }
        resolvedPlacement = fallback.placement;
        correctionKind = fallback.correctionKind;
        fallbackNodeId = fallback.fallbackNodeId;
        validation = this.validateSpawnPoint(
          resolvedPlacement.spawnX,
          resolvedPlacement.spawnZ,
          worldColliders,
          resolvedPlacement.zoneId,
        );
        overlapsExistingPlacement = this.hasSpawnFootprintConflict(
          resolvedPlacement.spawnX,
          resolvedPlacement.spawnZ,
          placements,
        );
        if (!validation.valid || overlapsExistingPlacement) {
          console.warn(
            `[enemy-spawn] fallback placement still invalid for index ${index}; spawning there anyway`,
          );
        }
        correctedPlacements += 1;
      }

      if (resolvedPlacement.nodeId) {
        usedNodeIds.add(resolvedPlacement.nodeId);
      }

      placements.push({
        ...resolvedPlacement,
        spawnDebug: this.createSpawnDebugSnapshot(
          resolvedPlacement.spawnX,
          resolvedPlacement.spawnY,
          resolvedPlacement.spawnZ,
          validation,
          correctionKind,
          fallbackNodeId,
        ),
      });
    }

    return {
      placements,
      telemetry: {
        ...spawnBatch.telemetry,
        selectedNodeIds: placements
          .map((placement) => placement.nodeId)
          .filter((nodeId): nodeId is string => typeof nodeId === "string"),
        correctedPlacements,
      },
    };
  }

  private reportHeardContact(
    position: { x: number; y: number; z: number },
    source: "gunshot" | "footstep",
    hearRangeM: number,
    baseRadiusM: number,
    baseConfidence: number,
  ): void {
    const template = this.createContactEstimate(position, source, baseRadiusM, baseConfidence, undefined, false, false);
    let nearest: BlackboardContact | null = null;

    for (const controller of this.controllers) {
      if (controller.isDead()) continue;
      const controllerPos = controller.getPosition();
      const heardDistance = distanceM(controllerPos.x, controllerPos.z, position.x, position.z);
      if (heardDistance > hearRangeM) continue;

      const falloff = 1 - heardDistance / hearRangeM;
      const contact: BlackboardContact = {
        ...template,
        confidence: clamp01(baseConfidence * (0.55 + falloff * 0.45)),
        radiusM: baseRadiusM + (1 - falloff) * (source === "gunshot" ? 10 : 7),
      };
      this.storeKnowledge(this.localKnowledgeByEnemyId, controller.id, contact);
      if (!nearest || contact.confidence > nearest.confidence) nearest = { ...contact, sourceEnemyId: controller.id };
    }

    // Footsteps only alert listeners in earshot. A witness can relay a
    // gunshot over the same delayed radio channel used for visual reports.
    if (!nearest) return;
    this.blackboard.lastHeardPlayer = nearest;
    if (source === "gunshot" && this.framePressureProfile) {
      this.queueSharedContactReports(nearest.sourceEnemyId!, nearest, this.framePressureProfile);
    }
  }

  update(
    deltaSeconds: number,
    playerPos: { x: number; y: number; z: number },
    playerHealth: number,
    worldColliders: WorldColliders,
    playerHeightM = PLAYER_HEIGHT_M,
    playerEyeHeightM = PLAYER_EYE_HEIGHT_M,
    bulletTime = false,
    godMode = false,
  ): void {
    // Keep wave progression, intermissions and player tracking on the run clock.
    const enemyDt = bulletTime ? deltaSeconds * this.gameplayTuning.buffs.enemyTimeScale : deltaSeconds;
    const travel = Math.hypot(playerPos.x - this.lastPlayerPosition.x, playerPos.z - this.lastPlayerPosition.z);
    const running = this.hasLastPlayerPosition && deltaSeconds > 0
      && travel > 4 * deltaSeconds && travel < 10 * deltaSeconds;
    this.lastPlayerPosition.x = playerPos.x;
    this.lastPlayerPosition.y = playerPos.y;
    this.lastPlayerPosition.z = playerPos.z;
    this.hasLastPlayerPosition = true;
    this.currentPlayerHeightM = playerHeightM;
    this.currentPlayerEyeHeightM = playerEyeHeightM;
    this.viewerEye.set(playerPos.x, playerPos.y + playerEyeHeightM, playerPos.z);
    this.godMode = godMode;
    this.playerHealthDelta = 0;
    if (!this.allDead()) {
      this.waveElapsedS += Math.max(0, deltaSeconds);
    }
    if (this.assault) this.waveNumber = getAssaultStage(this.assaultKills, this.waveElapsedS);
    this.blackboard.currentTier = resolveEnemyTierForTuning(this.waveNumber, this.waveElapsedS, this.gameplayTuning);

    if (this.projectiles.active.length) Object.assign(this.previousPlayerAabb, this.playerAabb);
    this.playerAabb.minX = playerPos.x - PLAYER_HALF_WIDTH_M;
    this.playerAabb.minY = playerPos.y;
    this.playerAabb.minZ = playerPos.z - PLAYER_HALF_WIDTH_M;
    this.playerAabb.maxX = playerPos.x + PLAYER_HALF_WIDTH_M;
    this.playerAabb.maxY = playerPos.y + this.currentPlayerHeightM;
    this.playerAabb.maxZ = playerPos.z + PLAYER_HALF_WIDTH_M;

    if (this.projectiles.active.length && !this.allDead()) {
      this.projectiles.update(deltaSeconds, this.previousPlayerAabb, this.playerAabb, bulletTime);
    }

    this.aabbScratch.length = 0;
    for (const controller of this.controllers) {
      if (!controller.isDead()) {
        this.aabbScratch.push(controller.getAabb());
      }
    }
    this.aabbScratch.push(this.playerAabb);

    let targetCount = 1;
    const playerTarget = this.targetPool[0]!;
    playerTarget.id = "player";
    playerTarget.team = "player";
    playerTarget.position = playerPos;
    playerTarget.health = playerHealth;
    // Follows the player's live stance, so crouching lowers where enemies aim
    // instead of making them shoot over the player's head entirely.
    playerTarget.aimHeightM = this.currentPlayerEyeHeightM;
    this.targetsScratch[0] = playerTarget;

    for (const controller of this.controllers) {
      if (!controller.isDead()) {
        const target = this.targetPool[targetCount]!;
        target.id = controller.id;
        target.team = controller.getTeam();
        target.position = controller.getPosition();
        target.health = controller.getHealth();
        target.aimHeightM = controller.getEyeHeightM();
        this.targetsScratch[targetCount] = target;
        targetCount += 1;
      }
    }
    this.targetsScratch.length = targetCount;

    // Only the opening spawn is known. Never seed a new search by reading
    // the live position of a silent player walking back through a spawn.
    const survivors = targetCount - 1 + this.reserves;
    const closing = !this.assault && survivors > 0 && survivors <= FINAL_SEARCH_COUNT;
    // A lone survivor no longer needs to hold an alternate entrance.
    if (closing && (!this.closingWave || (survivors === 1 && !this.loneSurvivor))) {
      this.directiveMemoryByEnemyId.clear();
      this.squadTaskByEnemyId.clear();
      this.nextPlanAtSByEnemyId.clear();
    }
    this.closingWave = closing;
    this.loneSurvivor = survivors === 1;
    const tierProfile = resolveEnemyTierProfile(this.blackboard.currentTier, this.gameplayTuning);
    // Pressure continues after the final weapon tier. Scale the squad's
    // response to a real sighting, never its sight range or knowledge.
    if (this.ranked && this.blackboard.currentTier === 5) {
      // Charge the new difficulty on the first tick after the boundary.
      const elapsed = this.waveElapsedS - deltaSeconds + 1e-8;
      this.pressureStep = elapsed >= SPRINT_SECONDS
        ? 3 + Math.floor((elapsed - SPRINT_SECONDS) / OVERTIME_SECONDS)
        : elapsed >= 90 ? 2 : elapsed >= 60 ? 1 : 0;
      const speed = this.assaultTempo;
      tierProfile.reactionTimeS /= speed;
      tierProfile.maxTurnDegPerS *= 2 - 1 / speed;
      tierProfile.spreadDeg /= Math.sqrt(speed);
    }
    const pressureTiming = resolveEnemyPressureTiming(this.waveNumber, this.gameplayTuning);
    const pressureDurationS = Math.max(0.001, pressureTiming.fullPressureS - pressureTiming.searchStartS);
    const huntPressure = Math.min(
      1.0,
      Math.max(0, (this.waveElapsedS - pressureTiming.searchStartS) / pressureDurationS),
    );
    // Reassign the last three immediately. Weapon tier, accuracy and
    // simultaneous attack limits continue to follow the normal wave clock.
    const pressureProfile = this.resolvePressureProfile(closing ? Math.max(0.82, huntPressure) : huntPressure);
    this.searchPhase = this.resolveSearchPhase(pressureTiming);
    if (this.blackboard.lastSeenPlayer && this.waveElapsedS - this.blackboard.lastSeenPlayer.timeS > CONTACT_LIFETIME_S) {
      this.blackboard.lastSeenPlayer = null;
    }
    const heard = this.blackboard.lastHeardPlayer;
    if (heard && this.waveElapsedS - heard.timeS > (heard.source === "footstep" ? FOOTSTEP_LIFETIME_S : CONTACT_LIFETIME_S)) {
      this.blackboard.lastHeardPlayer = null;
    }
    this.flushSharedReports();
    this.refreshSearchBeliefs();
    this.framePressureProfile = pressureProfile;

    // Only a teammate who actually saw the fall reacts. No player
    // coordinates or sound settings participate in witnessing a death.
    const fallen: EnemyTarget[] = [];
    this.blackboard.occupiedNodeIds.clear();
    for (const controller of this.controllers) {
      if (controller.isDead()) {
        if (this.lastDirectiveByEnemyId.delete(controller.id)) {
          fallen.push({ id: controller.id, position: controller.getPosition(),
            aimHeightM: controller.getEyeHeightM(), team: "enemy", health: 0 });
        }
        this.squadTaskByEnemyId.delete(controller.id);
        this.nextPlanAtSByEnemyId.delete(controller.id);
        this.healthAtLastPlanByEnemyId.delete(controller.id);
        continue;
      }
      const heldDirective = this.lastDirectiveByEnemyId.get(controller.id);
      if (heldDirective?.targetNodeId) {
        this.blackboard.occupiedNodeIds.set(heldDirective.targetNodeId, controller.id);
      }
    }

    const preparedUpdates: Array<{
      controller: EnemyController;
      directive: EnemyDirective;
    }> = [];
    for (let index = 0; index < this.controllers.length; index += 1) {
      const controller = this.controllers[index]!;
      if (controller.isDead()) continue;

      const controllerPos = controller.getPosition();
      const playerDistance = distanceM(controllerPos.x, controllerPos.z, playerTarget.position.x, playerTarget.position.z);
      const hasDirectSight =
        !this.isPlayerIntelSuppressed()
        && playerTarget.health > 0
        && playerDistance <= tierProfile.visionRangeM
        && controller.canSeeTarget(playerTarget, worldColliders, this.aabbScratch);

      let directive = this.lastDirectiveByEnemyId.get(controller.id) ?? null;
      const memory = this.directiveMemoryByEnemyId.get(controller.id) ?? null;
      const gainedSight = hasDirectSight && !(memory?.hadDirectSight ?? false);
      const healthAtLastPlan = this.healthAtLastPlanByEnemyId.get(controller.id);
      const tookDamage = healthAtLastPlan !== undefined && controller.getHealth() < healthAtLastPlan;
      const previousPlanAtS = this.nextPlanAtSByEnemyId.get(controller.id);
      const planDue = this.waveElapsedS >= (previousPlanAtS ?? 0);

      const casualty = fallen.length ? fallen.find(ally =>
        distanceSq(controllerPos.x, controllerPos.z, ally.position.x, ally.position.z) <= 12 * 12
        && controller.canSeeTarget(ally, worldColliders, this.aabbScratch)) : undefined;
      if (!directive || planDue || gainedSight || tookDamage || casualty) {
        if (directive?.targetNodeId && this.blackboard.occupiedNodeIds.get(directive.targetNodeId) === controller.id) {
          this.blackboard.occupiedNodeIds.delete(directive.targetNodeId);
        }
        directive = this.buildDirective(
          controller,
          playerTarget,
          tierProfile,
          pressureProfile,
          hasDirectSight,
          playerDistance,
          tookDamage,
          casualty,
        );
        this.lastDirectiveByEnemyId.set(controller.id, directive);
        if (directive.targetNodeId) {
          this.blackboard.occupiedNodeIds.set(directive.targetNodeId, controller.id);
        }
        // First plan after a wave spawn lands on the same frame for everyone,
        // so phase the first re-plan by index; afterwards a flat interval
        // preserves that stagger.
        this.nextPlanAtSByEnemyId.set(
          controller.id,
          previousPlanAtS === undefined
            ? this.waveElapsedS + (DIRECTIVE_PLAN_INTERVAL_S * (index + 1)) / Math.max(1, this.controllers.length)
            : this.waveElapsedS + DIRECTIVE_PLAN_INTERVAL_S,
        );
        this.healthAtLastPlanByEnemyId.set(controller.id, controller.getHealth());
      } else {
        directive.hasDirectSight = hasDirectSight;
        directive.directiveAgeS = this.waveElapsedS - (memory?.startedAtS ?? this.waveElapsedS);
        directive.hesitating = !!memory?.cover && this.waveElapsedS + 1e-9 < memory.cover.dashAtS;
      }

      // Token coordination mutates allowFire for this frame. Restore the
      // tactical planner's durable intent before every coordination pass.
      directive.allowFire = directive.tacticalAllowFire ?? directive.allowFire;
      preparedUpdates.push({ controller, directive });
    }

    this.coordinateAttackTokens(preparedUpdates, this.blackboard.currentTier);
    this.formation.plan(preparedUpdates, worldColliders, enemyDt, this.gameplayTuning.enemy.movement.formationSpacingM);

    for (const { controller, directive } of preparedUpdates) {
      controller.step(
        enemyDt,
        directive,
        this.targetsScratch,
        worldColliders,
        this.aabbScratch,
        bulletTime ? null : this.handleEnemyShot,
        this.handlePerception,
        this.formation.get(controller.id),
        this.managedDuels && this.assaultCall?.caller !== controller,
      );
      if (bulletTime) {
        const ray = controller.firedShot();
        if (ray) this.projectiles.launch(ray);
      }
    }

    this.resolveLiveBotOverlaps(worldColliders);

    this.updateWaveTransition(deltaSeconds);

    const audio = this.weaponAudio?.isMuted?.() ? null : this.weaponAudio;
    for (let i = 0; i < this.controllers.length; i += 1) {
      const controller = this.controllers[i]!;
      const visual = this.visuals[i];
      const reaction = controller.consumeHitReaction();
      const pos = controller.getPosition();
      const hitReaction = visual ? resolveVisualHitReaction(reaction, pos, playerTarget.position) : null;

      // A headless replay still earns kills and releases reinforcement slots.
      if (controller.isDead()) {
        if (!this.deathFadeStarted.has(i)) {
          this.deathFadeStarted.set(i, this.waveElapsedS);
          this.rankedSight.delete(controller);
          if (this.assault) this.assaultKills++;
          if (audio && playerHealth > 0) this.reportWitnessedDeath(controller, playerTarget, worldColliders);
          visual?.startDeathFade(hitReaction, worldColliders);
          const deathPos = controller.getPosition();
          this.onEnemyKilled?.(
            controller.name,
            controller.wasLastHitHeadshot(),
            { x: deathPos.x, y: deathPos.y, z: deathPos.z },
            this.reserveIndexByEnemyId.get(controller.id) ?? i,
          );
        }
        visual?.updateDeathFade(enemyDt, this.viewerEye);
        continue;
      }

      if (!visual) continue;
      const distanceToPlayerM = distanceM(pos.x, pos.z, playerTarget.position.x, playerTarget.position.z);
      // The first-person near fade only applies at the same elevation.
      const eyeY = playerPos.y + playerEyeHeightM - pos.y;
      const viewerDistanceM = distanceToPlayerM < 1
        ? Math.hypot(distanceToPlayerM, Math.max(0, -eyeY, eyeY - controller.getHeightM()))
        : distanceToPlayerM;

      if (hitReaction) visual.triggerHitReaction(hitReaction);

      // Keep the rifle aligned to the same stance and aim ray as the simulation.
      const yaw = controller.getYaw();
      const engaged = controller.hasDirectSight();
      const yawDelta = engaged ? Math.atan2(pos.x - playerPos.x, pos.z - playerPos.z) - yaw : 0;
      const targetY = playerPos.y + Math.min(playerTarget.aimHeightM, ENEMY_EYE_HEIGHT_M);
      const directive = this.lastDirectiveByEnemyId.get(controller.id);
      visual.update(pos.x, pos.y, pos.z, yaw, true,
        enemyDt, controller.isGrounded(), worldColliders.traversalSurfaces,
        viewerDistanceM, {
          engaged, distance: distanceToPlayerM,
          crouch: this.managedDuels ? controller.getCrouchProgress() : undefined,
          jump: controller.getJumpProgress(),
          // Follow the same enemy-time clock and tier as the actual transfer.
          // A RELOAD order can include moving to cover before the hand leaves.
          reloadPhase: directive && controller.isReloading()
            ? Math.min(1, controller.getReloadElapsedS() / directive.tierProfile.reloadTimeS) : undefined,
          dashTarget: directive?.hesitating && !this.gameplayTuning.touch.enabled ? directive.movePoint : null,
          radioPhase: this.assaultCall?.caller === controller
            ? 1 - (this.assaultCall.endS - this.waveElapsedS) / ASSAULT_CALL_S : 0,
          aimYaw: Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta)),
          aimPitch: engaged ? Math.atan2(targetY - pos.y - controller.getEyeHeightM(), distanceToPlayerM) : 0,
        });

      // Consume contacts even during cooldown. A rig arriving mid-stride must
      // not replay a fallback footfall while its 120 ms sound is still playing.
      const step = visual.consumeFootstep() && this.waveElapsedS >= this.nextFootstepAtS[i]!;
      if (step) this.nextFootstepAtS[i] = this.waveElapsedS + .12;
      const firing = controller.isFiring();
      if (firing) visual.triggerShotFx();
      // Emit a transient bearing only for a real sound. The local mute
      // switch, display refresh and number of observation reads have no say.
      if (this.onEnemySound && playerHealth > 0) {
        // Managed controllers get no bearing for muffled sounds. Use the
        // rifle audio's 60 m far range and trace only when a hint is due.
        const shotDue = firing && this.waveElapsedS >= this.nextHeardShotS && (!this.ranked || distanceToPlayerM < 60);
        const stepDue = step && distanceToPlayerM < 18 && this.waveElapsedS >= this.nextHeardStepS;
        const legacyCue = !this.ranked && (shotDue || distanceToPlayerM < 6);
        if ((shotDue || stepDue) && (legacyCue || hasLineOfSight(pos, controller.getEyeHeightM(),
          playerTarget.position, playerTarget.aimHeightM, worldColliders, [], this.audioLosScratch))) {
          if (shotDue) this.nextHeardShotS = this.waveElapsedS + .25;
          this.nextHeardStepS = this.waveElapsedS + (shotDue ? .25 : .4);
          this.onEnemySound(shotDue ? "gunshot" : "footstep", Math.atan2(pos.x - playerPos.x, playerPos.z - pos.z));
        }
      }
      if (audio) {
        const task = this.squadTaskByEnemyId.get(controller.id);
        const sight = this.lastDirectiveByEnemyId.get(controller.id)?.hasDirectSight ?? false;
        const kind = this.enemyCalls.observe(controller.id, this.waveElapsedS, {
          sight, firing, hit: hitReaction !== null, reloading: controller.isReloading(),
          movement: task?.kind === "flank" ? "flank"
            : task?.advancing || controller.getState() === "PRESSURE" ? "push"
            : !sight && task?.kind === "clear" ? "search" : null,
        });
        const call = kind && playerHealth > 0 && this.enemyCalls.canSpeak(kind, controller.id, this.waveElapsedS, distanceToPlayerM);
        const reload = kind === "reload" && distanceToPlayerM < 20;
        const options = firing || call || reload || (step && distanceToPlayerM < 20)
          ? this.enemySoundPosition(controller, playerTarget, distanceToPlayerM, worldColliders)
          : undefined;
        if (step) audio.playEnemyFootstep(Math.min(1, distanceToPlayerM / 20), options,
          distanceToPlayerM < 20 ? footingAt(this.calloutMap, pos) : undefined);
        if (options) {
          if (call) this.enemyCalls.consider(kind, options);
          if (reload) audio.playEnemyReload(options);
          if (firing) {
            options.enclosure = this.shotEnclosure?.(pos.x, pos.z) ?? 0;
            const miss = controller.missedShot();
            if (!bulletTime && miss && this.audioListener && playerHealth > 0) {
              const pass = closestPass(miss, playerTarget.position, playerTarget.aimHeightM, this.audioListener.matrixWorld.elements);
              if (pass && hasLineOfSight(pass.point, 0, playerTarget.position, playerTarget.aimHeightM,
                worldColliders, [], this.audioLosScratch)) options.pass = pass;
            }
            audio.playAk47ShotQuiet(options);
          }
        }
      }
      visual.updateFx(enemyDt);
    }
    if (audio) {
      this.enemyCalls.dispatch(this.waveElapsedS, audio, this.controllers, playerTarget, running, this.calloutMap,
        source => {
          const pos = source.getPosition();
          return this.enemySoundPosition(source, playerTarget, distanceM(pos.x, pos.z, playerPos.x, playerPos.z), worldColliders);
        });
    }
    // Finish every kill callback and witness reaction before recycling any
    // slot. A new life first participates in perception and fire next tick.
    if (this.assault) this.updateAssault(worldColliders);
    else if (this.reserves) this.releaseReserves(worldColliders);
  }

  private updateAssault(world: WorldColliders): void {
    const losses = this.deathFadeStarted.size;
    if (losses < 2) return;
    const wiped = losses === MAX_LIVE_ENEMIES;
    if (this.assaultCall) {
      const { caller, endS, zoneId } = this.assaultCall;
      if (caller.isDead()) {
        this.onAssaultCall?.("interrupted");
      } else if (this.waveElapsedS >= endS) {
        this.backupZone = zoneId;
        this.onAssaultCall?.("completed");
      } else return;
      this.assaultCall = null;
      this.backupDue = true;
    }
    if (!this.backupDue) {
      if (this.waveElapsedS < this.nextPairS && !wiped) return;
      // Do not chain radio cues through a multi-kill. During radio silence
      // the next pair enters on schedule and searches without the report.
      if (this.waveElapsedS >= this.nextCallS) {
        for (const witness of this.controllers) {
          if (witness.isDead() || witness.isReloading() || !witness.hasDirectSight()) continue;
          const intel = this.pickFreshKnowledge(this.localKnowledgeByEnemyId.get(witness.id), 2, .2);
          if (!intel?.zoneId) continue;
          this.assaultCall = { caller: witness, zoneId: intel.zoneId, endS: this.waveElapsedS + ASSAULT_CALL_S };
          this.nextCallS = this.waveElapsedS + 3;
          this.onAssaultCall?.("started");
          return;
        }
      }
      this.backupDue = true;
    }
    this.releaseReserves(world);
  }

  private releaseReserves(world: WorldColliders): void {
    const released = this.waveNames.length - MAX_LIVE_ENEMIES - this.reserves;
    const killed = released + this.deathFadeStarted.size;
    const due = this.assault ? 2 : Math.min(this.reserves, 2 * Math.floor(killed / RESERVE_PAIR_KILLS) - released);
    if (due <= 0) return;

    // Reuse older falls first within each visibility group. Give a recent
    // visible impact a short grace period on the run clock, even in Bullet
    // Time. A complete wipe must immediately bring in the next squad.
    const wiped = this.deathFadeStarted.size === MAX_LIVE_ENEMIES;
    const ready: number[] = [];
    const visible: number[] = [];
    for (const [slot, start] of this.deathFadeStarted) {
      const p = this.controllers[slot]!.getPosition();
      const exposed = hasLineOfSight(this.viewerEye, 0, p, 0.4, world, NO_RESPAWN_BLOCKERS, this.respawnLosScratch)
        || hasLineOfSight(this.viewerEye, 0, p, ENEMY_EYE_HEIGHT_M, world, NO_RESPAWN_BLOCKERS, this.respawnLosScratch);
      if (!exposed) ready.push(slot);
      else if (wiped || this.waveElapsedS - start >= VISIBLE_FALL_GRACE_S) visible.push(slot);
      if (ready.length >= due) break;
    }
    ready.push(...visible);
    if (ready.length < 2) return;

    const player = this.lastPlayerPosition;
    const playerZone = findZoneForPoint(this.tacticalGraph, player.x, player.z, player.y);
    // A completed radio call takes precedence. Otherwise occasionally send
    // one pair to guard the public hunt, leaving the rest of the map active.
    // Stop sending pairs down the same defended sightline. Cover the
    // advertised district instead, until the squad loses that report.
    const hunt = this.ranked && this.huntZoneId && !this.backupZone
      && (this.waveElapsedS >= this.nextHuntPairS || this.heldApproach)
      ? this.tacticalGraph?.zoneById.get(this.huntZoneId) : null;
    const center = hunt ? zoneCenter(hunt) : null;
    const room = hunt ?? playerZone;
    const steps = room ? this.buildZoneDistanceMap(room.id) : null;
    const choices: { point: PreparedSpawn; score: number }[] = [];
    for (const point of this.preparedSpawns ?? []) {
      const { node, spawnX, spawnZ } = point;
      if (!node.adjacency.length || node.zoneId === playerZone?.id || this.blackboard.occupiedNodeIds.has(node.id)) continue;
      const distance = distanceM(spawnX, spawnZ, player.x, player.z);
      if (distance < RESERVE_MIN_RANGE_M || (steps && !steps.has(node.zoneId))) continue;
      // Prefer nearby lanes with a short route. Never relax concealment,
      // room, or body clearance to meet the preferred distance.
      const zonesAway = steps?.get(node.zoneId) ?? 0;
      const score = center
        ? distanceM(spawnX, spawnZ, center.x, center.z) + zonesAway * 4
        : Math.abs(distance - RESERVE_TARGET_RANGE_M) + zonesAway * .5;
      choices.push({ point, score });
    }
    choices.sort((a, b) => a.score - b.score);
    let placed = 0;
    let partner: EnemySpawnDebugSnapshot | null = null;
    for (const { point } of choices) {
      const { node, spawnX, spawnY, spawnZ } = point;
      if (partner && distanceSq(spawnX, spawnZ, partner.spawnX, partner.spawnZ) < RESERVE_MIN_SPACING_M ** 2) continue;
      if (this.controllers.some(controller => {
        if (controller.isDead()) return false;
        const p = controller.getPosition();
        return distanceSq(spawnX, spawnZ, p.x, p.z) < RESERVE_MIN_SPACING_M ** 2;
      })) continue;
      const check = this.validateSpawnPoint(spawnX, spawnZ, world, node.zoneId);
      if (!check.valid || check.actualZoneId !== node.zoneId || check.spawnY !== spawnY) continue;
      if (world.hasTraversalSurfaces && !world.traversalSurfaces.sample(spawnX, spawnZ)) continue;
      if (!this.concealedEntry(point, world)) continue;
      const debug = this.createSpawnDebugSnapshot(spawnX, spawnY, spawnZ, check, "none", null);
      // Release a pair together only after both entrances and both slots
      // are ready. A wipe can release all three pairs in the same update.
      if (!partner) {
        partner = debug;
        continue;
      }
      const first = ready[placed]!, second = ready[placed + 1]!;
      this.activateReserve(first, partner, world);
      this.activateReserve(second, debug, world);
      if (this.assault) {
        if (this.backupZone) this.dispatchAssaultPair(first, second, this.backupZone);
        else if (hunt) {
          this.dispatchAssaultPair(first, second, hunt.id, true);
          this.nextHuntPairS = this.waveElapsedS + HUNT_PAIR_INTERVAL_S;
        }
        this.backupZone = null;
        this.backupDue = false;
        this.nextPairS = this.waveElapsedS + .5;
      }
      partner = null;
      placed += 2;
      if (placed === due || placed + 2 > ready.length) break;
    }
  }

  // Split the next pair across distinct approaches to the last reported
  // room or public hunt. Guards already inside can take up firing positions
  // directly. These one-time orders yield immediately to direct contact.
  private dispatchAssaultPair(first: number, second: number, room: string, hunt = false): void {
    const graph = this.tacticalGraph;
    if (!graph) return;
    const entries = graph.zoneNodes.get(room)?.filter(node => node.tags.includes("entry-node")) ?? [];
    for (const slot of [first, second]) {
      const controller = this.controllers[slot]!;
      const pos = controller.getPosition();
      const from = findNearestTacticalNode(graph, pos.x, pos.z);
      if (!from) continue;
      const outside = !hunt || from.zoneId !== room;
      const target = entries.map(node => ({ node, path: this.findTacticalPathCached(from.id, node.id, outside) }))
        .filter(({ path, node }) => path.at(-1) === node.id)
        .sort((a, b) => this.routeLength(a.path) - this.routeLength(b.path))[0]?.node
        ?? graph.nodeById.get(graph.zoneCenterNodeIds.get(room)!);
      if (!target) continue;
      const index = entries.indexOf(target);
      if (index >= 0) entries.splice(index, 1);
      this.openingOrders.set(controller.id, { target, startS: 0, untilS: this.waveElapsedS + 8, hunt });
    }
  }

  private concealedEntry(point: PreparedSpawn, world: WorldColliders): boolean {
    const { spawnX: x, spawnY: y, spawnZ: z } = point;
    const eye = this.viewerEye;
    // One solid wall must hide all eight corners of the padded raider
    // and rifle box. Separate occluders could leave a doorway between rays.
    const radius = .9;
    const top = y + ENEMY_HEIGHT_M + .1;
    world.queryCandidates({
      minX: Math.min(eye.x, x - radius), maxX: Math.max(eye.x, x + radius),
      minY: Math.min(eye.y, y), maxY: Math.max(eye.y, top),
      minZ: Math.min(eye.z, z - radius), maxZ: Math.max(eye.z, z + radius),
    }, this.spawnCollisionScratch);
    for (const wall of this.spawnCollisionScratch) {
      if (wall.kind !== "wall") continue;
      // Unnormalized directions use segment fractions. Leave the last
      // percent clear so the wall is in front of even the closest corner.
      const covered = (px: number, py: number, pz: number) => {
        const hit = rayVsAabb(eye.x, eye.y, eye.z, px - eye.x, py - eye.y, pz - eye.z, .99, wall);
        return hit > 0 && Number.isFinite(hit);
      };
      if (!covered(x, y + ENEMY_EYE_HEIGHT_M, z)) continue;
      if ([x - radius, x + radius].every(px => [z - radius, z + radius].every(pz =>
        covered(px, y, pz) && covered(px, top, pz)))) return true;
    }
    return false;
  }

  private activateReserve(slot: number, spawn: EnemySpawnDebugSnapshot, world: WorldColliders): void {
    const controller = this.controllers[slot]!;
    const id = controller.id;
    const index = this.assault ? MAX_LIVE_ENEMIES + this.assaultArrivals++ : this.waveNames.length - this.reserves;
    this.reserveIndexByEnemyId.set(id, index);
    if (!this.assault) this.reserves--;
    this.deathFadeStarted.delete(slot);
    this.nextFootstepAtS[slot] = 0;
    this.publicTargetIds.delete(controller);
    this.rankedSight.delete(controller);
    this.enemyCalls.retire(id);
    this.formation.retire(id);
    // Dead slots have already surrendered their directives, tasks and
    // attack tokens above. Forget private knowledge and in-flight replies.
    this.openingOrders.delete(id);
    this.directiveMemoryByEnemyId.delete(id);
    this.localKnowledgeByEnemyId.delete(id);
    this.sharedKnowledgeByEnemyId.delete(id);
    this.lastReportAtS.delete(id);
    // Teammates retain the reported location, but can't mistake the
    // incoming raider for the witness when planning a flank.
    for (const contact of this.sharedKnowledgeByEnemyId.values()) {
      if (contact.sourceEnemyId === id) delete contact.sourceEnemyId;
    }
    for (let i = this.pendingSharedReports.length - 1; i >= 0; i--) {
      const report = this.pendingSharedReports[i]!;
      if (report.targetEnemyId === id) this.pendingSharedReports.splice(i, 1);
      else if (report.contact.sourceEnemyId === id) delete report.contact.sourceEnemyId;
    }
    const { spawnX: x, spawnY: y, spawnZ: z } = spawn;
    this.spawnDebugByEnemyId.set(id, spawn);
    const name = this.assault ? this.callsigns.nextReserve(this.controllers.map(c => c.name)) : this.waveNames[index]!;
    controller.reset(x, z, deriveSubSeed(this.waveSeed, `reserve_${index}`), y, name);
    const visual = this.visuals[slot];
    if (!visual) return;
    visual.nameSprite.rename(controller.name);
    visual.reset();
    visual.update(x, y, z, controller.getYaw(), true, 0, true, world.traversalSurfaces);
  }

  private enemySoundPosition(
    source: Pick<EnemyController, "id" | "getPosition"> & Partial<Pick<EnemyController, "getEyeHeightM">>,
    player: EnemyTarget, rangeM: number, world: WorldColliders,
  ): EnemyAk47ShotOptions {
    const pos = source.getPosition();
    const eyeHeight = source.getEyeHeightM?.() ?? ENEMY_EYE_HEIGHT_M;
    const spatial = this.audioListener
      ? computeListenerSpatial(this.audioListener.matrixWorld.elements, pos.x, pos.y + eyeHeight, pos.z)
      : { pan: 0, behind: 0 };
    // Query geometry only when a cue actually plays. Bodies and the
    // shooter's facing direction do not block sound.
    const occluded = !hasLineOfSight(pos, eyeHeight, player.position, player.aimHeightM,
      world, [], this.audioLosScratch);
    const solid = occluded && this.audioLosScratch.hit.colliderKind !== "prop";
    return { sourceId: source.id, distanceM: rangeM, ...spatial, occluded, solid };
  }

  private reportWitnessedDeath(fallen: EnemyController, player: EnemyTarget, world: WorldColliders): void {
    const position = fallen.getPosition();
    const target: EnemyTarget = { id: fallen.id, position, aimHeightM: fallen.getEyeHeightM(), team: "enemy", health: 0 };
    for (const witness of this.controllers) {
      if (witness.isDead()) continue;
      const pos = witness.getPosition();
      if (distanceM(pos.x, pos.z, position.x, position.z) > 12) continue;
      const rangeM = distanceM(pos.x, pos.z, player.position.x, player.position.z);
      if (this.enemyCalls.canSpeak("down", witness.id, this.waveElapsedS, rangeM)
        && witness.canSeeTarget(target, world, this.aabbScratch)) {
        this.enemyCalls.consider("down", this.enemySoundPosition(witness, player, rangeM, world));
      }
    }
  }

  private coordinateAttackTokens(
    preparedUpdates: readonly {
      controller: EnemyController;
      directive: EnemyDirective;
    }[],
    tier: number,
  ): void {
    const clampedTier = clampEnemyTier(tier);
    const attackerLimit = Math.min(MAX_LIVE_ENEMIES,
      this.gameplayTuning.waves.simultaneousAttackerLimitByTier[clampedTier]! + Math.floor(this.pressureStep / 2));
    const spacing = this.managedDuels ? assaultBurstSpacing(this.waveElapsedS) : 1;
    const staggerS = this.gameplayTuning.waves.burstStartStaggerMsByTier[clampedTier]! / 1_000 / this.assaultTempo * spacing;
    const usesCoordination = attackerLimit < MAX_LIVE_ENEMIES || staggerS > 0;

    if (!usesCoordination) {
      this.attackTokenHolders.clear();
      this.startedAttackTokenHolders.clear();
      this.nextAttackTokenGrantAtS = 0;
      for (const { controller, directive } of preparedUpdates) {
        controller.consumeCompletedBurst();
        directive.allowFire = directive.tacticalAllowFire ?? directive.allowFire;
      }
      return;
    }

    const candidateIds = preparedUpdates
      .filter(({ controller, directive }) => (
        this.assaultCall?.caller !== controller
        && (directive.tacticalAllowFire ?? directive.allowFire)
        && directive.hasDirectSight
        // A bot still rounding a corner cannot start a burst. Granting it a
        // token would stall the entire squad until it reached its waypoint.
        && (!this.ranked
          || (directive.state !== "ROTATE" && directive.state !== "RELOAD" && directive.state !== "FALLBACK" && !controller.isReloading()))
      ))
      .map(({ controller }) => controller.id);
    const candidateIdSet = new Set(candidateIds);

    for (const { controller } of preparedUpdates) {
      if (
        this.attackTokenHolders.has(controller.id)
        && !this.startedAttackTokenHolders.has(controller.id)
        && controller.isFiring()
      ) {
        this.startedAttackTokenHolders.add(controller.id);
        if (staggerS > 0) {
          const nextGrantAtS = this.waveElapsedS + staggerS;
          this.nextAttackTokenGrantAtS = this.nextAttackTokenGrantAtS === null
            ? nextGrantAtS
            : Math.max(this.nextAttackTokenGrantAtS, nextGrantAtS);
        }
      }

      const completedBurst = controller.consumeCompletedBurst();
      if (
        this.attackTokenHolders.has(controller.id)
        && (completedBurst || !candidateIdSet.has(controller.id))
      ) {
        const hadStarted = this.startedAttackTokenHolders.delete(controller.id);
        this.attackTokenHolders.delete(controller.id);
        if (!hadStarted && this.nextAttackTokenGrantAtS === null) {
          this.nextAttackTokenGrantAtS = this.waveElapsedS + staggerS;
        }
      }
    }
    for (const enemyId of this.attackTokenHolders) {
      if (!candidateIdSet.has(enemyId)) {
        const hadStarted = this.startedAttackTokenHolders.delete(enemyId);
        this.attackTokenHolders.delete(enemyId);
        if (!hadStarted && this.nextAttackTokenGrantAtS === null) {
          this.nextAttackTokenGrantAtS = this.waveElapsedS + staggerS;
        }
      }
    }

    while (
      this.attackTokenHolders.size < attackerLimit
      && this.nextAttackTokenGrantAtS !== null
      && this.waveElapsedS + 1e-9 >= this.nextAttackTokenGrantAtS
    ) {
      const selection = selectNextAttackTokenHolder(
        candidateIds,
        this.attackTokenHolders,
        this.nextAttackTokenCandidateIndex,
      );
      this.nextAttackTokenCandidateIndex = selection.nextIndex;
      if (!selection.enemyId) break;
      this.attackTokenHolders.add(selection.enemyId);
      this.startedAttackTokenHolders.delete(selection.enemyId);
      if (staggerS > 0) {
        // The next stagger begins when this newly admitted shooter actually
        // starts its burst, not when it begins turning/reacting. Otherwise all
        // reaction timers can expire together and defeat the burst stagger.
        this.nextAttackTokenGrantAtS = null;
        break;
      }
      this.nextAttackTokenGrantAtS = this.waveElapsedS;
    }

    for (const { controller, directive } of preparedUpdates) {
      const tacticalAllowFire = directive.tacticalAllowFire ?? directive.allowFire;
      directive.allowFire = tacticalAllowFire && this.attackTokenHolders.has(controller.id);
    }
  }

  /**
   * Advances only the between-wave clock. Game can call this while normal
   * simulation is suspended so AI, player, and buff clocks remain frozen.
   */
  updateWaveTransition(deltaSeconds: number): boolean {
    if (!this.allDead()) return false;
    this.projectiles.clear();

    if (this.waveRespawnTimer === null) {
      this.waveRespawnTimer = this.gameplayTuning.flow.intermissionDurationS;
      if (this.waveRespawnTimer > 0) return false;
    } else if (this.gameplayTuning.flow.autoAdvance) {
      this.waveRespawnTimer = Math.max(0, this.waveRespawnTimer - Math.max(0, deltaSeconds));
    }

    if (this.waveRespawnTimer > 0 || !this.worldCollidersRef || !this.hasLastPlayerPosition) {
      return false;
    }

    this.spawn(this.worldCollidersRef, {
      mode: "respawn",
      playerPos: this.lastPlayerPosition,
    });
    this.onNewWave?.(this.waveNumber);
    return true;
  }

  /** Marks an active all-dead countdown ready; updateWaveTransition(0) spawns. */
  skipWaveCountdown(): boolean {
    if (!this.allDead() || this.waveRespawnTimer === null) return false;
    this.waveRespawnTimer = 0;
    return true;
  }

  private resolveLiveBotOverlaps(worldColliders: WorldColliders): void {
    const liveControllers = this.controllers.filter((controller) => !controller.isDead());
    if (liveControllers.length < 2) return;

    for (let pass = 0; pass < LIVE_BOT_DEPENETRATION_PASSES; pass += 1) {
      for (let i = 0; i < liveControllers.length - 1; i += 1) {
        const first = liveControllers[i]!;
        for (let j = i + 1; j < liveControllers.length; j += 1) {
          const second = liveControllers[j]!;
          const firstPos = first.getPosition();
          const secondPos = second.getPosition();
          if (firstPos.y >= secondPos.y + second.getHeightM() || secondPos.y >= firstPos.y + first.getHeightM()) continue;
          let dx = secondPos.x - firstPos.x;
          let dz = secondPos.z - firstPos.z;
          let distance = Math.hypot(dx, dz);
          if (distance >= LIVE_BOT_MIN_SEPARATION_M) continue;

          const overlapM = LIVE_BOT_MIN_SEPARATION_M - distance;
          if (distance < 0.0001) {
            const stableSeed = (i + 1) * 97 + (j + 1) * 53;
            if (stableSeed % 2 === 0) {
              dx = stableSeed % 4 < 2 ? 1 : -1;
              dz = 0;
            } else {
              dx = 0;
              dz = stableSeed % 4 < 2 ? 1 : -1;
            }
            distance = 1;
          }

          if (overlapM <= 0) continue;
          const inverseDistance = 1 / distance;
          const pushX = dx * inverseDistance * overlapM * 0.5;
          const pushZ = dz * inverseDistance * overlapM * 0.5;
          first.nudgeWithCollision(-pushX, -pushZ, worldColliders);
          second.nudgeWithCollision(pushX, pushZ, worldColliders);
        }
      }
    }
  }

  // Plan from the squad's starting positions only. Even on later waves
  // these orders carry no information about a silent player's location.
  private assignOpeningRoutes(): void {
    this.openingOrders.clear();
    const graph = this.tacticalGraph;
    if (!graph) return;
    if (this.assault && this.assumedPlayerSpawnZoneId) {
      const goal = graph.nodeById.get(graph.zoneCenterNodeIds.get(this.assumedPlayerSpawnZoneId)!);
      if (goal) {
        for (const bot of this.controllers.slice(0, 6)) {
          this.openingOrders.set(bot.id, { target: goal, startS: 0, untilS: 9 });
        }
        return;
      }
    }
    const starts = this.controllers.flatMap(bot => {
      const { x, z } = bot.getPosition();
      const node = findNearestTacticalNode(graph, x, z);
      return node ? [{ id: bot.id, node }] : [];
    });
    const send = (goal: string, startS: number, staggerFromM = Infinity) => {
      const target = graph.nodeById.get(goal);
      if (!target || [...this.openingOrders.values()].some(order => order.target === target)) return Infinity;
      const arch = target.tags.includes("entry-node");
      const steps = this.buildZoneDistanceMap(target.zoneId);
      const estimate = (node: TacticalNode) => distanceM(node.x, node.z, target.x, target.z)
        + 4 * (steps.get(node.zoneId) ?? Infinity);
      const nearby = starts.filter(({ id, node }) => node.zoneId !== target.zoneId && !this.openingOrders.has(id));
      nearby.sort((a, b) => estimate(a.node) - estimate(b.node));
      let best = Infinity;
      let runner = "";
      let length = Infinity;
      // Only compare routes for the two nearest candidates per assignment.
      for (const { id, node } of nearby.slice(0, 2)) {
        const path = this.findTacticalPathCached(node.id, goal, arch);
        if (path.at(-1) !== goal) continue;
        const distance = this.routeLength(path);
        if (this.waveNumber > 1 && distance > 32) continue;
        // Both leave immediately. Prefer routes differing by about two seconds.
        const cost = distance + (Math.abs(distance - staggerFromM) < 6 ? 14 : 0);
        if (cost >= best) continue;
        best = cost;
        runner = id;
        length = distance;
      }
      if (runner) this.openingOrders.set(runner, { target, startS });
      return length;
    };
    const west = send("edge:FOUNTAIN_COURT->LINK_WEST_MID", 0);
    send("edge:FOUNTAIN_COURT->LINK_EAST_MID", 0, west);
    // Adaptive starts can put an entire flank too far from mid. Cover
    // a nearby junction instead of spending the whole opening in transit.
    for (const { id, node } of starts) {
      if (this.openingOrders.size === 2) break;
      if (this.openingOrders.has(id)) continue;
      const steps = this.buildZoneDistanceMap(node.zoneId);
      const junction = findNearestTacticalNode(graph, node.x, node.z, n => n.nodeType === "zone_center"
        && n.zoneId !== node.zoneId && (steps.get(n.zoneId) ?? Infinity) <= 2
        && (graph.zoneAdjacency.get(n.zoneId)?.length ?? 0) >= 3
        && ![...this.openingOrders.values()].some(o => o.target.zoneId === n.zoneId));
      if (junction) this.openingOrders.set(id, { target: junction, startS: 0 });
    }
    // The second runners leave a second later to bring the two patrols
    // together on the shared approach, then split into separate rooms.
    send("zone:PALM_COURT", 1.5);
    send("zone:BATH_COURT", .5);
    send("zone:LOOM_HALL", 1.5);
    send("zone:DYERS_DOGLEG", .5);
    send("zone:INDIGO_YARD", 1);
  }

  private routeLength(path: readonly string[]): number {
    let length = 0;
    for (let i = 1; i < path.length; i++) {
      const from = this.tacticalGraph!.nodeById.get(path[i - 1]!)!;
      const to = this.tacticalGraph!.nodeById.get(path[i]!)!;
      length += distanceM(from.x, from.z, to.x, to.z);
    }
    return length;
  }

  private buildDirective(
    controller: EnemyController,
    playerTarget: EnemyTarget,
    tierProfile: ReturnType<typeof resolveEnemyTierProfile>,
    pressureProfile: PressureProfile,
    hasDirectSight: boolean,
    playerDistance: number,
    tookDamage = false,
    casualty?: EnemyTarget,
  ): EnemyDirective {
    const role = this.blackboard.assignedRoleByEnemyId.get(controller.id) ?? "rifler";
    const roleRank = this.blackboard.roleRankByEnemyId.get(controller.id) ?? 0;
    const effectiveActiveFlankers = tierProfile.activeFlankers > 0
      ? Math.max(tierProfile.activeFlankers, pressureProfile.flankBudget)
      : 0;
    const activeRole: EnemyRole =
      role === "flanker" && roleRank >= effectiveActiveFlankers
        ? "rifler"
        : role;

    const controllerPos = controller.getPosition();
    const currentZone = findZoneForPoint(this.tacticalGraph, controllerPos.x, controllerPos.z);
    const currentNode = findNearestTacticalNode(this.tacticalGraph, controllerPos.x, controllerPos.z,
      currentZone ? n => n.zoneId === currentZone.id : undefined);
    const currentLane = currentNode?.lane ?? laneFromPosition(controllerPos.x);
    const laneAssignments = this.buildLaneAssignments(controller.id);
    const contact = hasDirectSight
      ? this.createContactEstimate(playerTarget.position, "visual", 1.2, 1.0, controller.id, true, false)
      : this.pickKnowledge(
        controller.id,
        activeRole,
        currentLane,
        controllerPos.x,
        controllerPos.z,
        tierProfile,
        pressureProfile,
      );
    const fallingBack = controller.isReloading()
      || (tierProfile.mandatoryReloadFallback && controller.getMag() <= 6 && controller.getReserve() > 0);
    const previous = this.directiveMemoryByEnemyId.get(controller.id);
    const previousTask = this.squadTaskByEnemyId.get(controller.id);
    this.squadTaskByEnemyId.delete(controller.id);
    // A distant report should not turn the outer patrol around at the
    // first corner. Keep reporting sightings and react to local danger.
    const order = this.openingOrders.get(controller.id);
    const opening = this.assault ? order && this.waveElapsedS < (order.untilS ?? 0) ? order : undefined
      : this.searchPhase === "caution" ? order : undefined;
    const knowledge = opening && this.assault && !hasDirectSight && !tookDamage ? null
      : opening && !this.assault && contact && !tookDamage && !casualty && !fallingBack
      && (opening.startS > 0 || contact.lane !== currentLane)
      && currentZone?.id !== opening.target.zoneId
      && distanceM(controllerPos.x, controllerPos.z, contact.x, contact.z) > LONG_SIGHT_OVERWATCH_RANGE_M
      ? null : contact;
    const interruptedPatrol = (knowledge || fallingBack || this.closingWave) && this.openingOrders.delete(controller.id);
    const patrol = opening && !interruptedPatrol && this.waveElapsedS >= opening.startS ? opening.target : null;
    // A fast multi-kill can call reserves during the opening hold. Give
    // them an ordinary search route immediately, without any player intel.
    const searching = this.searchPhase !== "caution" || this.reserveIndexByEnemyId.has(controller.id);
    const searchBelief = !fallingBack && !knowledge && !patrol && searching
      ? this.pickSearchBelief(controller, activeRole, currentNode, controllerPos, previous?.finishSearch ?? previousTask)
      : null;
    const report = this.sharedKnowledgeByEnemyId.get(controller.id);
    const supported = knowledge && report?.zoneId === knowledge.zoneId && this.isHeldPosition(report);
    const flank = !fallingBack && !previousTask?.advancing && knowledge && currentNode && (supported || previousTask?.entryId)
      ? this.pickFlankEntry(controller.id, activeRole, currentNode, knowledge, previousTask, report)
      : null;
    // Reserve one direct approach. Flankers take separate entrances.
    const advance = !fallingBack && !flank && supported && !this.closingWave
      && distanceM(controllerPos.x, controllerPos.z, report.x, report.z) > 7
      && this.leadsApproach(controller.id, report);
    const overwatch = !advance && !flank && !pressureProfile.fullHunt && hasDirectSight
      && playerDistance > pressureProfile.overwatchRangeM && activeRole !== "flanker";
    const knowledgeAgeS = knowledge ? this.waveElapsedS - knowledge.timeS : Number.POSITIVE_INFINITY;
    const scoringMode = knowledge
      ? this.resolveScoringMode(knowledge, hasDirectSight, pressureProfile, knowledgeAgeS)
      : searchBelief
        ? (searchBelief.phase === "probe" ? "search" : searchBelief.phase === "sweep" ? "contain" : "collapse")
        : "caution";
    const contactZoneDistances = knowledge?.zoneId ? this.buildZoneDistanceMap(knowledge.zoneId) : null;

    let selection: NodeSelection;
    if (fallingBack) {
      selection = this.pickFallbackNode(controllerPos.x, controllerPos.z, knowledge);
    } else if (patrol) {
      selection = { node: patrol, score: 90 };
    } else if (overwatch && currentNode) {
      selection = { node: currentNode, score: 999 };
    } else if (flank) {
      selection = { node: flank, score: 100 };
    } else if ((advance || (this.closingWave && !hasDirectSight)) && knowledge?.zoneId && this.tacticalGraph) {
      const node = findNearestTacticalNode(this.tacticalGraph, knowledge.x, knowledge.z, n => n.zoneId === knowledge.zoneId);
      if (advance && node) {
        this.squadTaskByEnemyId.set(controller.id, {
          enemyId: controller.id, kind: "clear", zoneId: node.zoneId, lane: node.lane,
          reason: "confirmed approach", advancing: true, untilS: this.waveElapsedS + 2,
        });
      }
      selection = { node, score: 90 };
    } else if (searchBelief) {
      selection = { node: searchBelief.destination, score: searchBelief.score };
    } else {
      selection = this.pickRoleNode(
        activeRole,
        currentLane,
        currentNode?.zoneId ?? null,
        controllerPos.x,
        controllerPos.z,
        knowledge,
        laneAssignments,
        tierProfile,
        pressureProfile,
        scoringMode,
        contactZoneDistances,
      );
    }

    let targetNode = selection.node;
    let targetScore = selection.score;
    let state: EnemyState = "HOLD";
    let allowFire = false;
    let debugReason = knowledge
      ? `${knowledge.source} ${scoringMode}`
      : searchBelief
        ? `${searchBelief.taskKind} ${searchBelief.reason}`
      : activeRole === "anchor"
        ? "default lane hold"
        : "default rotation";

    const atTargetNode = !targetNode || distanceM(controllerPos.x, controllerPos.z, targetNode.x, targetNode.z) <= 1.2;
    const laneBuddyCount = targetNode ? laneAssignments.get(targetNode.lane) ?? 0 : 0;
    const knowledgeSuggestsSearch = Boolean(knowledge && (
      knowledge.source === "footstep"
      || knowledge.source === "radio"
      || knowledge.source === "hunt"
      || knowledge.radiusM >= 5.5
      || knowledge.confidence <= 0.72
    ));
    const effectiveCollapse = tierProfile.collapse || pressureProfile.collapseWeight >= 0.58 || scoringMode === "collapse";
    const pairSwingReady = tierProfile.pairSwing || pressureProfile.normalized >= 0.7;

    if (fallingBack) {
      state = atTargetNode ? "RELOAD" : "FALLBACK";
      debugReason = "reload fallback";
    } else if (overwatch && !patrol) {
      state = atTargetNode ? "OVERWATCH" : "ROTATE";
      allowFire = atTargetNode;
      debugReason = "direct long sight overwatch";
    } else if (!knowledge && searchBelief) {
      if (activeRole === "anchor") {
        state = atTargetNode
          ? (searchBelief.phase === "probe" ? "HOLD" : "INVESTIGATE")
          : "ROTATE";
      } else if (activeRole === "flanker") {
        state = atTargetNode
          ? (searchBelief.phase === "probe" ? "INVESTIGATE" : "PRESSURE")
          : "ROTATE";
      } else {
        state = atTargetNode
          ? (searchBelief.phase === "pinch" ? "PRESSURE" : "INVESTIGATE")
          : "ROTATE";
      }
      allowFire = atTargetNode && hasDirectSight;
    } else if (!knowledge) {
      state = atTargetNode ? "HOLD" : "ROTATE";
      debugReason = patrol ? "opening patrol" : activeRole === "anchor" ? "default lane hold" : "default rotation";
    } else if (activeRole === "flanker") {
      state = atTargetNode
        ? (effectiveCollapse ? "PRESSURE" : knowledgeSuggestsSearch ? "INVESTIGATE" : "PRESSURE")
        : "ROTATE";
      allowFire = atTargetNode && hasDirectSight;
      debugReason = effectiveCollapse ? "flanker collapse" : "active flank pressure";
    } else if (activeRole === "anchor") {
      state = atTargetNode
        ? (
          hasDirectSight
            ? "OVERWATCH"
            : effectiveCollapse && targetNode?.zoneId === knowledge.zoneId
              ? "INVESTIGATE"
              : pairSwingReady && laneBuddyCount > 0
                ? "PEEK"
                : "HOLD"
        )
        : "ROTATE";
      allowFire = atTargetNode && hasDirectSight;
      debugReason = hasDirectSight ? "anchor long hold" : effectiveCollapse ? "anchor contain" : "anchor hold";
    } else if (activeRole === "roamer") {
      state = atTargetNode
        ? (
          hasDirectSight
            ? "OVERWATCH"
            : effectiveCollapse
              ? "PRESSURE"
              : knowledgeSuggestsSearch
                ? "INVESTIGATE"
                : pairSwingReady && laneBuddyCount > 0
                  ? "PEEK"
                  : "HOLD"
        )
        : knowledgeSuggestsSearch
          ? "INVESTIGATE"
          : "ROTATE";
      allowFire = atTargetNode && hasDirectSight;
      debugReason = hasDirectSight ? "roamer direct hold" : effectiveCollapse ? "roamer collapse" : "roamer search";
    } else {
      state = atTargetNode
        ? (
          hasDirectSight
            ? "OVERWATCH"
            : effectiveCollapse
              ? "PRESSURE"
              : knowledgeSuggestsSearch
                ? "INVESTIGATE"
                : pairSwingReady && laneBuddyCount > 0
                  ? "PEEK"
                  : "HOLD"
        )
        : knowledgeSuggestsSearch
          ? "INVESTIGATE"
          : "ROTATE";
      allowFire = atTargetNode && hasDirectSight;
      debugReason = hasDirectSight ? "rifler direct hold" : effectiveCollapse ? "rifler collapse" : "rifler lane pressure";
    }

    if (!hasDirectSight && state === "OVERWATCH" && knowledgeAgeS > 0.4) {
      state = atTargetNode ? (knowledgeSuggestsSearch ? "INVESTIGATE" : "HOLD") : "ROTATE";
      allowFire = false;
      debugReason = `${debugReason} | stale overwatch release`;
    }

    const forceHuntReplan = Boolean(
      previous
      && effectiveCollapse
      && (knowledge || searchBelief)
      && this.waveElapsedS - previous.startedAtS >= pressureProfile.overdueCollapseS,
    );
    if (previous && !patrol && !searchBelief && !previousTask && !flank && !advance && this.waveElapsedS < previous.commitUntilS && !forceHuntReplan) {
      const sameNode = previous.targetNodeId === targetNode?.id;
      const scoreImprovedEnough = targetScore >= previous.score + SCORE_IMPROVEMENT_THRESHOLD;
      const criticalOverride =
        (hasDirectSight && !previous.hadDirectSight)
        || interruptedPatrol
        || previous.cover
        || state === "RELOAD"
        || state === "FALLBACK"
        || pressureProfile.fullHunt;

      if (!criticalOverride) {
        if (!sameNode && !scoreImprovedEnough) {
          targetNode = previous.targetNodeId
            ? this.tacticalGraph?.nodeById.get(previous.targetNodeId) ?? targetNode
            : targetNode;
          targetScore = previous.score;
          state = previous.state;
          debugReason = `${debugReason} | hysteresis hold`;
        } else if (sameNode && state !== previous.state) {
          state = previous.state;
          debugReason = `${debugReason} | state commit`;
        }
      }
    }

    if (pressureProfile.fullHunt && knowledge && state !== "RELOAD" && state !== "FALLBACK") {
      state = hasDirectSight ? "PRESSURE" : "INVESTIGATE";
      allowFire = resolveFullHuntFirePermission(hasDirectSight, this.gameplayTuning);
      debugReason = "full hunt mode";
    }

    // Keep following the chosen waypoint until arrival. Re-anchoring to the
    // nearest node mid-edge can select a portal whose path goes back through
    // the previous zone center, making the bot reverse forever between them.
    // Successive footsteps can change the destination every few metres.
    // Finish the current leg before changing course, even if a new report
    // changed the final goal. Sight, reloads and a new flank take priority.
    const continueLeg = previous?.state === "ROTATE" && !hasDirectSight && !fallingBack && !flank
      && previous.moveNodeId !== previous.targetNodeId;
    const previousMoveNode = previous?.moveNodeId && (previous.targetNodeId === targetNode?.id || continueLeg)
      ? this.tacticalGraph?.nodeById.get(previous.moveNodeId) ?? null
      : null;
    const atPreviousMoveNode = previousMoveNode
      && distanceM(controllerPos.x, controllerPos.z, previousMoveNode.x, previousMoveNode.z) <= ENEMY_MIN_NODE_RADIUS_M;
    const pathStart = previousMoveNode ?? currentNode;
    const viaGate = Boolean(flank || (patrol?.tags.includes("entry-node")
      && !(order?.hunt && pathStart?.zoneId === patrol.zoneId)));
    const path = this.findTacticalPathCached(pathStart?.id ?? null, targetNode?.id ?? null, viaGate);
    // Distinct portal and zone nodes can occupy the same position. Skip those
    // zero-length steps instead of pointing at an already-reached waypoint.
    const nextMoveNodeId = path.slice(1).find((id) => {
      const node = this.tacticalGraph?.nodeById.get(id);
      return node && (!pathStart || node.x !== pathStart.x || node.y !== pathStart.y || node.z !== pathStart.z);
    }) ?? targetNode?.id ?? null;
    // A fresh report can make the new route immediately retrace this
    // edge. Turn here instead of running to the far end and back.
    const finishLeg = previousMoveNode && !atPreviousMoveNode
      && !(this.closingWave && continueLeg && knowledgeAgeS < 1 && nextMoveNodeId === previous?.fromNodeId);
    const moveNode = finishLeg
      ? previousMoveNode
      : nextMoveNodeId ? this.tacticalGraph?.nodeById.get(nextMoveNodeId) ?? null : targetNode;
    const holdPoint = targetNode ? { x: targetNode.x, z: targetNode.z } : null;
    const movePoint = moveNode ? { x: moveNode.x, z: moveNode.z } : holdPoint;
    // A sweep around the final hold point can drive straight through a
    // wall. Follow each intermediate doorway before sweeping the room.
    if (moveNode && (moveNode !== targetNode || ((advance || flank || (this.loneSurvivor && !hasDirectSight)) && !atTargetNode))
      && state !== "RELOAD" && state !== "FALLBACK") {
      state = "ROTATE";
    }
    // A close, exposed patrol can fight along its next leg. A doorway or
    // committed flank still takes priority over any lateral maneuver.
    const pressLane = this.managedDuels && hasDirectSight && state === "ROTATE" && !flank
      && !moveNode?.tags.includes("entry-node") && playerDistance <= 5 + this.blackboard.currentTier * 1.5;
    if (pressLane) {
      state = "PRESSURE";
      allowFire = true;
      debugReason = "close lane pressure";
    }
    if (flank) debugReason = "alternate entrance";
    const focusPoint = !knowledge && (searchBelief || patrol) && moveNode && state === "ROTATE"
      ? { x: moveNode.x, y: moveNode.y, z: moveNode.z }
      : this.resolveFocusPoint(targetNode, knowledge);
    // Commit to a single short move. Recomputing a lateral offset from
    // the moving bot every plan would slide it along the entire wall.
    let cover = previous?.cover;
    if (cover && (cover.reload !== fallingBack || this.waveElapsedS >= cover.untilS)) cover = undefined;
    const threat = knowledge ?? casualty?.position;
    if (!cover && threat && this.worldCollidersRef && (casualty || tookDamage || fallingBack)) {
      const point = this.formation.defensiveStep(controller, threat, this.worldCollidersRef, Boolean(casualty));
      if (point) {
        // Commit once, including the wind-up. Another hit during this step
        // must not restart the pause. A reload still seeks cover immediately.
        const waitS = fallingBack || this.closingWave || (point.x === controllerPos.x && point.z === controllerPos.z)
          ? 0 : this.gameplayTuning.enemy.movement.defensiveHesitationSByTier[this.blackboard.currentTier]!;
        const dashAtS = this.waveElapsedS + waitS;
        cover = { point, reload: fallingBack, dashAtS, untilS: this.waveElapsedS + (fallingBack ? tierProfile.reloadTimeS : this.closingWave ? .55 : 1.1),
          reason: fallingBack ? "reload in cover" : casualty ? "break from casualty" : "break sight" };
      }
    }
    if (cover) {
      state = fallingBack ? "RELOAD" : "FALLBACK";
      allowFire = false;
      debugReason = cover.reason;
    }
    const changedDirective =
      previous?.targetNodeId !== targetNode?.id
      || previous?.state !== state;
    const startedAtS = changedDirective ? this.waveElapsedS : previous?.startedAtS ?? this.waveElapsedS;
    const commitWindowS = Math.max(0.22, STATE_COMMIT_S[state] * pressureProfile.commitScale);
    const commitUntilS = changedDirective
      ? this.waveElapsedS + commitWindowS
      : previous?.commitUntilS ?? (this.waveElapsedS + commitWindowS);

    this.directiveMemoryByEnemyId.set(controller.id, {
      state,
      targetNodeId: targetNode?.id ?? null,
      moveNodeId: moveNode?.id ?? null,
      fromNodeId: finishLeg ? previous?.fromNodeId ?? null : pathStart?.id ?? null,
      score: targetScore,
      startedAtS,
      commitUntilS,
      hadDirectSight: hasDirectSight,
      // Commit to checking the room while the report is fresh. A far
      // responder can still be crossing the map when exact intel expires.
      // Keep only a room search, never the shooter's position or aim.
      finishSearch: this.closingWave && knowledge?.zoneId && knowledge.source !== "footstep" ? {
        enemyId: controller.id, zoneId: knowledge.zoneId, lane: knowledge.lane,
        kind: "clear", reason: "last fight", untilS: knowledge.timeS + FINAL_COMBAT_SEARCH_S,
      } : undefined,
      cover,
    });
    return {
      role: activeRole,
      state,
      tier: this.blackboard.currentTier,
      tierProfile,
      assignedNodeId: targetNode?.id ?? null,
      targetNodeId: targetNode?.id ?? null,
      movePoint: cover?.point ?? movePoint,
      approachingDoor: !cover && !!moveNode?.tags.includes("entry-node"),
      hesitating: !!cover && this.waveElapsedS + 1e-9 < cover.dashAtS,
      holdPoint: cover?.point ?? (pressLane ? movePoint : holdPoint),
      focusPoint,
      peekOffsetM: activeRole === "anchor" ? 0.7 : activeRole === "flanker" ? 1.1 : 0.9,
      tacticalAllowFire: allowFire,
      allowFire,
      aggressive: state === "PRESSURE" || (state === "ROTATE" && (!!patrol || (this.closingWave && !hasDirectSight)
        || (this.pressureStep > 0 && !!(flank || advance)))),
      hasDirectSight,
      directiveAgeS: this.waveElapsedS - startedAtS,
      debugReason,
    };
  }

  private resolveFocusPoint(
    targetNode: TacticalNode | null,
    knowledge: BlackboardContact | null,
  ): { x: number; y: number; z: number } | null {
    if (knowledge) {
      return {
        x: knowledge.x,
        y: knowledge.y,
        z: knowledge.z,
      };
    }
    if (!targetNode) return null;
    // No contact yet: look toward where the squad believes the player is
    // (the player's spawn zone at wave start, then wherever hearing points)
    // instead of blankly facing the node's authored exposure direction.
    const belief = this.resolveTopBeliefPoint();
    if (belief && Math.hypot(belief.x - targetNode.x, belief.z - targetNode.z) > FOCUS_BELIEF_MIN_DISTANCE_M) {
      return { x: belief.x, y: 1.5, z: belief.z };
    }
    return {
      x: targetNode.x + Math.sin(targetNode.exposureYawRad) * 8,
      y: 1.5,
      z: targetNode.z + Math.cos(targetNode.exposureYawRad) * 8,
    };
  }

  private resolveTopBeliefPoint(): { x: number; z: number } | null {
    if (!this.tacticalGraph) return null;
    let best: ZoneSearchState | null = null;
    for (const state of this.zoneSearchStateByZoneId.values()) {
      if (state.belief < FOCUS_BELIEF_MIN) continue;
      if (best === null || state.belief > best.belief || (state.belief === best.belief && state.zoneId < best.zoneId)) {
        best = state;
      }
    }
    if (!best) return null;
    const zone = this.tacticalGraph.zoneById.get(best.zoneId);
    return zone ? zoneCenter(zone) : null;
  }

  private initializeSearchState(): void {
    this.zoneSearchStateByZoneId.clear();
    if (!this.tacticalGraph) return;

    for (const zoneId of this.tacticalGraph.zoneAdjacency.keys()) {
      this.zoneSearchStateByZoneId.set(zoneId, {
        zoneId,
        belief: 0,
        reason: zoneSearchSeedReason("caution", "idle"),
        lastClearedAtS: null,
      });
    }
  }

  private resolveSearchPhase(timing: EnemyPressureTiming): SearchPhase {
    if (this.closingWave && this.waveElapsedS < timing.fullPressureS) return "collapse";
    if (this.waveElapsedS < timing.searchStartS) return "caution";
    const pressureDurationS = Math.max(0.001, timing.fullPressureS - timing.searchStartS);
    const normalizedPressure = Math.min(
      1.0,
      Math.max(0, (this.waveElapsedS - timing.searchStartS) / pressureDurationS),
    );
    if (normalizedPressure < (1 / 3)) return "probe";
    if (normalizedPressure < (7 / 9)) return "sweep";
    if (normalizedPressure < 1) return "collapse";
    return "pinch";
  }

  private refreshSearchBeliefs(): void {
    if (!this.tacticalGraph) return;

    const spawnDistances = this.assumedPlayerSpawnZoneId
      ? this.buildZoneDistanceMap(this.assumedPlayerSpawnZoneId)
      : null;
    // Global search covers the map. Only local perception or a delivered
    // radio report can point an individual bot at a particular contact.
    for (const state of this.zoneSearchStateByZoneId.values()) {
      const zone = this.tacticalGraph.zoneById.get(state.zoneId);
      if (!zone) continue;

      let belief = 0.04;
      let reason = zoneSearchSeedReason(this.searchPhase, "ambient");

      if (spawnDistances) {
        const steps = spawnDistances.get(state.zoneId) ?? Number.POSITIVE_INFINITY;
        const expectedStep =
          this.searchPhase === "probe"
            ? 1
            : this.searchPhase === "sweep"
              ? 2
              : this.searchPhase === "collapse"
                ? 2.5
                : this.searchPhase === "pinch"
                  ? 3
                  : 0;
        const stepScore = this.searchPhase === "caution"
          ? (steps === 0 ? 0.95 : steps === 1 ? 0.32 : 0)
          : Math.max(0, 0.95 - Math.abs(steps - expectedStep) * 0.28);
        belief += stepScore;
        if (stepScore > 0.1) {
          reason = zoneSearchSeedReason(this.searchPhase, `spawn-${steps}`);
        }
      }

      if (zone.type === "connector") belief += this.searchPhase === "probe" ? 0.14 : 0.06;
      if (zone.type === "side_hall") belief += this.searchPhase === "probe" ? 0.12 : this.searchPhase === "sweep" || this.searchPhase === "collapse" ? 0.34 : 0.26;
      if (zone.type === "cut") belief += this.searchPhase === "collapse" || this.searchPhase === "pinch" ? 0.12 : 0.02;

      if (state.lastClearedAtS !== null) {
        const clearAgeS = this.waveElapsedS - state.lastClearedAtS;
        if (clearAgeS < 18) {
          belief *= 0.12;
          reason = zoneSearchSeedReason(this.searchPhase, "recent-clear");
        } else if (clearAgeS < 40) {
          belief *= 0.45;
        } else if (clearAgeS < 80) {
          belief *= 0.75;
        }
      }

      state.belief = clamp01(belief);
      state.reason = reason;
    }
  }

  // Let the closest available responder take the direct approach. Claiming
  // this job in update order can leave everyone waiting on a distant bot.
  private leadsApproach(enemyId: string, report: BlackboardContact): boolean {
    if (!report.zoneId || !this.tacticalGraph) return false;
    for (const task of this.squadTaskByEnemyId.values()) {
      if (task.advancing && task.zoneId === report.zoneId) return false;
    }
    const steps = this.buildZoneDistanceMap(report.zoneId);
    let best = Infinity;
    let leader = "";
    for (const other of this.controllers) {
      if (other.isDead() || other.isReloading() || this.blackboard.assignedRoleByEnemyId.get(other.id) === "anchor") continue;
      const task = this.squadTaskByEnemyId.get(other.id);
      if (task?.entryId) continue;
      const info = this.sharedKnowledgeByEnemyId.get(other.id);
      if (info?.zoneId !== report.zoneId || !this.isHeldPosition(info)) continue;
      const pos = other.getPosition();
      const zone = findZoneForPoint(this.tacticalGraph, pos.x, pos.z);
      const distance = distanceM(pos.x, pos.z, report.x, report.z);
      if (!zone || distance <= 7) continue;
      const score = distance + (steps.get(zone.id) ?? Infinity) * 4;
      if (score < best) {
        best = score;
        leader = other.id;
      }
    }
    return enemyId === leader;
  }

  private isHeldPosition(report: BlackboardContact): boolean {
    return this.waveElapsedS - report.timeS <= 2
      && report.timeS - (report.observedSinceS ?? report.timeS) >= HELD_POSITION_S;
  }

  // A sustained contact can draw support around a different entrance.
  // Reserve that door and route to it from OUTSIDE the room.
  private pickFlankEntry(
    enemyId: string, role: EnemyRole, current: TacticalNode,
    lead: BlackboardContact, previous: SquadTask | undefined, report: BlackboardContact | undefined,
  ): TacticalNode | null {
    const graph = this.tacticalGraph;
    const room = lead.zoneId;
    if (!graph || !room || current.zoneId === room || this.loneSurvivor) return null;
    if (previous?.entryId && previous.zoneId === room && previous.untilS > this.waveElapsedS) {
      this.squadTaskByEnemyId.set(enemyId, previous);
      return graph.nodeById.get(previous.entryId) ?? null;
    }
    // Only repeated, delivered reports of the same room justify a second
    // flank. Relocating or going quiet breaks the chain of confirmations.
    const pincer = this.managedDuels && this.blackboard.currentTier >= 3;
    const confirmS = Math.max(HELD_POSITION_S, 8 - this.blackboard.currentTier - Math.max(0, this.pressureStep - 1));
    const surround = pincer && report?.zoneId === room && this.isHeldPosition(report)
      && report.timeS - (report.observedSinceS ?? report.timeS) >= confirmS;
    if (role !== "flanker" && role !== "roamer" && !this.closingWave && !(surround && role === "rifler")) return null;
    // Split from the actual point man when one is advancing. The radio
    // witness may be holding a third angle, or may already be down.
    let partnerId = report?.sourceEnemyId;
    let claimed: string | undefined;
    for (const task of this.squadTaskByEnemyId.values()) {
      if (task.zoneId !== room) continue;
      if (task.entryId) {
        if (!surround || claimed) return null;
        claimed = task.entryId;
      }
      if (task.advancing) partnerId = task.enemyId;
    }
    const partner = this.controllers.find(bot => bot.id === partnerId && !bot.isDead() && bot.id !== enemyId);
    if (!partner) return null;
    const entries = graph.zoneNodes.get(room)?.filter(n => n.tags.includes("entry-node")) ?? [];
    if (entries.length < 2) return null;
    const pos = partner.getPosition();
    const ally = findNearestTacticalNode(graph, pos.x, pos.z);
    const path = this.findTacticalPathCached(ally?.id ?? null, graph.zoneCenterNodeIds.get(room) ?? null);
    const main = entries.find(n => path.includes(n.id)) ?? entries.reduce((a, b) =>
      distanceSq(pos.x, pos.z, a.x, a.z) <= distanceSq(pos.x, pos.z, b.x, b.z) ? a : b);
    let best: TacticalNode | null = null;
    let limit = distanceM(current.x, current.z, lead.x, lead.z) + 28;
    for (const entry of entries) {
      if (entry.id === main.id || entry.id === claimed) continue;
      const route = this.findTacticalPathCached(current.id, entry.id, true);
      if (route.at(-1) !== entry.id) continue;
      const length = this.routeLength(route);
      if (length >= limit) continue;
      best = entry;
      limit = length;
    }
    if (!best) return null;
    this.squadTaskByEnemyId.set(enemyId, {
      enemyId, zoneId: room, kind: "flank", reason: "alternate entrance", entryId: best.id,
      lane: best.lane, untilS: this.waveElapsedS + 12,
    });
    return best;
  }

  private pickSearchBelief(
    controller: EnemyController,
    role: EnemyRole,
    current: TacticalNode | null,
    position: { x: number; z: number },
    previous: SquadTask | undefined,
  ): SearchBelief | null {
    const graph = this.tacticalGraph;
    if (!graph || !current) return null;
    const enemyId = controller.id;
    const centerOf = (id: string) => graph.nodeById.get(graph.zoneCenterNodeIds.get(id)!);
    const assign = (task: SquadTask, destination: TacticalNode, score: number): SearchBelief => {
      this.squadTaskByEnemyId.set(enemyId, task);
      // Early reserves start at the first search phase while the opening squad holds.
      const phase = this.searchPhase === "caution" ? "probe" : this.searchPhase;
      return { destination, score, phase, taskKind: task.kind, reason: task.reason };
    };

    // A destination stays reserved while the bot crosses intermediate
    // zones. Do not count passing a doorway as inspecting the whole room.
    if (previous && !previous.entryId && !previous.advancing && previous.untilS > this.waveElapsedS) {
      const goal = centerOf(previous.zoneId);
      const zone = this.zoneSearchStateByZoneId.get(previous.zoneId);
      if (goal && zone) {
        if (distanceM(position.x, position.z, goal.x, goal.z) <= 1.2) previous.arrivedAtS ??= this.waveElapsedS;
        if (previous.arrivedAtS === undefined
          || this.waveElapsedS - previous.arrivedAtS < (this.closingWave ? 0.35 : 0.9)) {
          return assign(previous, goal, zone.belief);
        }
        zone.lastClearedAtS = this.waveElapsedS;
      }
    }

    // Keep two independent patrols on the outer circuits. The rest of
    // the squad fans out around the likely approach, including mid.
    const laneUse = createLaneUsageMap();
    const reserved = new Set<string>();
    for (const task of this.squadTaskByEnemyId.values()) {
      laneUse.set(task.lane, (laneUse.get(task.lane) ?? 0) + 1);
      reserved.add(task.zoneId);
    }
    const scout = role === "roamer" && !this.closingWave;
    const patrolLane = this.blackboard.roleRankByEnemyId.get(enemyId) === 0 ? "west" : "east";
    // Let a garden patrol finish crossing the room when the rest of the
    // squad starts searching. Keep the normal reservation and clear rules.
    const opening = this.openingOrders.get(enemyId)?.target;
    this.openingOrders.delete(enemyId);
    const distances = this.buildZoneDistanceMap(current.zoneId);
    const heading = this.loneSurvivor ? controller.getYaw() : undefined;
    let best = -Infinity;
    let destination: TacticalNode | null = null;
    for (const zone of this.zoneSearchStateByZoneId.values()) {
      const node = centerOf(zone.zoneId);
      if (!node || node.zoneId === current.zoneId) continue;
      const steps = distances.get(node.zoneId);
      if (steps === undefined) continue;
      const room = graph.zoneById.get(node.zoneId)!;
      const large = room.rect.w * room.rect.h >= 50;
      const outer = large && node.tags.includes("garden-circuit");
      const recentlyChecked = zone.lastClearedAtS !== null && this.waveElapsedS - zone.lastClearedAtS < 18;
      let score = zone.belief + (large ? 0.19 : 0);
      if (scout && outer && node.lane === patrolLane) score += 1.6;
      if (outer && node === opening && (!scout || node.lane === patrolLane)) score += 2;
      if (this.closingWave) {
        // Without a lead, cross the busiest junctions instead of repeatedly
        // clearing neighbouring rooms on the same side of the map.
        // With nobody left to cover the other lane, finish sweeping
        // forward instead of doubling back the instant a clue expires.
        if (heading !== undefined) {
          const dx = node.x - position.x, dz = node.z - position.z;
          const ahead = -dx * Math.sin(heading) - dz * Math.cos(heading);
          if (ahead < 0) score -= 1.2;
        } else if (node.lane !== current.lane) score += 0.45;
        if (room.type === "main_lane_segment") score += 0.42;
        score += Math.min(4, graph.zoneAdjacency.get(node.zoneId)?.length ?? 0) * 0.14;
      } else if (node.lane === current.lane) score += 0.23;
      if (role === "rifler" && node.lane === "main") score += 0.18;
      score -= (laneUse.get(node.lane) ?? 0) * 0.21;
      score -= steps * (this.closingWave ? 0.07 : 0.055);
      if (recentlyChecked) score -= 1.8;
      if (reserved.has(node.zoneId)) score -= 2.5;
      if (score > best) {
        best = score;
        destination = node;
      }
    }
    if (!destination) return null;
    const zone = this.zoneSearchStateByZoneId.get(destination.zoneId)!;
    return assign({
      enemyId, zoneId: destination.zoneId, lane: destination.lane,
      kind: role === "anchor" ? "contain" : "clear",
      reason: scout ? "outer patrol" : zone.reason,
      untilS: this.waveElapsedS + (this.closingWave ? 12 : 24),
    }, destination, best);
  }

  private resolvePressureProfile(huntPressure: number): PressureProfile {
    return {
      normalized: huntPressure,
      overwatchRangeM: LONG_SIGHT_OVERWATCH_RANGE_M + (HUNT_MIN_OVERWATCH_RANGE_M - LONG_SIGHT_OVERWATCH_RANGE_M) * huntPressure,
      flankBudget: Math.floor(huntPressure * 2.35 + 0.15),
      sharedTrust: 0.24 + huntPressure * 0.68,
      collapseWeight: huntPressure,
      commitScale: 1 - huntPressure * 0.58,
      radioDelayScale: (1 - huntPressure * 0.45) / this.assaultTempo,
      overdueCollapseS: 3.25 - huntPressure * 1.85,
      searchRadiusBonusM: 2 + huntPressure * 12,
      fullHunt: huntPressure >= 1.0,
    };
  }

  private createContactEstimate(
    position: { x: number; y: number; z: number },
    source: ContactSource,
    radiusM: number,
    confidence: number,
    sourceEnemyId?: string,
    precise = false,
    shared = false,
  ): BlackboardContact {
    const zone = findZoneForPoint(this.tacticalGraph, position.x, position.z);
    const proxyNode = !precise
      ? findNearestTacticalNode(
        this.tacticalGraph,
        position.x,
        position.z,
        zone && this.tacticalGraph?.zoneAdjacency.has(zone.id)
          ? (node) => node.zoneId === zone.id
          : undefined,
      )
      : null;
    const supportedZoneId = zone && this.tacticalGraph?.zoneAdjacency.has(zone.id)
      ? zone.id
      : proxyNode?.zoneId ?? zone?.id ?? null;
    const supportedZone = supportedZoneId ? this.tacticalGraph?.zoneById.get(supportedZoneId) ?? zone : zone;
    const fallbackCenter = supportedZone ? zoneCenter(supportedZone) : { x: position.x, z: position.z };

    return {
      x: precise ? position.x : proxyNode?.x ?? fallbackCenter.x,
      y: precise ? position.y : proxyNode?.y ?? 0,
      z: precise ? position.z : proxyNode?.z ?? fallbackCenter.z,
      timeS: this.waveElapsedS,
      zoneId: supportedZoneId,
      lane: laneFromPosition(proxyNode?.x ?? fallbackCenter.x),
      radiusM,
      confidence: clamp01(confidence),
      source,
      kind: source,
      precise,
      shared,
      ...(sourceEnemyId ? { sourceEnemyId } : {}),
    };
  }

  private storeKnowledge(
    map: Map<string, BlackboardContact>,
    enemyId: string,
    contact: BlackboardContact,
  ): void {
    const existing = map.get(enemyId);
    if (existing && (existing.timeS > contact.timeS
      || (existing.timeS === contact.timeS && existing.confidence >= contact.confidence))) return;
    const continuous = existing && existing.zoneId === contact.zoneId && contact.timeS - existing.timeS <= 2;
    map.set(enemyId, {
      ...contact, observedSinceS: continuous ? existing.observedSinceS ?? existing.timeS : contact.timeS,
    });
  }

  private flushSharedReports(): void {
    const pending: SharedContactReport[] = [];
    for (const report of this.pendingSharedReports) {
      if (report.deliverAtS > this.waveElapsedS) {
        pending.push(report);
        continue;
      }

      const controller = this.controllers.find((candidate) => candidate.id === report.targetEnemyId);
      if (!controller || controller.isDead()) {
        continue;
      }
      this.storeKnowledge(this.sharedKnowledgeByEnemyId, report.targetEnemyId, report.contact);
      if (this.ranked) this.noteReportedPosition(report.contact);
    }
    this.pendingSharedReports.length = 0;
    this.pendingSharedReports.push(...pending);
  }

  private queueSharedContactReports(
    sourceEnemyId: string,
    contact: BlackboardContact,
    pressureProfile: PressureProfile,
  ): void {
    if (this.waveElapsedS - (this.lastReportAtS.get(sourceEnemyId) ?? -Infinity) < RADIO_INTERVAL_S) return;
    this.lastReportAtS.set(sourceEnemyId, this.waveElapsedS);
    const estimate = contact.precise
      ? this.createContactEstimate(contact, "radio", contact.radiusM, contact.confidence, sourceEnemyId, false, true)
      : contact;
    for (const controller of this.controllers) {
      if (controller.isDead() || controller.id === sourceEnemyId) continue;
      const controllerPos = controller.getPosition();
      const role = this.blackboard.assignedRoleByEnemyId.get(controller.id) ?? "rifler";
      const relayDistance = distanceM(controllerPos.x, controllerPos.z, estimate.x, estimate.z);
      const roleDelayS =
        role === "anchor"
          ? 0.42
          : role === "roamer"
            ? 0.22
            : role === "flanker"
              ? 0.16
              : 0.28;
      const delayS = (roleDelayS + Math.min(0.85, relayDistance * 0.015)) * pressureProfile.radioDelayScale;
      const relayedContact: BlackboardContact = {
        ...estimate,
        timeS: contact.timeS,
        radiusM: Math.max(contact.radiusM + 2.8 + relayDistance * 0.025, 4.5),
        confidence: clamp01(contact.confidence * (0.58 + pressureProfile.sharedTrust * 0.28) - (role === "anchor" ? 0.06 : 0)),
        source: "radio",
        kind: "radio",
        precise: false,
        shared: true,
      };
      this.pendingSharedReports.push({
        targetEnemyId: controller.id,
        deliverAtS: this.waveElapsedS + delayS,
        contact: relayedContact,
      });
    }
  }

  private pickFreshKnowledge(
    contact: BlackboardContact | null | undefined,
    maxAgeS: number,
    minConfidence: number,
  ): BlackboardContact | null {
    if (!contact) return null;
    const age = this.waveElapsedS - contact.timeS;
    const lifetime = contact.source === "footstep" ? FOOTSTEP_LIFETIME_S : CONTACT_LIFETIME_S;
    if (age < 0 || age >= Math.min(maxAgeS, lifetime)) return null;

    const freshness = clamp01(1 - age / Math.max(0.001, maxAgeS));
    const confidence = clamp01(contact.confidence * (0.2 + freshness * 0.8));
    if (confidence < minConfidence) return null;

    return {
      ...contact,
      confidence,
      radiusM: contact.radiusM + age * (contact.shared ? 1.8 : contact.precise ? 0.8 : 1.35),
    };
  }

  private pickKnowledge(
    enemyId: string,
    role: EnemyRole,
    currentLane: TacticalLane,
    currentX: number,
    currentZ: number,
    tierProfile: ReturnType<typeof resolveEnemyTierProfile>,
    pressureProfile: PressureProfile,
  ): BlackboardContact | null {
    const local = this.localKnowledgeByEnemyId.get(enemyId);
    const shared = this.sharedKnowledgeByEnemyId.get(enemyId);
    const heard = local?.source === "footstep" || local?.source === "gunshot";
    const recent = this.pickFreshKnowledge(
      local, heard ? (local.source === "footstep" ? FOOTSTEP_LIFETIME_S : 6) : tierProfile.memoryS,
      heard ? 0.18 : 0.16,
    );
    if (recent && (!shared || recent.timeS >= shared.timeS)) return recent;

    const report = this.pickFreshKnowledge(shared, CONTACT_LIFETIME_S, 0.15);
    if (report && (this.isHeldPosition(report)
      || this.shouldUseSharedKnowledge(role, currentLane, report.lane,
        distanceM(currentX, currentZ, report.x, report.z), tierProfile, pressureProfile, report.confidence))) {
      return report;
    }
    if (recent) return recent;

    // After losing sight, finish checking the recorded area. A stale clue
    // never refreshes its own timestamp, even at the highest pressure.
    const clue = this.pickFreshKnowledge(local, CONTACT_LIFETIME_S, 0.15);
    if (!clue || clue.source !== "visual") return null;
    const estimate = this.createContactEstimate(clue, "hunt", clue.radiusM + 2, clue.confidence, enemyId);
    return { ...estimate, observedSinceS: clue.observedSinceS ?? clue.timeS, timeS: clue.timeS };
  }

  private shouldUseSharedKnowledge(
    role: EnemyRole,
    currentLane: TacticalLane,
    knowledgeLane: TacticalLane,
    distanceToKnowledgeM: number,
    tierProfile: ReturnType<typeof resolveEnemyTierProfile>,
    pressureProfile: PressureProfile,
    confidence: number,
  ): boolean {
    if (!Number.isFinite(distanceToKnowledgeM)) return false;
    if (confidence < 0.16) return false;

    const sharedRangeM = tierProfile.sharedAlertRadiusM * (1 + pressureProfile.sharedTrust);
    if (this.closingWave || tierProfile.collapse || pressureProfile.fullHunt) return true;
    if (distanceToKnowledgeM <= sharedRangeM) return true;
    if (role === "anchor") {
      return currentLane === knowledgeLane && distanceToKnowledgeM <= sharedRangeM * 1.18;
    }
    if (role === "roamer") {
      return currentLane === "main" && distanceToKnowledgeM <= sharedRangeM * 1.08;
    }
    if (role === "flanker") {
      return currentLane !== knowledgeLane && distanceToKnowledgeM <= sharedRangeM * 1.35;
    }
    return currentLane === knowledgeLane && distanceToKnowledgeM <= sharedRangeM * 1.05;
  }

  private resolveScoringMode(
    knowledge: BlackboardContact | null,
    hasDirectSight: boolean,
    pressureProfile: PressureProfile,
    knowledgeAgeS: number,
  ): ScoringMode {
    if (!knowledge) return "caution";
    if (pressureProfile.fullHunt || pressureProfile.collapseWeight >= 0.72) return "collapse";
    if (hasDirectSight) return "contain";
    if (knowledge.source === "footstep" || knowledge.source === "radio" || knowledge.radiusM > 6 || knowledgeAgeS > 1.6) {
      return pressureProfile.collapseWeight >= 0.4 ? "collapse" : "search";
    }
    if (knowledge.confidence >= 0.78 && knowledge.radiusM <= 4.5) return "contain";
    return "search";
  }

  /**
   * Zone adjacency is static per tactical graph, so BFS results are memoized
   * until setTacticalContext rebuilds the graph. Callers must treat the
   * returned map as read-only.
   */
  private buildZoneDistanceMap(contactZoneId: string): Map<string, number> {
    const cached = this.zoneDistanceCache.get(contactZoneId);
    if (cached) return cached;

    const distances = new Map<string, number>([[contactZoneId, 0]]);
    const queue = [contactZoneId];

    while (queue.length > 0) {
      const zoneId = queue.shift()!;
      const currentDistance = distances.get(zoneId) ?? 0;
      const neighbors = this.tacticalGraph?.zoneAdjacency.get(zoneId) ?? [];
      for (const neighborId of neighbors) {
        if (distances.has(neighborId)) continue;
        distances.set(neighborId, currentDistance + 1);
        queue.push(neighborId);
      }
    }

    this.zoneDistanceCache.set(contactZoneId, distances);
    return distances;
  }

  /**
   * Node-to-node paths are static per tactical graph, so Dijkstra results are
   * memoized until setTacticalContext rebuilds the graph. Callers must treat
   * the returned path as read-only.
   */
  private findTacticalPathCached(startNodeId: string | null, goalNodeId: string | null, viaGate = false): readonly string[] {
    if (!this.tacticalGraph || !startNodeId || !goalNodeId) return [];
    const key = `${startNodeId}\u0000${goalNodeId}\u0000${viaGate}`;
    const cached = this.tacticalPathCache.get(key);
    if (cached) return cached;
    const path = findTacticalPath(this.tacticalGraph, startNodeId, goalNodeId, viaGate);
    this.tacticalPathCache.set(key, path);
    return path;
  }

  private buildLaneAssignments(planningEnemyId: string): Map<TacticalLane, number> {
    const laneAssignments = createLaneUsageMap();
    for (const controller of this.controllers) {
      if (controller.isDead() || controller.id === planningEnemyId) continue;
      const directive = this.lastDirectiveByEnemyId.get(controller.id);
      if (!directive?.holdPoint) continue;
      const holdLane = laneFromPosition(directive.holdPoint.x);
      laneAssignments.set(holdLane, (laneAssignments.get(holdLane) ?? 0) + 1);
    }
    return laneAssignments;
  }

  private pickFallbackNode(
    currentX: number,
    currentZ: number,
    knowledge: BlackboardContact | null,
  ): NodeSelection {
    if (!this.tacticalGraph) return { node: null, score: Number.NEGATIVE_INFINITY };
    let best: TacticalNode | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const node of this.tacticalGraph.nodes) {
      let score = node.coverScore * 5.2;
      score -= Math.sqrt(distanceSq(currentX, currentZ, node.x, node.z)) * 0.08;
      if (knowledge) {
        score += Math.sqrt(distanceSq(knowledge.x, knowledge.z, node.x, node.z)) * 0.03;
        if (knowledge.zoneId && node.zoneId === knowledge.zoneId) score -= 0.85;
      }
      if (this.blackboard.occupiedNodeIds.has(node.id)) {
        score -= 2.5;
      }
      if (node.nodeType === "spawn_cover") score += 1.65;
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }

    return { node: best, score: bestScore };
  }

  private pickRoleNode(
    role: EnemyRole,
    currentLane: TacticalLane,
    currentZoneId: string | null,
    currentX: number,
    currentZ: number,
    knowledge: BlackboardContact | null,
    laneAssignments: Map<TacticalLane, number>,
    tierProfile: ReturnType<typeof resolveEnemyTierProfile>,
    pressureProfile: PressureProfile,
    scoringMode: ScoringMode,
    contactZoneDistances: Map<string, number> | null,
  ): NodeSelection {
    if (!this.tacticalGraph) return { node: null, score: Number.NEGATIVE_INFINITY };

    const playerLane = knowledge?.lane ?? currentLane;
    const dynamicLaneStack = tierProfile.maxLaneStack + (pressureProfile.collapseWeight >= 0.82 ? 1 : 0);
    const contactZoneId = knowledge?.zoneId ?? null;
    const currentZoneDistance = currentZoneId && contactZoneDistances
      ? contactZoneDistances.get(currentZoneId) ?? Number.POSITIVE_INFINITY
      : Number.POSITIVE_INFINITY;
    let best: TacticalNode | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const node of this.tacticalGraph.nodes) {
      const travelDistance = Math.sqrt(distanceSq(currentX, currentZ, node.x, node.z));
      const knowledgeDistance = knowledge ? distanceM(knowledge.x, knowledge.z, node.x, node.z) : travelDistance;
      const laneCount = laneAssignments.get(node.lane) ?? 0;
      const occupied = this.blackboard.occupiedNodeIds.has(node.id);
      const zoneDistance = contactZoneDistances?.get(node.zoneId) ?? Number.POSITIVE_INFINITY;
      const progressTowardContact = Number.isFinite(currentZoneDistance) && Number.isFinite(zoneDistance)
        ? currentZoneDistance - zoneDistance
        : 0;
      const sameZone = Boolean(contactZoneId && node.zoneId === contactZoneId);
      const adjacentZone = Boolean(contactZoneId && this.tacticalGraph.zoneAdjacency.get(contactZoneId)?.includes(node.zoneId));
      const entryNode = node.tags.includes("entry-node")
        || node.nodeType === "connector_entry"
        || node.nodeType === "hall_entry"
        || node.nodeType === "breach"
        || node.nodeType === "pre_peek";
      const entryControl = sameZone
        ? (entryNode ? 1.25 : 0.9)
        : adjacentZone
          ? (entryNode ? 1.05 : 0.55)
          : 0;
      const cutoffValue = adjacentZone
        && node.lane !== playerLane
        && (entryNode || node.tags.includes("connector") || node.tags.includes("cut"))
        ? 0.9
        : 0;

      let score = 0;
      score += node.coverScore * (scoringMode === "caution" ? 3.0 : scoringMode === "search" ? 2.35 : scoringMode === "contain" ? 2.45 : 1.95);
      score += node.flankScore * (role === "flanker" ? 1.55 : role === "roamer" ? 1.3 : 1.05);
      score -= travelDistance * (scoringMode === "collapse" ? 0.055 : 0.082);
      if (node.lane === currentLane) score += scoringMode === "caution" ? 0.85 : 0.22;

      if (knowledge) {
        const preferredDistance = role === "anchor" ? 16 : role === "flanker" ? 12.5 : role === "roamer" ? 13.5 : 14;
        const rangeWeight = scoringMode === "caution" ? 0.05 : scoringMode === "search" ? 0.03 : 0.018;
        score -= Math.abs(knowledgeDistance - preferredDistance) * rangeWeight;
        score += clamp01(knowledge.confidence - 0.4) * 0.9;

        if (Number.isFinite(zoneDistance)) {
          score += progressTowardContact * (scoringMode === "collapse" ? 1.7 : scoringMode === "contain" ? 1.3 : 1.05);
          if (sameZone) score += scoringMode === "collapse" ? 2.4 : scoringMode === "contain" ? 1.35 : 0.85;
          if (adjacentZone) score += scoringMode === "collapse" ? 1.05 : 0.8;
          if (entryNode && (sameZone || adjacentZone)) score += scoringMode === "collapse" ? 1.35 : 1.0;
        }
        score += entryControl * (scoringMode === "collapse" ? 1.22 : 1.0);
        score += cutoffValue * (role === "anchor" || role === "roamer" ? 1.1 : 0.75);
        score -= Math.max(0, knowledgeDistance - (knowledge.radiusM + pressureProfile.searchRadiusBonusM)) * (scoringMode === "collapse" ? 0.015 : 0.008);

        if (role === "anchor") {
          if (scoringMode === "caution" && node.nodeType === "spawn_cover") score += 2.3;
          if (entryControl > 0) score += scoringMode === "contain" ? 1.15 : 0.35;
          if (sameZone && scoringMode === "collapse") score -= 0.35;
          if (node.nodeType === "open_node") score -= 1.2;
        } else if (role === "rifler") {
          if (node.lane === playerLane || node.lane === "main") score += 0.8 + pressureProfile.collapseWeight * 0.45;
          if (entryControl > 0) score += 0.4;
        } else if (role === "flanker") {
          if (node.lane !== playerLane && node.lane !== "main") score += 1.8;
          if (entryNode || node.tags.includes("cut") || node.tags.includes("side_hall")) score += 1.55;
          if (sameZone && scoringMode === "collapse") score += 1.0;
        } else {
          if (entryNode || node.tags.includes("connector") || node.tags.includes("cut")) score += 1.2;
          if (adjacentZone) score += 0.9;
        }
      } else {
        if (role === "anchor" && node.nodeType === "spawn_cover") score += 2.4;
        if (role === "roamer" && (node.tags.includes("connector") || node.tags.includes("cut") || node.tags.includes("entry-node"))) score += 1.5;
        if (role === "flanker" && (node.tags.includes("side_hall") || node.tags.includes("cut") || node.tags.includes("entry-node"))) score += 1.25;
      }

      if ((tierProfile.collapse || scoringMode === "collapse") && knowledge && (node.lane === playerLane || node.lane === "main")) {
        score += 0.78 + pressureProfile.collapseWeight * 0.4;
        if (knowledgeDistance < 14 + pressureProfile.searchRadiusBonusM * 0.25) score += 0.45;
      }

      if (occupied) score -= 4.5;
      if (laneCount >= dynamicLaneStack) score -= 2.5;
      if (node.nodeType === "open_node" && role === "anchor") score -= 1.3;

      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }

    return { node: best, score: bestScore };
  }

  /**
   * `impact` (bullet direction and entry point) only steers the render-side
   * flinch and death fall; without it the player-to-enemy line is used.
   */
  applyDamageToEnemy(enemyId: string, damage: number, isHeadshot = false, impact: EnemyShotImpact | null = null): void {
    for (const controller of this.controllers) {
      if (controller.id === enemyId) {
        controller.applyDamage(damage, isHeadshot, impact);
        return;
      }
    }
  }

  eliminateAllForDebug(): number {
    let eliminated = 0;
    for (const controller of this.controllers) {
      if (controller.isDead()) continue;
      controller.applyDamage(controller.getHealth() + 999, true);
      eliminated += 1;
    }
    return eliminated;
  }

  resetKnowledgeForDebug(): void {
    this.reportedPosition = null;
    for (const plan of this.directiveMemoryByEnemyId.values()) plan.finishSearch = undefined;
    this.blackboard.lastSeenPlayer = null;
    this.blackboard.lastHeardPlayer = null;
    this.localKnowledgeByEnemyId.clear();
    this.sharedKnowledgeByEnemyId.clear();
    this.pendingSharedReports.length = 0;
    this.lastReportAtS.clear();
    this.squadTaskByEnemyId.clear();
    this.initializeSearchState();
    this.refreshSearchBeliefs();
  }

  suppressPlayerIntelForDebug(durationMs: number): void {
    this.debugPlayerIntelSuppressedUntilS = Math.max(
      this.debugPlayerIntelSuppressedUntilS,
      this.waveElapsedS + Math.max(0, durationMs) / 1000,
    );
    this.resetKnowledgeForDebug();
  }

  getPlayerHealthDelta(): number {
    return this.playerHealthDelta;
  }

  private readonly aimSight = createLineOfSightScratch();
  private readonly aimHead = new Vector3();

  private aimHit(eye: Vector3, head: Vector3, world: WorldColliders): EnemyHitResult {
    const { dir, hit } = this.aimSight;
    const distance = dir.subVectors(head, eye).length();
    dir.normalize();
    if (raycastFirstHit(world, eye, dir, distance, hit)) return { hit: false };
    // Include the exact front face despite the strict range cutoff in checkRaycastHit.
    return this.checkRaycastHit(eye, dir, distance + .001);
  }

  /** Choose by screen distance. Both idle tracking and each due round read live combat bounds. */
  findAimbotTarget(camera: PerspectiveCamera, out: Vector3): boolean {
    const world = this.worldCollidersRef;
    if (this.ranked || !world || !this.visualsVisible) return false;
    camera.updateMatrixWorld();
    const eye = camera.position;
    const projected = this.aimSight.origin;
    let closest = Infinity;
    for (let i = 0; i < this.controllers.length; i++) {
      const enemy = this.controllers[i]!;
      if (enemy.isDead()) continue;
      const bounds = enemy.getAabb();
      const visual = this.visuals[i];
      const head = this.aimHead;
      visual?.getHeadCenter(head);
      // A flinch or a low stance can put the animated bone outside the damage zone.
      if (!visual || head.x <= bounds.minX || head.x >= bounds.maxX || head.z <= bounds.minZ || head.z >= bounds.maxZ
        || head.y >= bounds.maxY || !isEnemyHeadHeight(head.y, bounds.minY)) {
        head.set((bounds.minX + bounds.maxX) / 2, bounds.minY + ENEMY_HEAD_CENTER_M, (bounds.minZ + bounds.maxZ) / 2);
      }
      projected.copy(head).project(camera);
      if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) continue;
      const offset = (projected.x * camera.aspect) ** 2 + projected.y ** 2;
      if (offset >= closest) continue;
      const entry = this.aimHit(eye, head, world);
      if (!entry.hit || entry.enemyId !== enemy.id) continue;
      // From below at close range, the ray to the center can enter at chest height.
      // Require both the center and the steeper shot to the front face to be clear.
      if (!isEnemyHeadHeight(entry.hitY, entry.feetY)) {
        head.set(entry.hitX, bounds.minY + ENEMY_HEAD_CENTER_M, entry.hitZ);
        projected.copy(head).project(camera);
        if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) continue;
        const adjusted = this.aimHit(eye, head, world);
        if (!adjusted.hit || adjusted.enemyId !== enemy.id || !isEnemyHeadHeight(adjusted.hitY, adjusted.feetY)) continue;
      }
      closest = offset;
      out.copy(head);
    }
    return closest < Infinity;
  }

  resolvePlayerShot(camera: PerspectiveCamera, direction: Vector3, shot: Ak47ShotEvent, buffs: ShotBuffs) {
    if (!this.worldCollidersRef) return null;
    const entries: EnemyRayHit[] = [];
    if (buffs.oneTap) {
      // The weapon has already clipped its spread-adjusted ray to solid cover.
      this.checkRaycastHit(camera.position, direction, shot.travelDistance, entries);
      entries.sort((a, b) => a.distance - b.distance);
    } else {
      const hit = this.checkRaycastHit(camera.position, direction, shot.travelDistance + 0.1);
      if (hit.hit && hit.distance <= shot.travelDistance + 0.05) entries.push(hit);
    }
    const result = resolvePlayerShot(this.controllers, this.worldCollidersRef, shot, entries, buffs, this.gameplayTuning);
    // Take the waist sample before movement or the death pose starts.
    const hits = result.hits.map(hit => {
      const visual = this.visuals[this.controllers.findIndex(enemy => enemy.id === hit.enemyId)];
      return { ...hit, waist: visual?.waistAtImpact() };
    });
    return { ...result, hits };
  }

  checkRaycastHit(origin: Vector3, dir: Vector3, maxDist: number, entries?: EnemyRayHit[]): EnemyHitResult {
    let bestDist = maxDist;
    let closest: EnemyRayHit | undefined;

    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;
    const dx = dir.x;
    const dy = dir.y;
    const dz = dir.z;

    // Combat must read live controller state. The perception scratch list is
    // rebuilt before controllers move, so using it here made player shots hit
    // prior-frame positions (and it was empty for the first shot after spawn).
    // It could also retain a target killed by an earlier low-FPS catch-up shot.
    for (const controller of this.controllers) {
      if (controller.isDead()) continue;
      const aabb = controller.getAabb();
      const t = rayVsAabb(ox, oy, oz, dx, dy, dz, maxDist, aabb);
      if (t >= (entries ? maxDist : bestDist)) continue;
      const hit: EnemyRayHit = {
        hit: true, enemyId: aabb.id, distance: t, feetY: aabb.minY,
        hitX: ox + dx * t, hitY: oy + dy * t, hitZ: oz + dz * t,
      };
      entries?.push(hit);
      if (t < bestDist) {
        bestDist = t;
        closest = hit;
      }
    }

    return closest ?? { hit: false };
  }

  dispose(scene: Scene): void {
    for (const visual of this.visuals) {
      visual.dispose(scene);
    }
    this.visuals = [];
    this.clearRunState();
  }

  private clearRunState(): void {
    this.projectiles.clear();
    this.labels.length = 0;
    this.controllers = [];
    this.waveNames = [];
    this.openingOrders.clear();
    this.reserves = 0;
    this.assaultCall = null;
    this.reserveIndexByEnemyId.clear();
    this.aabbScratch.length = 0;
    this.targetsScratch.length = 0;
    this.deathFadeStarted.clear();
    this.rankedSight.clear();
    this.waveRespawnTimer = null;
    this.waveElapsedS = 0;
    this.lastDirectiveByEnemyId.clear();
    this.directiveMemoryByEnemyId.clear();
    this.nextPlanAtSByEnemyId.clear();
    this.healthAtLastPlanByEnemyId.clear();
    this.blackboard.lastSeenPlayer = null;
    this.blackboard.lastHeardPlayer = null;
    this.blackboard.occupiedNodeIds.clear();
    this.localKnowledgeByEnemyId.clear();
    this.sharedKnowledgeByEnemyId.clear();
    this.pendingSharedReports.length = 0;
    this.lastReportAtS.clear();
    this.closingWave = false;
    this.loneSurvivor = false;
    this.lastSpawnTelemetry = null;
    this.spawnDebugByEnemyId.clear();
    this.attackTokenHolders.clear();
    this.startedAttackTokenHolders.clear();
    this.nextAttackTokenCandidateIndex = 0;
    this.nextAttackTokenGrantAtS = 0;
    this.hasLastPlayerPosition = false;
    this.debugPlayerIntelSuppressedUntilS = 0;
  }

  resetForRun(scene: Scene): void {
    // Managed Agent lives always use the same squad. Reuse its rigs and
    // compiled materials across retries just as we do for reinforcements.
    // Recreate the controllers so each replay starts from pristine AI state.
    if (this.ranked && this.visuals.length === MAX_LIVE_ENEMIES) this.clearRunState();
    else this.dispose(scene);
    this.currentPlayerHeightM = PLAYER_HEIGHT_M;
    this.currentPlayerEyeHeightM = PLAYER_EYE_HEIGHT_M;
    this.huntZoneId = null;
    this.waveNumber = 0;
    this.worldCollidersRef = null;
    this.tacticalGraph = null;
    this.preparedSpawns = null;
    this.tacticalPathCache.clear();
    this.zoneDistanceCache.clear();
  }

  private isPlayerIntelSuppressed(): boolean {
    return this.waveElapsedS < this.debugPlayerIntelSuppressedUntilS;
  }
}
