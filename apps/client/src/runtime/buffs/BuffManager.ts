import type { PerspectiveCamera, Scene, Vector3 } from "three";
import { BuffOrb } from "./BuffOrb";
import { BuffOrbRenderer } from "./BuffOrbRenderer";
import {
  AGENT_BUFF_SECONDS, AGENT_DEFENSE, agentDefense, agentFixedWindow, CACHE_CHOICES, CACHE_LIFETIME_S, cacheSite,
  type CacheOffer, type CacheOutcome,
} from "./AgentBuffs";
import type { AgentCourse } from "../game/AgentCourse";
import {
  type BuffType,
  type BuffDefinition,
  BUFF_DROP_CHANCE,
  OPENING_DROP,
  BUFF_DEFINITIONS,
  BUFF_TYPES,
  MAX_CONSECUTIVE_BUFF_NON_DROPS,
  ORB_LIFETIME_S,
  ORB_PICKUP_RADIUS_M,
} from "./BuffTypes";
import { rayVsAabb } from "../sim/collision/rayVsAabb";
import { DeterministicRng } from "../utils/Rng";
import { DESKTOP_HUMAN_BALANCE_BASELINE, type GameplayTuning } from "../tuning/gameplayTuning";

export type { CacheOffer, CacheOutcome } from "./AgentBuffs";

// Avoid a phantom tenth on exact countdown boundaries after subtracting course time.
const CLOCK_EPSILON_S = 1e-9;

type ActiveBuff = {
  remainingS: number;
  durationS: number;
  /** Lasts until its effect is consumed (Iron Skin shield broken) instead of timing out. */
  persistent: boolean;
};

export type BuffPickupResult = "activated" | "refreshed";
export type BuffActivationContext = BuffPickupResult | "reapplied";
type ActivationHandler = (type: BuffType, context: BuffActivationContext, orb?: BuffOrb) => void;

export type BuffManagerOptions = {
  /** Managed proximity pickups must have an open path through world cover. */
  canReach?: (position: { x: number; y: number; z: number }) => boolean;
  /** Null selects a fresh random sequence on each run. Numeric seeds replay on retry. */
  seed?: number | null;
  /** Optional injected root stream for deterministic tests or alternate run ownership. */
  rng?: DeterministicRng;
  /** Immutable profile values captured at run start. Defaults to the rebalanced behavior for focused tests. */
  tuning?: GameplayTuning["buffs"];
};

export type BuffDropResult =
  | {
      dropped: false;
      forcedByPity: false;
    }
  | {
      dropped: true;
      type: BuffType;
      forcedByPity: boolean;
    };

type PendingOrbSpawn = {
  position: { x: number; y: number; z: number };
  definition: BuffDefinition;
  berserkerBonus?: boolean;
};

export type ActiveBuffSnapshot = {
  type: BuffType;
  /** Always 0 for persistent buffs, which have no timer. */
  remainingS: number;
  durationS: number;
  persistent: boolean;
};

export type BuffPerfSnapshot = {
  orbCount: number;
  orbCapacity: number;
  orbSpawnMs: number;
  orbUpdateMs: number;
};

export type BuffWaveCarryoverSnapshot = {
  activeBuffs: ActiveBuffSnapshot[];
  orbCount: number;
  pendingOrbCount: number;
};

export class BuffManager {
  private orbRenderer: BuffOrbRenderer | null = null;
  private activeBuffs = new Map<BuffType, ActiveBuff>();
  private droppedOrbs: BuffOrb[] = [];

  // Deferred spawn queue to avoid frame-spike on enemy death
  private pendingSpawns: PendingOrbSpawn[] = [];
  private orbSpawnMs = 0;
  private orbUpdateMs = 0;

  // Callbacks
  private onBuffActivated: ActivationHandler | null = null;
  private onBuffExpired: ((type: BuffType) => void) | null = null;

  // Pseudo-random buff distribution: track recent drops to guarantee variety
  private recentDrops: BuffType[] = [];
  private consecutiveNonDrops = 0;
  private awaitingFirstDrop = true;
  private readonly openingDrop: GameplayTuning["buffs"]["openingDrop"];
  private readonly replayOnRetry: boolean;
  private dropPool: readonly BuffType[] = BUFF_TYPES;
  private agentSeed: number | null = null;
  private cache: { zone: string; label: string; startS: number; orb: BuffOrb } | null = null;
  private readonly cacheHistory: CacheOutcome[] = [];
  private replacedDrops = 0;
  private readonly canReach: BuffManagerOptions["canReach"];
  private extended = false;
  get extendedLastKill() { return this.extended; }
  private dropRollRng: DeterministicRng;
  private buffTypeRng: DeterministicRng;
  private bonusRng: DeterministicRng;
  private readonly bonusKills: number;
  private berserkerKills = 0;
  private readonly dropChancePerKill: number;
  private readonly pityMaxConsecutiveMisses: number | null;
  private readonly carryPityAcrossWaves: boolean;
  private readonly recentExclusionCount: number;
  private readonly carrySelectionAcrossWaves: boolean;
  private readonly berserkerWeights: GameplayTuning["buffs"]["selection"]["berserker"];
  private fixedBerserker: boolean;
  private readonly killExtensionS: number;
  private readonly standardDurationS: number;
  private readonly waveStartMinimumS: number;
  private readonly orbLifetimeS: number;
  private readonly persistentTypes: ReadonlySet<BuffType>;

  constructor(scene: Scene, options: BuffManagerOptions = {}) {
    this.canReach = options.canReach;
    // Built once and kept for the whole run so a drop or pickup never creates,
    // compiles or disposes GPU resources. The renderer is visual-only; without a
    // DOM (deterministic gameplay tests) the simulation runs without it.
    if (typeof document !== "undefined") {
      this.orbRenderer = new BuffOrbRenderer(scene);
    }
    const tuning = options.tuning;
    this.openingDrop = tuning?.openingDrop ?? OPENING_DROP;
    this.dropChancePerKill = tuning?.dropChancePerKill ?? BUFF_DROP_CHANCE;
    this.pityMaxConsecutiveMisses = tuning?.pity.enabled === false
      ? null
      : (tuning?.pity.maxConsecutiveMisses ?? MAX_CONSECUTIVE_BUFF_NON_DROPS);
    this.carryPityAcrossWaves = tuning?.pity.carryAcrossWaves ?? true;
    this.recentExclusionCount = tuning?.selection.recentExclusionCount ?? 2;
    this.carrySelectionAcrossWaves = tuning?.selection.carryAcrossWaves ?? true;
    const timers = tuning ?? DESKTOP_HUMAN_BALANCE_BASELINE.buffs;
    this.berserkerWeights = timers.selection.berserker;
    this.fixedBerserker = timers.fixedBerserker;
    this.killExtensionS = timers.killExtensionS;
    this.bonusKills = timers.berserkerBonusKills;
    this.standardDurationS = timers.standardDurationS;
    this.waveStartMinimumS = timers.waveStartMinimumS;
    this.orbLifetimeS = tuning?.orbLifetimeS ?? ORB_LIFETIME_S;
    this.persistentTypes = new Set<BuffType>(
      (tuning?.shieldPersistsUntilBroken ?? true) ? ["health_boost"] : [],
    );
    const seed = options.seed === null ? Math.floor(Math.random() * 0x1_0000_0000) : options.seed ?? 1;
    this.replayOnRetry = options.seed !== null || options.rng !== undefined;
    const rootRng = options.rng ?? new DeterministicRng(seed);
    // Keep the drop roll and buff selection reproducible on independent streams.
    this.dropRollRng = rootRng.fork("buff-drop-roll");
    this.buffTypeRng = rootRng.fork("buff-drop-type");
    this.bonusRng = rootRng.fork("berserker-bonus");
  }

  /** Ranked rounds use a server-supplied stream and never grant automatic aim. */
  setAgentSeed(seed: number): void {
    this.agentSeed = seed;
    this.fixedBerserker = true;
    this.dropPool = BUFF_TYPES.filter(type => type !== "aimbot");
    const root = new DeterministicRng(seed);
    this.dropRollRng = root.fork("buff-drop-roll");
    this.buffTypeRng = root.fork("buff-drop-type");
    this.bonusRng = root.fork("berserker-bonus");
  }

  rewardHunt(): void {
    if (this.agentSeed !== null) this.activateBuff("rapid_fire");
  }

  /** Public hint. Only the ordinary, occlusion-tested sight pass may reveal the orb itself. */
  get cacheOffer(): CacheOffer | null {
    if (!this.cache) return null;
    const { zone, label, orb } = this.cache;
    const remainingS = Math.ceil((orb.getLifetime() - orb.getAge() - CLOCK_EPSILON_S) * 10) / 10;
    return { zone, label, remainingS, ...CACHE_CHOICES };
  }

  get cacheOutcomes(): readonly CacheOutcome[] {
    return this.cacheHistory;
  }

  /** The course owns the exact opening and closing ticks even if a frame is skipped. */
  advanceCaches(course: AgentCourse): void {
    if (this.agentSeed === null) return;
    const now = course.elapsedS;
    if (this.cache) {
      const { orb, startS } = this.cache;
      if (!orb.update(now - startS - orb.getAge())) {
        this.orbRenderer?.remove(orb);
        this.droppedOrbs.splice(this.droppedOrbs.indexOf(orb), 1);
        this.finishCache("expired");
      }
      return;
    }
    const site = cacheSite(course, this.agentSeed);
    if (!site || this.cacheHistory.at(-1)?.atS === now) return;
    const orb = new BuffOrb(site, BUFF_DEFINITIONS.one_tap, CACHE_LIFETIME_S, false, true);
    this.cache = { zone: site.zone, label: site.label, startS: now, orb };
    // Charge the offer against a future random drop, never the starter,
    // a guaranteed dry-streak drop or a Berserker reward.
    this.replacedDrops++;
    this.addOrb(orb);
  }

  private finishCache(choice: CacheOutcome["choice"]): number {
    const { zone, label, startS, orb } = this.cache!;
    const durationS = choice === "expired" ? 0 : choice === "walk" ? CACHE_CHOICES.walkS : CACHE_CHOICES.shootS;
    this.cacheHistory.push({ zone, label, atS: startS + orb.getAge(), choice, durationS });
    this.cache = null;
    return durationS;
  }

  get berserkerWindowFixed(): boolean {
    return this.fixedBerserker;
  }

  setOnBuffActivated(cb: ActivationHandler): void {
    this.onBuffActivated = cb;
  }

  setOnBuffExpired(cb: (type: BuffType) => void): void {
    this.onBuffExpired = cb;
  }

  /**
   * Called when any enemy dies. Uses a seeded 15% roll, with the seventh
   * consecutive would-be miss converted into a guaranteed drop.
   */
  onEnemyDeath(
    _enemyIndex: number,
    deathPosition: { x: number; y: number; z: number },
    wave = 1,
  ): BuffDropResult {
    this.extended = false;
    if (this.isBuffActive("berserker")) {
      for (const [type, buff] of this.activeBuffs) {
        if (buff.persistent || (type === "berserker" && this.fixedBerserker)
            || (this.agentSeed !== null && agentFixedWindow(type))) continue;
        const before = buff.remainingS;
        const extended = before + this.killExtensionS;
        buff.remainingS = this.fixedBerserker ? Math.min(extended, buff.durationS) : extended;
        if (buff.remainingS > before) this.extended = true;
      }
      if (++this.berserkerKills === this.bonusKills) {
        // Independent of the normal drop, its pity counter and selection history.
        // Resolve after this frame's deaths, so a multi-kill never powers itself.
        const pool = this.openingDrop.types;
        const missing = pool.filter(type => !this.activeBuffs.has(type));
        const choices = missing.length ? missing : pool;
        const type = choices[this.bonusRng.int(0, choices.length)]!;
        this.pendingSpawns.push({
          position: { ...deathPosition }, definition: BUFF_DEFINITIONS[type], berserkerBonus: true,
        });
      }
    }
    const roll = this.dropRollRng.next();
    let rolledDrop = roll < this.dropChancePerKill;
    if (rolledDrop && this.replacedDrops && !this.awaitingFirstDrop &&
        (this.pityMaxConsecutiveMisses === null || this.consecutiveNonDrops + 1 < this.pityMaxConsecutiveMisses)) {
      this.replacedDrops--;
      rolledDrop = false;
    }
    // The guarantee replaces a missed roll. It never awards a second orb or auto-collects.
    const openingDue = this.awaitingFirstDrop && this.consecutiveNonDrops + 1 >= this.openingDrop.byKill;
    const forcedByPity = !rolledDrop && (openingDue || (
      this.pityMaxConsecutiveMisses !== null && this.consecutiveNonDrops >= this.pityMaxConsecutiveMisses
    ));
    if (!rolledDrop && !forcedByPity) {
      this.consecutiveNonDrops += 1;
      return { dropped: false, forcedByPity: false };
    }

    this.consecutiveNonDrops = 0;
    const randomType = this.pickPseudoRandomBuff(this.awaitingFirstDrop ? this.openingDrop.types : this.dropPool, wave);
    this.awaitingFirstDrop = false;
    const def = BUFF_DEFINITIONS[randomType];
    // Defer orb creation to next update() to avoid frame spike during death processing
    this.pendingSpawns.push({
      position: { x: deathPosition.x, y: deathPosition.y, z: deathPosition.z },
      definition: def,
    });
    return {
      dropped: true,
      type: randomType,
      forcedByPity,
    };
  }

  private nextWaveTime(type: BuffType, buff: ActiveBuff): number {
    if (this.agentSeed !== null || buff.persistent || (type === "berserker" && this.fixedBerserker)) return buff.remainingS;
    return Math.max(buff.remainingS, this.waveStartMinimumS);
  }

  /** Preview the next wave without applying its minimum during the break. */
  getNextWaveBuffs(): ActiveBuffSnapshot[] {
    return this.getActiveBuffs().map(buff => ({ ...buff, remainingS: this.nextWaveTime(buff.type, buff) }));
  }

  onNewWave(): void {
    if (!this.carryPityAcrossWaves) this.consecutiveNonDrops = 0;
    if (!this.carrySelectionAcrossWaves) this.recentDrops.length = 0;
    for (const [type, buff] of this.activeBuffs) {
      buff.remainingS = this.nextWaveTime(type, buff);
    }
  }

  getBerserkerKills(): number {
    return this.isBuffActive("berserker") ? this.berserkerKills : 0;
  }

  /** Restart the run's drop sequence without carrying pity or selection history. */
  resetWaveProgress(): void {
    this.cacheHistory.length = 0;
    this.replacedDrops = 0;
    this.awaitingFirstDrop = true;
    this.consecutiveNonDrops = 0;
    this.recentDrops.length = 0;
    if (this.replayOnRetry) {
      this.dropRollRng.reset();
      this.buffTypeRng.reset();
      this.bonusRng.reset();
    }
  }

  /**
   * Re-assert carried effects after Game resets its weapon/player modifiers at
   * a wave boundary. Consumers receive an explicit reapplication context so
   * consumable effects such as a partially depleted shield are not refilled.
   */
  reapplyActiveBuffEffects(): void {
    for (const type of this.activeBuffs.keys()) {
      this.onBuffActivated?.(type, "reapplied");
    }
  }

  getWaveCarryoverSnapshot(): BuffWaveCarryoverSnapshot {
    return {
      activeBuffs: this.getActiveBuffs(),
      orbCount: this.droppedOrbs.length,
      pendingOrbCount: this.pendingSpawns.length,
    };
  }

  /**
   * Per-frame update. Ticks orbs, checks pickup, ticks buff timers.
   */
  update(
    deltaSeconds: number,
    playerPosition: { x: number; y: number; z: number },
  ): void {
    const updateStartedAt = performance.now();
    this.orbSpawnMs = 0;
    const simulationDt = Number.isFinite(deltaSeconds) ? Math.max(0, deltaSeconds) : 0;

    // dt=0 is the pause/intermission contract: do not materialize pending
    // spawns, collect nearby orbs, age lifetimes, or burn active durations.
    if (simulationDt === 0) {
      this.orbUpdateMs = performance.now() - updateStartedAt;
      return;
    }

    // A walk-over occurs at the end of a course tick. Debit existing clocks
    // before collection so the new power starts with its entire window.
    if (this.agentSeed !== null) this.tickActive(simulationDt, CLOCK_EPSILON_S);

    if (this.pendingSpawns.length > 0) {
      const spawnStartedAt = performance.now();
      for (const spawn of this.pendingSpawns) {
        this.addOrb(new BuffOrb(
          spawn.position,
          spawn.definition,
          this.orbLifetimeS,
          spawn.berserkerBonus,
        ));
        if (spawn.berserkerBonus) this.collectOrbAtIndex(this.droppedOrbs.length - 1);
      }
      this.pendingSpawns.length = 0;
      this.orbSpawnMs = performance.now() - spawnStartedAt;
    }

    // Update orbs and check walk-over pickup
    for (let i = this.droppedOrbs.length - 1; i >= 0; i--) {
      const orb = this.droppedOrbs[i]!;
      const alive = orb.charged || orb.update(simulationDt);

      if (!alive) {
        // Orb expired; the renderer has already shrunk it out.
        this.orbRenderer?.remove(orb);
        this.droppedOrbs.splice(i, 1);
        continue;
      }

      // Walk-over pickup check
      const dx = playerPosition.x - orb.spawnX;
      const dz = playerPosition.z - orb.spawnZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < ORB_PICKUP_RADIUS_M * ORB_PICKUP_RADIUS_M) {
        const dy = Math.abs(playerPosition.y - orb.spawnY);
        if (dy < 2.0 && (this.agentSeed === null || !this.canReach || this.canReach(orb.getPosition()))) {
          this.takeOrb(i, "walk");
          continue;
        }
      }
    }

    this.orbRenderer?.update(simulationDt);

    if (this.agentSeed === null) this.tickActive(simulationDt, 0);
    this.orbUpdateMs = performance.now() - updateStartedAt;
  }

  private tickActive(simulationDt: number, epsilon: number): void {
    for (const [type, buff] of this.activeBuffs) {
      if (buff.persistent) continue;
      buff.remainingS -= simulationDt;
      if (buff.remainingS <= epsilon) this.endBuff(type);
    }
  }

  /**
   * Raycast check against all orbs. Returns closest hit.
   */
  checkRaycastHit(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
  ): { hit: true; orbIndex: number; distance: number } | { hit: false } {
    let closestDist = Infinity;
    let closestIndex = -1;

    for (let i = 0; i < this.droppedOrbs.length; i++) {
      const orb = this.droppedOrbs[i]!;
      const dist = rayVsAabb(ox, oy, oz, dx, dy, dz, maxDist, orb.getAabb());
      if (dist < closestDist) {
        closestDist = dist;
        closestIndex = i;
      }
    }

    if (closestIndex >= 0 && closestDist < maxDist) {
      return { hit: true, orbIndex: closestIndex, distance: closestDist };
    }
    return { hit: false };
  }

  get droppedPickups(): readonly BuffOrb[] {
    return this.droppedOrbs;
  }

  /** Reuse the pickup ray for identification. The caller checks world occlusion. */
  aimedOrb(camera: PerspectiveCamera, direction: Vector3): BuffOrb | null {
    if (!this.droppedOrbs.length) return null;
    camera.getWorldDirection(direction);
    const { x, y, z } = camera.position;
    const hit = this.checkRaycastHit(x, y, z, direction.x, direction.y, direction.z, camera.far);
    return hit.hit ? this.droppedOrbs[hit.orbIndex]! : null;
  }

  /** Shot collection. Only the proximity check can grant a walk-over reward. */
  collectOrbAtIndex(index: number): BuffType | null {
    return this.takeOrb(index, "shoot");
  }

  private takeOrb(index: number, choice: "shoot" | "walk"): BuffType | null {
    if (index < 0 || index >= this.droppedOrbs.length) return null;
    const orb = this.droppedOrbs[index]!;
    const buffType = orb.getBuffType();
    this.orbRenderer?.collect(orb);
    this.droppedOrbs.splice(index, 1);
    const duration = orb.charged ? this.finishCache(choice)
      : this.agentSeed !== null && choice === "shoot" && !orb.berserkerBonus ? AGENT_BUFF_SECONDS[buffType] - 1 : undefined;
    this.activateBuff(buffType, orb, duration);
    return buffType;
  }

  isBuffActive(type: BuffType): boolean {
    return this.activeBuffs.has(type);
  }

  getActiveBuffs(): ActiveBuffSnapshot[] {
    const result: ActiveBuffSnapshot[] = [];
    for (const [type, buff] of this.activeBuffs) {
      result.push({
        type,
        remainingS: buff.remainingS,
        durationS: buff.durationS,
        persistent: buff.persistent,
      });
    }
    return result;
  }

  clearOrbs(): void {
    this.cache = null;
    this.droppedOrbs.length = 0;
    this.pendingSpawns.length = 0;
    this.orbRenderer?.clear();
    this.orbSpawnMs = 0;
    this.orbUpdateMs = 0;
  }

  clearAllBuffs(): void {
    for (const [type] of this.activeBuffs) {
      this.onBuffExpired?.(type);
    }
    this.activeBuffs.clear();
    this.clearOrbs();
  }

  dispose(): void {
    this.clearAllBuffs();
    this.orbRenderer?.dispose();
    this.orbRenderer = null;
  }

  getPerfSnapshot(): BuffPerfSnapshot {
    return {
      orbCount: this.droppedOrbs.length,
      orbCapacity: this.orbRenderer?.getCapacity() ?? 0,
      orbSpawnMs: this.orbSpawnMs,
      orbUpdateMs: this.orbUpdateMs,
    };
  }

  debugSetOrbCount(
    count: number,
    origin: { x: number; y: number; z: number },
    forward: { x: number; y: number; z: number },
  ): number {
    const nextCount = Math.max(0, Math.floor(count));
    this.clearOrbs();
    if (nextCount === 0) return 0;

    const forwardLength = Math.hypot(forward.x, forward.z);
    const normalizedX = forwardLength > 0.001 ? forward.x / forwardLength : 0;
    const normalizedZ = forwardLength > 0.001 ? forward.z / forwardLength : 1;
    const baseAngle = Math.atan2(normalizedZ, normalizedX);
    const orbsPerRing = 8;

    for (let index = 0; index < nextCount; index += 1) {
      const ring = Math.floor(index / orbsPerRing);
      const ringIndex = index % orbsPerRing;
      const ringCount = Math.min(orbsPerRing, nextCount - ring * orbsPerRing);
      const span = ringCount <= 1 ? 0 : Math.min(Math.PI * 0.9, Math.PI * (0.35 + ringCount * 0.06));
      const angle = ringCount <= 1
        ? baseAngle
        : baseAngle - span * 0.5 + (span * ringIndex) / Math.max(1, ringCount - 1);
      const distance = 3.4 + ring * 1.2;
      const type = BUFF_TYPES[index % BUFF_TYPES.length]!;
      this.addOrb(new BuffOrb(
        {
          x: origin.x + Math.cos(angle) * distance,
          y: origin.y,
          z: origin.z + Math.sin(angle) * distance,
        },
        BUFF_DEFINITIONS[type],
        this.orbLifetimeS,
      ));
    }

    return this.droppedOrbs.length;
  }

  debugActivateBuff(type: BuffType): BuffPickupResult | "ignored" {
    return this.activateBuff(type);
  }

  /** End a buff whose effect was used up, such as an Iron Skin shield shot off. */
  consumeBuff(type: BuffType): void {
    this.endBuff(type);
  }

  debugDeactivateBuff(type: BuffType): void {
    this.endBuff(type);
  }

  private endBuff(type: BuffType): void {
    if (!this.activeBuffs.has(type)) return;
    this.activeBuffs.delete(type);
    this.onBuffExpired?.(type);
  }

  /**
   * Shows an idle orb so boot-time shader compilation and the hidden warmup
   * render cover the real orb programs. Call the returned function afterwards.
   */
  warmupOrbRenderer(camera: PerspectiveCamera): () => void {
    return this.orbRenderer?.warmup(camera) ?? (() => {});
  }

  private addOrb(orb: BuffOrb): void {
    this.droppedOrbs.push(orb);
    this.orbRenderer?.spawn(orb);
  }

  /**
   * Pick a buff type using pseudo-random distribution.
   * Excludes types that appeared in the last 2 drops to guarantee variety.
   */
  private pickPseudoRandomBuff(pool: readonly BuffType[], wave: number): BuffType {
    // Filter out types that appeared in the last 2 drops
    const recentSet = this.recentExclusionCount > 0
      ? new Set(this.recentDrops.slice(-this.recentExclusionCount))
      : new Set<BuffType>();
    let candidates = pool.filter((t) => !recentSet.has(t));
    if (candidates.length === 0) candidates = [...pool];
    // Only change the type roll. Keep the opening pool, recent exclusions,
    // seven-kill guarantee and independent bonus stream intact.
    const weights = this.berserkerWeights;
    let extra = 0;
    if (weights && candidates.includes("berserker")) {
      if (this.isBuffActive("berserker")) {
        candidates = candidates.filter(type => type !== "berserker");
      } else if (wave >= weights.fromWave) {
        const stacked = wave >= weights.stackedFromWave && [...this.activeBuffs.values()].some(buff => !buff.persistent);
        extra = (stacked ? weights.stackedWeight : weights.weight) - 1;
      }
    }
    const picked = candidates[this.buffTypeRng.int(0, candidates.length + extra)] ?? "berserker";
    this.recentDrops.push(picked);
    // Keep queue bounded
    if (this.recentDrops.length > this.recentExclusionCount) this.recentDrops.shift();
    return picked;
  }

  private activateBuff(type: BuffType, orb?: BuffOrb, pickupDurationS?: number): BuffPickupResult | "ignored" {
    const existing = this.activeBuffs.get(type);
    const managed = this.agentSeed !== null;
    if (managed) {
      // Duplicates are spent, never banked. A charged offer buys its stated
      // window even over regular One Tap, with no leftover time carried in.
      if (type === "aimbot" || (existing && agentFixedWindow(type) && !orb?.charged)) return "ignored";
      if (agentDefense(type) && AGENT_DEFENSE.some(t => this.isBuffActive(t))) return "ignored";
    }
    if (type === "berserker") {
      // Consume a duplicate normally, but never queue a second window or bonus.
      if (existing && this.fixedBerserker) return "ignored";
      this.berserkerKills = 0;
    }
    const persistent = !managed && this.persistentTypes.has(type);
    const durationS = managed ? pickupDurationS ?? AGENT_BUFF_SECONDS[type] : persistent ? 0 : this.standardDurationS;
    if (existing) {
      // Refresh timer, then re-apply the effect. Refreshing the clock alone is
      // wrong for any buff whose effect can be consumed: an Iron Skin shield
      // that has already been shot off is never restored, so the player pays
      // for a pickup that visibly does nothing. Every activation handler is an
      // idempotent setter, so re-invoking it is safe for the other buffs too.
      if (orb?.charged || existing.remainingS <= durationS) {
        existing.durationS = durationS;
        existing.remainingS = durationS;
      }
      this.onBuffActivated?.(type, "refreshed", orb);
      return "refreshed";
    }
    this.activeBuffs.set(type, {
      remainingS: durationS,
      durationS,
      persistent,
    });
    this.onBuffActivated?.(type, "activated", orb);
    return "activated";
  }
}
