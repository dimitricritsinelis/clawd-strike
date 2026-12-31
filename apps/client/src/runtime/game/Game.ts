import { createLineOfSightScratch, hasLineOfSight } from "../enemies/enemyLineOfSight";
import type { ShotBuffs } from "../combat/playerShot";
import { AmbientLight, DirectionalLight, DoubleSide, Fog, HemisphereLight, MeshStandardMaterial, Object3D, PerspectiveCamera, Scene, type Texture, Vector3 } from "three";
import { installDesertSky, type DesertSkyHandle } from "../render/DesertSky";
import { buildWallFootVisibility, type WallFootVisibility } from "../render/wallFootVisibility";
import { Hud } from "../debug/Hud";
import {
  EnemyManager,
  type EnemyKillCallback,
  type EnemyManagerDebugSnapshot,
  type VisibleTarget,
} from "../enemies/EnemyManager";
import type { OverlapsHud } from "../enemies/EnemyNameplate";
import type { WeaponAudio } from "../audio/WeaponAudio";
import { buildNow, buildInSlices, type BuildSteps } from "../map/world/sceneBuild";
import { buildBlockoutSteps } from "../map/world/buildBlockout";
import { resolveCoplanarSurfacesSteps } from "../map/world/resolveCoplanarSurfaces";
import {
  buildPropsSteps,
  type PropsBuildResult,
  type PropsBuildStats,
  type RenderedPropPlacement,
} from "../map/props/buildProps";
import { designYawDegToWorldYawRad } from "../map/world/coordinateTransforms";
import type { WallDetailPlacementStats } from "../map/architecture/architecture";
import type { FloorMaterialLibrary } from "../render/materials/FloorMaterialLibrary";
import { compactWallMasks, type WallMaterialLibrary } from "../render/materials/WallMaterialLibrary";
import type { PropModelLibrary } from "../render/models/PropModelLibrary";
import type { RuntimeAnchorsSpec, RuntimeBlockoutSpec, RuntimeMapAssets } from "../map/spec/types";
import {
  PLAYER_EYE_HEIGHT_M,
  PlayerController,
  type PlayerInputState,
} from "../sim/PlayerController";
import { type RuntimeColliderAabb, WorldColliders } from "../sim/collision/WorldColliders";
import { DeterministicRng, deriveSubSeed, resolveRuntimeSeed } from "../utils/Rng";
import { disposeObjectRoot } from "../utils/disposeObjectRoot";
import type {
  RuntimeControlMode,
  RuntimeFloorMode,
  RuntimeFloorQuality,
  RuntimeSpawnId,
  RuntimeWallMode,
} from "../utils/UrlParams";
import { WEAPONS, bloodlustRates, type CombatKit, type WeaponId } from "../combat/CombatKit";
import type { Ak47ShotEvent } from "../weapons/Ak47FireController";
import { Ak47Weapon, type Ak47AmmoSnapshot } from "../weapons/Ak47Weapon";
import { resetTickIntent, type AgentAction, type TickIntent } from "../input/AgentAction";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import { stepHealthRegeneration } from "./HealthRegeneration";
import { RecoilRecovery } from "./RecoilRecovery";
import { ViewPunch } from "./ViewPunch";
import { raycastFirstHit, type RaycastAabbHit } from "../sim/collision/raycastAabb";
import type { ViewModelLighting } from "../weapons/viewModelLighting";
import { AgentCourse, spiceStreetStart } from "./AgentCourse";
import { agentScreen, type ScreenPerception } from "../../agent/sight";
import type { SceneView } from "../../agent/sceneView";

const DEFAULT_FOV = 75;
const LOOK_SENSITIVITY = 0.002;
const MIN_PITCH = -(Math.PI / 2) + 0.001;
const MAX_PITCH = (Math.PI / 2) - 0.001;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const AGENT_LOOK_ACCUM_LIMIT_DEG = 540;
// Lowered from 0.28. No longer coupled to the sky dome's tint: the PMREM bake in
// Renderer.createPmremEnvironment neutralises skyTint for the duration of the
// bake, so the dome's artistic colour and the irradiance it contributes are now
// independent. Before that decoupling, darkening the sky to match the targets
// dropped the frame's median luminance 92 -> 86 and had to be paid back here by
// raising this to 0.20; with the bake fixed, 0.14 holds the shade exactly on
// target (p5 24, median 92) while the visible sky is free to go as deep as it
// needs. If you tint the sky and the shade moves, that decoupling has regressed.
//
// This, not the hemisphere or ambient light, is what was
// holding the shade up: shaded surfaces here are lit overwhelmingly by the sky
// PMREM, so it behaves as the scene's real fill term while HEMI/AMBIENT are
// rounding errors against a key of 4.5. That is why every exposure and fill
// experiment behaved as a global tone curve - fitting a per-code-value LUT from
// before to after gave a residual under 2/255, i.e. no spatial selectivity at
// all. The same test on this constant gives 6.4/255 on Spawn-A and 7.8/255 on
// the west elevation: it is genuinely selective.
//
// The signature is visible in the percentiles. On Spawn-A, p95 does not move AT
// ALL (233 before, 233 after) while p5 falls 46 -> 34 and the median lands on
// target: 113 -> 92 against a target of 92, relative contrast 0.484 -> 0.555
// against a target of 0.552. Sunlit highlights untouched, shadow floor deepened.
//
// Known cost, and it is diagnostic rather than incidental. The Spice west
// elevation gets WORSE (relative contrast 0.462 -> 0.417, p95 124 -> 97) because
// that façade receives no direct sun, so the environment map is not its fill -
// it is its only key. Cutting it removes that camera's entire bright population.
// This is independent confirmation of the sun-azimuth finding recorded on
// HEMI_INTENSITY below; do not "fix" the elevation by putting this back.
const SCENE_ENVIRONMENT_INTENSITY = 0.14;
// Cutting these to tame the bright slivers along shutter frames, struts and
// door rails was tried and rejected: it removed only 22% of them on one camera,
// none on the other, and cost 3 luma of overall scene brightness in a frame
// that is already far too dim. The slivers are a symptom, not the defect — the
// target carries 27,000 bright pixels as broad sunlit stone and zero thin
// bright lines, where this render carries ~700 almost entirely AS thin lines.
// The fix is more lit surface, not less specular.
//
// RAISED, from 0.10 and 0.08. That earlier note only ruled out cutting these.
// Plaster is the dominant shaded surface in every street view, and at 0.10
// against a scene environment of 0.14 it was receiving an effective 0.014 of the
// indirect light - so the shaded walls had almost no fill by construction.
//
// This is the lever the shade deficit was waiting for, and it means that deficit
// was NOT purely a global-illumination ceiling. Sweeping to 0.28/0.24 moves the
// canopy camera 59 -> 68, the west elevation 51 -> 61 and the grounding closeup
// 49 -> 58 (targets 88/77/83), taking total absolute mean error across five
// cameras from 101 to 90 and total relative-contrast error from 0.372 to 0.363.
// Both metrics improve, which no exposure, fill or occlusion change managed.
//
// 0.45/0.40 was measured too and is NOT better: it buys more mean (error 82) but
// costs contrast badly (0.437), overshooting the cameras that were already on
// target. Two cameras still overshoot at 0.28 - Spawn-A 103 -> 107 against 101
// and the tea terrace 109 -> 122 against 98, the latter already over before this.
// Those two want per-area material work, not a lower value here.
const KIT_PLASTER_ENVIRONMENT_INTENSITY = 0.28;
// Timber was carrying 7-9x the plaster's environment response. Dry weathered
// wood is a rough dielectric: its specular lobe is small, and against a warm
// desert PMREM a lobe that size renders as a pink-copper film laid over the
// whole member. That film — not the albedo, and not gloss, since the shader
// already floors roughness at 0.97 — is why every shutter, lattice, frame and
// display post in the merchant closeup read as oxidised metal or plastic rather
// than wood. Pulled to just above plaster so timber still picks up sky bounce in
// shade while its own grain and tone decide its colour.
const KIT_TIMBER_ENVIRONMENT_INTENSITY = 0.18;
const KIT_METAL_ENVIRONMENT_INTENSITY = 1.15;
const DETAIL_PLASTER_ENVIRONMENT_INTENSITY = 0.24;
const DETAIL_TIMBER_ENVIRONMENT_INTENSITY = 0.12;
// Lowered from 0.72. Facade ironwork - shutter hinge clips, sign brackets, the
// small hardware scattered across every frontage - was rendering as pale BLUE
// tabs stuck onto warm timber: measured 71 luminance at a red-to-blue ratio of
// 0.96 (blue-dominant) against the shutter timber right beside it at 41 and
// 2.67. Brighter than the joinery it is bolted to, and the wrong hue, so it read
// as plastic rather than iron.
//
// The cause is that these members are almost entirely environment reflection,
// not albedo - which is why the tint on the hinge clips in v3Architecture could
// never fix it and is documented there as a dead end. Driving this to 0.05
// confirmed it: the clips fell to 17 and their ratio flipped to 1.72, while the
// timber beside them did not move at all. 0.20 puts them at 33 / 1.15 - darker
// than the joinery, warm-neutral rather than blue, and still readable, which is
// what the earlier floor on ironwork albedo was trying and failing to achieve.
const DETAIL_METAL_ENVIRONMENT_INTENSITY = 0.20;
const PROP_MODEL_ENVIRONMENT_INTENSITY = 0.18;

function applyStaticMaterialRenderBudget(root: Object3D): void {
  const finishes = new Set<MeshStandardMaterial>();
  root.traverse((object) => {
    const mesh = object as Object3D & { isMesh?: boolean; material?: unknown };
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const candidate of materials) {
      if (!candidate || typeof candidate !== "object") continue;
      if (candidate instanceof MeshStandardMaterial) finishes.add(candidate);
      const material = candidate as {
        transparent?: boolean;
        side?: number;
        forceSinglePass?: boolean;
        needsUpdate?: boolean;
      };
      if (material.transparent !== true || material.side !== DoubleSide) continue;
      material.forceSinglePass = true;
      material.needsUpdate = true;
    }
  });
  compactWallMasks(finishes);
}

function applyKitEnvironmentResponse(root: Object3D, environment: Texture): void {
  const configured = new Set<MeshStandardMaterial>();
  root.traverse((object) => {
    const mesh = object as Object3D & { isMesh?: boolean; material?: unknown };
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const candidate of materials) {
      if (!(candidate instanceof MeshStandardMaterial) || configured.has(candidate)) continue;
      const materialId = candidate.userData.kitPbrMaterialId;
      const detailMaterialId = candidate.userData.wallDetailPbrMaterialId;
      const propModelId = candidate.userData.propModelId;
      if (
        typeof materialId !== "string"
        && typeof detailMaterialId !== "string"
        && typeof propModelId !== "string"
      ) {
        continue;
      }
      configured.add(candidate);
      candidate.envMap = environment;
      if (typeof propModelId === "string") {
        candidate.envMapIntensity = PROP_MODEL_ENVIRONMENT_INTENSITY;
      } else if (detailMaterialId === "ph_rusty_metal_02") {
        candidate.envMapIntensity = DETAIL_METAL_ENVIRONMENT_INTENSITY;
      } else if (detailMaterialId === "ph_worn_planks" || detailMaterialId === "ph_rough_pine_door") {
        candidate.envMapIntensity = DETAIL_TIMBER_ENVIRONMENT_INTENSITY;
      } else if (typeof detailMaterialId === "string") {
        candidate.envMapIntensity = DETAIL_PLASTER_ENVIRONMENT_INTENSITY;
      } else if (materialId === "ph_rusty_metal_02") {
        candidate.envMapIntensity = KIT_METAL_ENVIRONMENT_INTENSITY;
      } else if (materialId === "ph_worn_planks" || materialId === "ph_rough_pine_door") {
        candidate.envMapIntensity = KIT_TIMBER_ENVIRONMENT_INTENSITY;
      } else {
        candidate.envMapIntensity = KIT_PLASTER_ENVIRONMENT_INTENSITY;
      }
      candidate.needsUpdate = true;
    }
  });
}

// ── Camera shake constants ────────────────────────────────────────────────────
// Firing adds no camera shake: the player's view kick is the deterministic
// recoil pattern (see RecoilRecovery) and the viewmodel's own motion.
/** Damage-hit shake impulse (metres) — scales with damage fraction. */
const SHAKE_DAMAGE_BASE = 0.045;
/** Spring stiffness for shake recovery. */
const SHAKE_STIFFNESS = 180;
/** Spring damping for shake recovery. */
const SHAKE_DAMPING = 18;
/**
 * Largest integration step the shake spring may take. Explicit (semi-implicit)
 * Euler on this spring stays stable only while dt is comfortably under
 * 2/SHAKE_DAMPING (0.111 s) — the step matrix crosses |eigenvalue| = 1 at
 * dt ≈ 0.078 s. 1/120 s leaves a wide margin at any frame rate.
 */
const SHAKE_MAX_STEP_S = 1 / 120;

export type ShakeSpringState = {
  offset: number;
  velocity: number;
};

/**
 * Advances one axis of the camera-shake spring, sub-stepped so the explicit
 * integrator never runs outside its stable region regardless of frame time.
 * Exported for the stability regression test.
 */
export function integrateShakeSpring(state: ShakeSpringState, deltaSeconds: number): void {
  let remaining = Math.max(0, deltaSeconds);
  while (remaining > 0) {
    const step = Math.min(SHAKE_MAX_STEP_S, remaining);
    remaining -= step;
    const accel = -state.offset * SHAKE_STIFFNESS - state.velocity * SHAKE_DAMPING;
    state.velocity += accel * step;
    state.offset += state.velocity * step;
  }
}

export type CameraPose = {
  pos: {
    x: number;
    y: number;
    z: number;
  };
  lookAt: {
    x: number;
    y: number;
    z: number;
  };
  fovDeg: number;
};

export type WeaponShotPayload = Ak47ShotEvent;

type GameOptions = {
  simulationOnly?: boolean;
  headlessAgent?: boolean;
  desktopFinishes?: boolean;
  gameplayTuning: GameplayTuning;
  controlMode: RuntimeControlMode;
  mapId: string;
  seedOverride: number | null;
  freezeInput?: boolean;
  deferInputBindings?: boolean;
  spawn?: RuntimeSpawnId;
  debug?: boolean;
  createEnvironmentMap: (scene: Scene, position: Vector3) => Texture | null;
  onTogglePerfHud?: () => void;
  mountEl?: HTMLElement;
  onWeaponShot?: (shot: WeaponShotPayload) => void;
  aimbot?: () => "sweep" | "snap" | "pickup" | null;
  unlimitedHealth?: boolean;
  playerRunSpeedMps?: number;
};

type MapMaterials = {
  resolvedFloorMode: RuntimeFloorMode;
  resolvedWallMode: RuntimeWallMode;
  floorQuality: RuntimeFloorQuality;
  floorMaterials: FloorMaterialLibrary | null;
  wallMaterials: WallMaterialLibrary | null;
  propModels: PropModelLibrary | null;
  facadeModels: PropModelLibrary | null;
};

type MapPreparation = {
  signal: AbortSignal;
  coplanar: { plan?: Uint32Array };
  onBlockout?: (root: Object3D) => void;
};

type SpawnPose = {
  x: number;
  y: number;
  z: number;
  yawRad: number;
  zoneId: string | null;
};

export class Game {
  readonly scene: Scene;
  readonly breezeTime = { value: 0 };
  readonly camera: PerspectiveCamera;
  wallFootVisibility: WallFootVisibility | null = null;

  private desertSky: DesertSkyHandle | null = null;
  private sunLight: DirectionalLight | null = null;
  private hemiLight: HemisphereLight | null = null;
  private ambientLight: AmbientLight | null = null;
  private readonly sunProbeHit: RaycastAabbHit = {
    distance: 0, point: new Vector3(), normal: new Vector3(), colliderId: "", colliderKind: "wall",
  };
  private controlMode: RuntimeControlMode = "human";
  private rankedSeed: number | null = null;
  course: AgentCourse | null = null;
  private readonly pressedKeys = new Set<string>();
  private readonly lookDirection = new Vector3();
  private readonly cameraForward = new Vector3();
  private readonly aimbot: GameOptions["aimbot"];
  private readonly aimTarget = new Vector3();
  private manualLookS = 0;
  private trackingHead = false;
  private aimNeedsRelease = false;
  private readonly playerController: PlayerController;
  private weaponId: WeaponId = "ak47";
  private bloodlustRates: ReturnType<typeof bloodlustRates>;
  private weapon = new Ak47Weapon({ seed: 1 });
  private adrenalineRush = false;
  private rushRemainingS = 0;
  private bloodlustRpm = 0;
  private readonly tickIntent: TickIntent = {
    moveX: 0,
    moveZ: 0,
    lookYawDelta: 0,
    lookPitchDelta: 0,
    jump: false,
    fire: false,
    reload: false,
    crouch: false,
  };
  private readonly frameInput: PlayerInputState = {
    forward: 0,
    right: 0,
    crouchHeld: false,
    jumpPressed: false,
  };

  private yaw = 0;
  private pitch = 0;
  private lockedCameraPose: CameraPose | null = null;
  private pointerLocked = false;
  private freezeInput = false;
  private humanFireHeld = false;
  private humanFirePressed = false;
  private humanJumpQueued = false;
  private humanReloadQueued = false;
  private humanLookDeltaX = 0;
  private humanLookDeltaY = 0;
  private agentMoveX = 0;
  private agentMoveZ = 0;
  private agentLookYawDeltaDeg = 0;
  private agentLookPitchDeltaDeg = 0;
  private agentJumpQueued = false;
  private agentReloadQueued = false;
  private agentFireHeld = false;
  private agentCrouchHeld = false;
  private mobileActive = false;
  private readonly desktopFinishes: boolean;
  private mobileMoveX = 0;
  private mobileMoveZ = 0;
  private mobileLookDeltaX = 0;
  private mobileLookDeltaY = 0;
  private mobileFireHeld = false;
  private mobileJumpQueued = false;
  private mobileReloadQueued = false;
  private mobileCrouchHeld = false;
  private spawn: RuntimeSpawnId = "A";
  private mapId = "bazaar-map";
  private seedOverride: number | null = null;
  private createEnvironmentMap: ((scene: Scene, position: Vector3) => Texture | null) | null = null;
  private materials: MapMaterials | null = null;
  private stagedProps: PropsBuildResult | null = null;
  private blockoutSpec: RuntimeBlockoutSpec | null = null;
  private anchorsSpec: RuntimeAnchorsSpec | null = null;
  private blockoutRoot: Object3D | null = null;
  private propsRoot: Object3D | null = null;
  private worldColliders: WorldColliders | null = null;
  private runtimeColliders: RuntimeColliderAabb[] = [];
  private propColliders: RuntimeColliderAabb[] = [];
  private renderedAnchorIds: string[] = [];
  private renderedPropPlacements: RenderedPropPlacement[] = [];
  private propStats: PropsBuildStats = {
    seed: 1,
    candidatesTotal: 0,
    collidersPlaced: 0,
    rejectedClearZone: 0,
    rejectedBounds: 0,
    rejectedGapRule: 0,
  };
  private wallDetailStats: WallDetailPlacementStats = {
    enabled: false,
    seed: 1,
    density: 0,
    segmentCount: 0,
    segmentsDecorated: 0,
    instanceCount: 0,
  };
  private enemyManager: EnemyManager | null = null;
  private readonly gameplayTuning: GameplayTuning;
  private playerHealth = 100;
  private overhealDrainRemainder = 0;
  private secondsSincePlayerDamage = 0;
  private overshield = 0;
  private isDead = false;
  private spawnPoseCache: SpawnPose | null = null;
  private onLandingCallback: ((impactMps: number) => void) | null = null;
  private hud: Hud | null = null;
  private debugHotkeysEnabled = false;
  private onTogglePerfHud: (() => void) | null = null;
  private readonly onWeaponShot: (shot: WeaponShotPayload) => void;
  private unlimitedHealth = false;
  private invulnerable = false;
  private bulletTime = false;
  private weaponLoaded = false;
  private weaponAlignDot = -1;
  private weaponAlignAngleDeg = 180;
  private weaponShotsFiredLastFrame = 0;
  private weaponShotIndex = 0;
  private weaponSpreadDeg = 0;
  private weaponBloomDeg = 0;
  private weaponLastShotRecoilPitchDeg = 0;
  private weaponLastShotRecoilYawDeg = 0;
  /** Recoil the player has not yet pulled down; returns to zero after the spray. */
  private readonly recoilRecovery = new RecoilRecovery();
  /** Render-only per-shot camera thump; never touches yaw/pitch or the shot ray. */
  private readonly viewPunch = new ViewPunch(1);
  private damageShakeRng?: DeterministicRng;

  // Camera shake: spring state for X and Y offset
  private shakeX = 0;
  private shakeXVel = 0;
  /** Reused scratch so the per-frame spring integration allocates nothing. */
  private readonly shakeSpringX: ShakeSpringState = { offset: 0, velocity: 0 };
  private readonly shakeSpringY: ShakeSpringState = { offset: 0, velocity: 0 };
  private shakeY = 0;
  private shakeYVel = 0;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.debugHotkeysEnabled && event.code === "F5") {
      this.onTogglePerfHud?.();
      event.preventDefault();
      return;
    }

    this.pressedKeys.add(event.code);
    // Space also activates a focused menu button. Never replay it as a jump.
    if (event.code === "Space" && !event.repeat && !this.freezeInput && !(event.target instanceof HTMLButtonElement)) {
      this.humanJumpQueued = true;
    }
    if (
      event.code === "KeyR" &&
      !event.repeat &&
      this.controlMode === "human" &&
      this.canAcceptGameplayInput()
    ) {
      this.humanReloadQueued = true;
      event.preventDefault();
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly onWindowBlur = (): void => {
    if (this.controlMode === "human") {
      this.resetInputState();
    }
  };

  private readonly onVisibilityChange = (): void => {
    if (this.controlMode === "human" && document.visibilityState !== "visible") {
      this.resetInputState();
    }
  };

  private readonly onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    if (this.controlMode !== "human" || !this.canAcceptGameplayInput()) return;
    this.humanFireHeld = true;
    this.humanFirePressed = true;
    event.preventDefault();
  };

  private readonly onMouseUp = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    this.humanFireHeld = false;
  };

  private readonly onContextMenu = (event: MouseEvent): void => {
    if (this.controlMode !== "human" || !this.pointerLocked) return;
    event.preventDefault();
  };

  constructor(options: GameOptions) {
    this.scene = new Scene();
    this.desktopFinishes = options.desktopFinishes ?? false;
    this.gameplayTuning = options.gameplayTuning;
    this.bloodlustRates = bloodlustRates(this.weaponId, this.gameplayTuning.buffs);

    this.camera = new PerspectiveCamera(DEFAULT_FOV, 1, 0.1, 1500);
    this.camera.rotation.order = "YXZ";
    this.camera.position.set(0, PLAYER_EYE_HEIGHT_M, 8);

    this.controlMode = options.controlMode;
    this.mapId = options.mapId;
    this.seedOverride = options.seedOverride;
    this.createEnvironmentMap = options.createEnvironmentMap;
    this.freezeInput = options.freezeInput ?? false;
    this.spawn = options.spawn ?? "A";
    this.debugHotkeysEnabled = options.debug ?? false;
    this.onTogglePerfHud = options.onTogglePerfHud ?? null;
    this.onWeaponShot = shot => {
      // A kill can change recoil before the next round in this very frame.
      // A buffered shot can fire after its trigger was already released.
      if (shot.aimLocked) this.aimNeedsRelease = this.tickIntent.fire;
      else this.viewPunch.addShot(shot.isFirstShot, shot.recoilScale);
      options.onWeaponShot?.(shot);
    };
    this.aimbot = options.aimbot;
    this.unlimitedHealth = options.unlimitedHealth ?? false;
    this.playerController = new PlayerController(options.playerRunSpeedMps);

    if (!options.simulationOnly) this.setupLighting();
    this.setupInitialView();
    this.enemyManager = new EnemyManager(this.scene, this.gameplayTuning, options.simulationOnly, options.headlessAgent);

    const weaponSeed = resolveRuntimeSeed(this.mapId, this.seedOverride);
    this.weapon = new Ak47Weapon({
      seed: weaponSeed,
      magazineCapacity: this.gameplayTuning.player.economy.magazineCapacity,
      reserveStart: this.gameplayTuning.player.economy.waveStartReserve,
      reserveCapacity: this.gameplayTuning.player.economy.reserveCapacity,
    });
    this.viewPunch.reseed(deriveSubSeed(weaponSeed, "view-punch"));
    this.playerHealth = this.gameplayTuning.player.economy.waveStartHealth;

    if (options.simulationOnly) return;
    const mountEl = options.mountEl ?? document.querySelector<HTMLElement>("#runtime-root") ?? document.querySelector<HTMLElement>("#app");
    if (options.debug && mountEl) {
      this.hud = new Hud(mountEl);
    }

    if (!options.deferInputBindings) this.attachInputBindings();
  }

  /** Speculative scene preparation must never consume lobby input. */
  attachInputBindings(): void {
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("mousedown", this.onMouseDown);
    window.addEventListener("mouseup", this.onMouseUp);
    window.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("blur", this.onWindowBlur);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setPointerLocked(locked: boolean): void {
    this.pointerLocked = locked;
    if (!locked && this.controlMode === "human") {
      this.resetInputState();
    }
  }

  setMobileActive(active: boolean): void {
    this.mobileActive = active;
  }

  feedMobileInput(input: {
    moveX: number;
    moveZ: number;
    lookDeltaX: number;
    lookDeltaY: number;
    fire: boolean;
    firePressed: boolean;
    jump: boolean;
    reload: boolean;
    crouch: boolean;
  }): void {
    this.mobileMoveX = input.moveX;
    this.mobileMoveZ = input.moveZ;
    this.mobileLookDeltaX += input.lookDeltaX;
    this.mobileLookDeltaY += input.lookDeltaY;
    this.mobileFireHeld = input.fire;
    this.humanFirePressed = input.firePressed;
    if (input.jump) this.mobileJumpQueued = true;
    if (input.reload) this.mobileReloadQueued = true;
    this.mobileCrouchHeld = input.crouch;
  }

  setFreezeInput(freeze: boolean): void {
    this.freezeInput = freeze;
    if (freeze) {
      this.aimNeedsRelease = false;
      this.humanFireHeld = false;
      this.humanFirePressed = false;
      this.humanJumpQueued = false;
      this.humanReloadQueued = false;
      this.agentFireHeld = false;
      this.agentReloadQueued = false;
      this.agentJumpQueued = false;
      this.weapon.cancelTrigger();
    }
  }

  setCameraPose(pose: CameraPose): void {
    this.lockedCameraPose = {
      pos: { ...pose.pos },
      lookAt: { ...pose.lookAt },
      fovDeg: pose.fovDeg,
    };
    this.recoilRecovery.reset();
    this.viewPunch.reset();
    this.applyLockedCameraPose();
  }

  /** Props depend only on their own model pack. Keep their root detached until
   * the blockout is ready so scene and collision ordering stay the same. */
  async prepareProps({ blockout, anchors }: RuntimeMapAssets, propModels: PropModelLibrary, signal: AbortSignal): Promise<Object3D> {
    this.stagedProps = await buildInSlices(buildPropsSteps({
      desktopFinishes: this.desktopFinishes,
      mapId: this.mapId, blockout, anchors, seedOverride: this.seedOverride, propModels,
    }), signal);
    return this.stagedProps.root;
  }

  async prepareMapSpecs(
    { blockout, anchors }: RuntimeMapAssets,
    materials: MapMaterials,
    sliced?: MapPreparation,
  ): Promise<void> {
    this.blockoutSpec = blockout;
    this.applyMapLightingBounds(blockout);
    this.anchorsSpec = anchors;
    this.materials = materials;
    const steps = this.rebuildWorld(sliced);
    if (sliced) await buildInSlices(steps, sliced.signal);
    else buildNow(steps);
  }

  getColliderCount(): number {
    return this.runtimeColliders.length;
  }

  /** Render roots of the static world that bullets can mark. */
  getBulletDecalSurfaceRoots(): Object3D[] {
    const roots: Object3D[] = [];
    if (this.blockoutRoot) roots.push(this.blockoutRoot);
    if (this.propsRoot) roots.push(this.propsRoot);
    return roots;
  }

  // Three short range samples through the ordinary view. Discard geometry
  // identity and distances beyond the immediate steering horizon.
  private steeringClearance() {
    const camera = this.camera;
    const angle = Math.min(Math.PI / 6, Math.atan(.85 * camera.aspect * Math.tan(camera.fov * Math.PI / 360)));
    const sample = (yaw: number) => {
      const dir = new Vector3(Math.sin(yaw), 0, -Math.cos(yaw)).applyQuaternion(camera.quaternion);
      return !!this.worldColliders && raycastFirstHit(this.worldColliders, camera.position, dir, 2.5, this.sunProbeHit);
    };
    return { left: sample(-angle), front: sample(0), right: sample(angle) };
  }

  getPublicPerception(enhanced = false, image?: SceneView): ScreenPerception | {
    visibleTargets: VisibleTarget[]; movementBlocked: boolean;
    screen?: never; visibleOrbs?: never; nearWall?: never;
  } {
    if (enhanced) {
      const screen = agentScreen(this.camera);
      image?.begin(this.camera, this.worldColliders);
      const sight: ScreenPerception = {
        screen, visibleOrbs: [],
        visibleTargets: this.getIsDead() ? [] : this.enemyManager?.getVisibleTargets(this.camera, screen, image) ?? [],
        movementBlocked: !this.getIsDead() && this.playerController.getMovementBlocked(),
        ...(!this.getIsDead() ? { nearWall: this.steeringClearance() } : {}),
      };
      return sight;
    }
    return {
      visibleTargets: this.getIsDead() ? [] : this.enemyManager?.getVisibleTargets(this.camera) ?? [],
      movementBlocked: !this.getIsDead() && this.playerController.getMovementBlocked(),
    };
  }

  getPropsBuildStats(): PropsBuildStats {
    return this.propStats;
  }

  getRenderedAnchorIds(): readonly string[] {
    return this.renderedAnchorIds;
  }

  /** Internal visual-QA evidence from the exact dressing path rendered this frame. */
  getRenderedPropPlacements(): readonly RenderedPropPlacement[] {
    return this.renderedPropPlacements;
  }

  getWallDetailStats(): WallDetailPlacementStats {
    return this.wallDetailStats;
  }

  onMouseDelta(deltaX: number, deltaY: number): void {
    if (this.controlMode !== "human" || !this.canAcceptGameplayInput()) return;
    this.humanLookDeltaX += deltaX;
    this.humanLookDeltaY += deltaY;
  }

  update(deltaSeconds: number): void {
    // A zero simulation delta is a hard pause contract. Do not let input,
    // stance, tactical planning, attack tokens, overlap resolution, weapon
    // state, regeneration, or callbacks mutate while an overlay owns time.
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) {
      this.weaponShotsFiredLastFrame = 0;
      return;
    }
    if (this.worldColliders) {
      this.buildTickIntent();
      this.applyLookIntent();
      this.updateInputState();
      if (this.tickIntent.reload && this.canAcceptGameplayInput()) {
        this.weapon.queueReload();
      }
      this.playerController.step(deltaSeconds, this.frameInput, this.yaw);
      if (this.rushRemainingS > 0) {
        this.rushRemainingS -= deltaSeconds;
        if (this.rushRemainingS < 1e-6) {
          this.rushRemainingS = 0;
          this.playerController.setSpeedMultiplier(this.gameplayTuning.buffs.speedMultiplier);
        }
      }
      const impactMps = this.playerController.getLandingSpeedMps();
      if (impactMps > 0) this.onLandingCallback?.(impactMps);
      if (this.lockedCameraPose) {
        this.applyLockedCameraPose();
      } else {
        this.updateCameraFromPlayer();
      }
      this.desertSky?.update();

      this.camera.getWorldDirection(this.cameraForward);
      this.trackingHead = false;
      if (this.aimNeedsRelease && (!this.tickIntent.fire || !this.aimbot?.())) this.aimNeedsRelease = false;
      this.manualLookS = Math.max(0, this.manualLookS - deltaSeconds);
      const fireResult = this.weapon.update(
        {
          deltaSeconds,
          fireHeld: this.tickIntent.fire && !this.aimNeedsRelease && this.canAcceptGameplayInput(),
          origin: this.camera.position,
          forward: this.cameraForward,
          aimBeforeShot: this.aimBeforeShot,
          grounded: this.playerController.getGrounded(),
          speedMps: this.adrenalineRush && this.playerController.getGrounded()
            ? 0 : this.playerController.getHorizontalSpeedMps(),
          world: this.worldColliders,
        },
        this.onWeaponShot,
      );

      this.weaponShotsFiredLastFrame = fireResult.shotsFired;
      this.weaponShotIndex = fireResult.shotIndex;
      this.weaponSpreadDeg = fireResult.spreadDeg;
      this.weaponBloomDeg = fireResult.bloomDeg;
      this.weaponLastShotRecoilPitchDeg = fireResult.lastShotRecoilPitchDeg;
      this.weaponLastShotRecoilYawDeg = fireResult.lastShotRecoilYawDeg;

      if (fireResult.recoilShots > 0) {
        // Record only the kick that survived the pitch clamp so recovery can
        // never return more than the view actually moved.
        const yawBefore = this.yaw;
        const pitchBefore = this.pitch;
        if (fireResult.recoilPitchRad !== 0 || fireResult.recoilYawRad !== 0) {
          this.setLookAngles(this.yaw + fireResult.recoilYawRad, this.pitch + fireResult.recoilPitchRad);
        }
        this.recoilRecovery.addShot(this.pitch - pitchBefore, this.yaw - yawBefore);
      }
      if (!this.lockedCameraPose) {
        const recovery = this.recoilRecovery.step(deltaSeconds * WEAPONS[this.weaponId].recoveryRate);
        if (recovery.pitchRad !== 0 || recovery.yawRad !== 0) {
          this.setLookAngles(this.yaw + recovery.yawRad, this.pitch + recovery.pitchRad);
        }
      }

      if (this.enemyManager) {
        this.enemyManager.update(
          deltaSeconds,
          this.playerController.getPosition(),
          this.playerHealth,
          this.worldColliders,
          this.playerController.getCurrentHeight(),
          this.playerController.getCurrentEyeHeight(),
          this.bulletTime,
          this.invulnerable,
        );
        const delta = this.enemyManager.getPlayerHealthDelta();
        if (this.unlimitedHealth) {
          this.playerHealth = Math.max(this.playerHealth, this.gameplayTuning.player.economy.maxHealth);
        } else {
          let remaining = delta;
          if (this.overshield > 0 && remaining > 0) {
            const absorbed = Math.min(this.overshield, remaining);
            this.overshield -= absorbed;
            remaining -= absorbed;
          }
          this.playerHealth = Math.max(0, this.playerHealth - remaining);
        }
        const regeneration = stepHealthRegeneration(
          this.gameplayTuning.player.economy.regeneration,
          this.playerHealth,
          this.secondsSincePlayerDamage,
          deltaSeconds,
          delta,
        );
        this.secondsSincePlayerDamage = regeneration.secondsSinceDamage;
        if (!this.unlimitedHealth && regeneration.healthRestored > 0) {
          this.playerHealth += regeneration.healthRestored;
        }
        // ── Damage shake: proportional to damage taken ──────────────────────
        if (delta > 0) {
          const damageNorm = Math.min(1, delta / this.gameplayTuning.enemy.combat.damagePerHit);
          const impulse = SHAKE_DAMAGE_BASE * damageNorm;
          this.shakeXVel += ((this.damageShakeRng?.next() ?? Math.random()) * 2 - 1) * impulse;
          this.shakeYVel -= Math.abs(impulse) * 0.6; // bias upward jolt on damage
        }
        if (!this.unlimitedHealth && this.playerHealth <= 0 && !this.isDead) {
          this.isDead = true;
          this.recoilRecovery.reset();
          this.viewPunch.reset();
          this.setFreezeInput(true);
        }
      }

      // Track the pose we are about to draw. On firing frames keep the last
      // bullet centered until the next frame, even when it killed its target.
      if (!fireResult.shotsFired) this.trackHead(deltaSeconds);

      // ── Shake spring update ───────────────────────────────────────────────
      // Explicit integration of this spring is only stable while
      // dt < ~2/SHAKE_DAMPING. At the loop's 100 ms dt clamp the step matrix has
      // an eigenvalue of -2, so every frame doubles the shake and the camera
      // diverges out of the world (and eventually to NaN) on any device that
      // drops below ~12 fps. Sub-stepping keeps each integration step inside the
      // stable region no matter how long the frame was.
      this.shakeSpringX.offset = this.shakeX;
      this.shakeSpringX.velocity = this.shakeXVel;
      this.shakeSpringY.offset = this.shakeY;
      this.shakeSpringY.velocity = this.shakeYVel;
      integrateShakeSpring(this.shakeSpringX, deltaSeconds);
      integrateShakeSpring(this.shakeSpringY, deltaSeconds);
      this.shakeX = this.shakeSpringX.offset;
      this.shakeXVel = this.shakeSpringX.velocity;
      this.shakeY = this.shakeSpringY.offset;
      this.shakeYVel = this.shakeSpringY.velocity;

      // Authored review shots own the camera for the entire frame. Player camera
      // shake continues to settle in the background but must not move the shot.
      this.viewPunch.step(deltaSeconds);
      if (this.lockedCameraPose) {
        this.applyLockedCameraPose();
      } else if (!this.trackingHead) {
        this.camera.position.x += this.shakeX;
        this.camera.position.y += this.shakeY;
        // Last camera-rotation write of the frame: the next frame's look update
        // overwrites these angles before the shot ray is read.
        this.camera.rotation.x += this.viewPunch.getPitchRad();
        this.camera.rotation.y += this.viewPunch.getYawRad();
        this.camera.rotation.z += this.viewPunch.getRollRad();
      }
    }

    if (this.hud) {
      const position = this.playerController.getPosition();
      this.hud.update({
        x: position.x,
        y: position.y,
        z: position.z,
        yawDeg: this.yaw * RAD_TO_DEG,
        pitchDeg: this.pitch * RAD_TO_DEG,
        grounded: this.playerController.getGrounded(),
        speedMps: this.playerController.getHorizontalSpeedMps(),
        propStats: this.propStats,
        weaponStats: {
          loaded: this.weaponLoaded,
          dot: this.weaponAlignDot,
          angleDeg: this.weaponAlignAngleDeg,
          shotsFired: this.weaponShotsFiredLastFrame,
          shotIndex: this.weaponShotIndex,
          spreadDeg: this.weaponSpreadDeg,
          bloomDeg: this.weaponBloomDeg,
          lastShotRecoilPitchDeg: this.weaponLastShotRecoilPitchDeg,
          lastShotRecoilYawDeg: this.weaponLastShotRecoilYawDeg,
        },
      });
    }
  }

  teardown(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("mousedown", this.onMouseDown);
    window.removeEventListener("mouseup", this.onMouseUp);
    window.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("blur", this.onWindowBlur);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.resetInputState();
    this.hud?.dispose();
    this.hud = null;
    this.enemyManager?.dispose(this.scene);
    this.enemyManager = null;
    this.desertSky?.dispose();
    this.desertSky = null;
    this.clearBlockout();
    this.clearProps();
    if (this.stagedProps) disposeObjectRoot(this.stagedProps.root);
    this.stagedProps = null;
  }

  getGrounded(): boolean {
    return this.playerController.getGrounded();
  }

  getPlayerPosition(): { x: number; y: number; z: number } {
    const position = this.playerController.getPosition();
    return {
      x: position.x,
      y: position.y,
      z: position.z,
    };
  }

  getPlayerVelocity(): { x: number; y: number; z: number } {
    return this.playerController.getVelocity();
  }

  getUnblockedSpeedMps(): number {
    return this.playerController.getMovementBlocked() ? 0 : this.playerController.getHorizontalSpeedMps();
  }

  getPlayerCollisionState(): { hitX: boolean; hitY: boolean; hitZ: boolean; grounded: boolean } {
    return this.playerController.getLastCollisionState();
  }

  isPlayerWithinPlayableBounds(): boolean {
    return this.playerController.isWithinPlayableBounds();
  }

  getSpeedMps(): number {
    return this.playerController.getHorizontalSpeedMps();
  }

  getYawPitchDeg(): { yaw: number; pitch: number } {
    return {
      yaw: this.yaw * RAD_TO_DEG,
      pitch: this.pitch * RAD_TO_DEG,
    };
  }

  setWeaponDebugSnapshot(loaded: boolean, dot: number, angleDeg: number): void {
    this.weaponLoaded = loaded;
    this.weaponAlignDot = dot;
    this.weaponAlignAngleDeg = angleDeg;
  }

  getWeaponDebugSnapshot(): { loaded: boolean; dot: number; angleDeg: number } {
    return {
      loaded: this.weaponLoaded,
      dot: this.weaponAlignDot,
      angleDeg: this.weaponAlignAngleDeg,
    };
  }

  getAmmoSnapshot(): Ak47AmmoSnapshot {
    return this.weapon.getAmmoSnapshot();
  }

  /**
   * World light at the eye for the separately rendered viewmodel: sun, sky
   * fill and whether map geometry shades the player.
   */
  sampleViewModelLighting(out: ViewModelLighting): ViewModelLighting | null {
    const sun = this.sunLight;
    const hemi = this.hemiLight;
    if (!sun || !hemi) return null;
    out.sunDirection.copy(sun.position).sub(sun.target.position).normalize();
    out.sunColor.copy(sun.color);
    out.sunShadow = sun.castShadow ? sun.shadow : null;
    out.sunIntensity = sun.intensity;
    out.sunVisible = !(this.worldColliders
      && raycastFirstHit(this.worldColliders, this.camera.position, out.sunDirection, 150, this.sunProbeHit));
    out.skyColor.copy(hemi.color);
    out.groundColor.copy(hemi.groundColor);
    out.hemiIntensity = hemi.intensity;
    out.ambientColor.copy(this.ambientLight?.color ?? hemi.groundColor);
    out.ambientIntensity = this.ambientLight?.intensity ?? 0;
    out.environmentIntensity = this.scene.environment ? this.scene.environmentIntensity : 0;
    return out;
  }

  getPlayerHealth(): number {
    return this.playerHealth;
  }

  getOvershield(): number {
    return this.overshield;
  }

  restorePlayerHealth(amount: number, vampire = false): number {
    if (!Number.isFinite(amount) || amount <= 0 || this.isDead) return 0;
    if (vampire) this.overhealDrainRemainder = 0;
    const before = this.playerHealth;
    const limit = vampire ? this.gameplayTuning.buffs.vampireMaxHealth : this.gameplayTuning.player.economy.maxHealth;
    this.playerHealth = Math.max(before, Math.min(limit, before + amount));
    return this.playerHealth - before;
  }

  /** Expired Vampire health fades without counting as enemy damage or draining Iron Skin. */
  decayOverheal(dt: number): number {
    const before = this.playerHealth;
    const limit = this.gameplayTuning.player.economy.maxHealth;
    if (dt > 0 && before > limit) {
      // Keep damage and health integral. A fractional remainder in the HP
      // pool can otherwise leave a living player whose readout rounds to 0.
      const drain = this.overhealDrainRemainder + dt * this.gameplayTuning.buffs.overhealDecayPerS;
      const points = Math.floor(drain + 1e-9);
      this.overhealDrainRemainder = Math.max(0, drain - points);
      this.playerHealth = Math.max(limit, before - points);
    }
    return before - this.playerHealth;
  }

  clearOverheal(): void {
    this.overhealDrainRemainder = 0;
    this.playerHealth = Math.min(this.playerHealth, this.gameplayTuning.player.economy.maxHealth);
  }

  grantWeaponReserveAmmo(amount: number): number {
    return this.weapon.grantReserveAmmo(amount);
  }

  setInvulnerable(enabled: boolean): void {
    this.invulnerable = enabled;
  }

  setOvershield(amount: number): void {
    this.overshield = Math.max(0, amount);
  }

  getRushRemainingS(): number {
    return this.rushRemainingS;
  }

  setAdrenalineRush(active: boolean): void {
    this.adrenalineRush = active;
    if (!active) this.rushRemainingS = 0;
    const buffs = this.gameplayTuning.buffs;
    this.playerController.setSpeedMultiplier(this.rushRemainingS > 0
      ? buffs.rushKillMultiplier : active ? buffs.speedMultiplier : 1);
  }

  /** Install the selected kit before the first spawn or a full run reset. */
  setCombatKit({ weapon, squad }: CombatKit): void {
    this.weaponId = weapon;
    this.bloodlustRates = bloodlustRates(weapon, this.gameplayTuning.buffs);
    this.weapon.setWeapon(weapon);
    this.enemyManager?.setSquad(squad);
  }

  getBloodlustRpm(): number {
    return this.bloodlustRpm;
  }

  getBloodlustIntensity(): number {
    if (!this.bloodlustRpm) return 0;
    const buffs = this.gameplayTuning.buffs;
    const base = this.bloodlustRates.base;
    return .25 + .75 * (this.bloodlustRpm - base) / Math.max(1, buffs.rapidFireMaxRpm - base);
  }

  setBloodlust(active: boolean): void {
    const buffs = this.gameplayTuning.buffs;
    this.bloodlustRpm = active ? this.bloodlustRpm || this.bloodlustRates.base : 0;
    this.weapon.setFireIntervalS(active ? 60 / this.bloodlustRpm : 60 / WEAPONS[this.weaponId].rpm,
      1 - .6 * this.getBloodlustIntensity());
    this.weapon.setReloadSpeedMultiplier(active ? buffs.rapidReloadSpeedMultiplier : 1);
  }

  onCombatBuffKill(): void {
    const buffs = this.gameplayTuning.buffs;
    if (this.adrenalineRush) {
      this.rushRemainingS = buffs.rushKillDurationS;
      this.playerController.setSpeedMultiplier(buffs.rushKillMultiplier);
    }
    if (this.bloodlustRpm && this.bloodlustRpm < buffs.rapidFireMaxRpm) {
      this.bloodlustRpm = Math.min(buffs.rapidFireMaxRpm, this.bloodlustRpm + this.bloodlustRates.step);
      this.setBloodlust(true);
    }
  }

  setWeaponFireInterval(intervalS: number): void {
    this.weapon.setFireIntervalS(intervalS);
  }

  setWeaponFreeReloads(enabled: boolean): void {
    this.weapon.setFreeReloads(enabled, this.gameplayTuning.buffs.steadyFireS);
  }

  getSteadyFireProgress(): number {
    return this.weapon.getSteadyFireProgress();
  }

  private readonly sightScratch = createLineOfSightScratch();

  canSeeImpact(point: { x: number; y: number; z: number }): boolean {
    return !!this.worldColliders
      && hasLineOfSight(this.camera.position, 0, point, 0, this.worldColliders, [], this.sightScratch);
  }

  canSeePickup(center: Vector3, direction: Vector3, distance: number): boolean {
    return !this.enemyManager?.checkRaycastHit(this.camera.position, direction, distance).hit
      && this.canSeeImpact(center);
  }

  setBulletTime(active: boolean): void {
    this.bulletTime = active;
  }

  resolvePlayerShot(direction: Vector3, shot: Ak47ShotEvent, buffs: ShotBuffs) {
    return this.enemyManager?.resolvePlayerShot(this.camera, direction, shot, buffs);
  }

  eliminateAllEnemiesForDebug(): number {
    return this.enemyManager?.eliminateAllForDebug() ?? 0;
  }

  debugSetPlayerPose(position: { x: number; y: number; z: number }, yawRad?: number, pitchRad?: number): void {
    this.playerController.setSpawn(position.x, position.y, position.z);
    if (typeof yawRad === "number") {
      this.recoilRecovery.reset();
      this.viewPunch.reset();
      this.setLookAngles(yawRad, pitchRad ?? 0);
    }
    this.updateCameraFromPlayer();
    this.playerHealth = this.gameplayTuning.player.economy.waveStartHealth;
    this.secondsSincePlayerDamage = 0;
    this.isDead = false;
  }

  resetBotKnowledgeForDebug(): void {
    this.enemyManager?.resetKnowledgeForDebug();
  }

  suppressBotIntelForDebug(durationMs: number): void {
    this.enemyManager?.suppressPlayerIntelForDebug(durationMs);
  }

  setEnemyAudio(audio: WeaponAudio): void {
    this.enemyManager?.setAudio(audio, this.camera);
  }

  get enemyProjectiles() {
    return this.enemyManager?.projectiles;
  }

  getTrackedHead(): Readonly<Vector3> | null {
    return this.trackingHead ? this.aimTarget : null;
  }

  getAssaultStatus() {
    return this.enemyManager?.getAssaultStatus();
  }

  setAssaultCallCallback(cb: Parameters<EnemyManager["setAssaultCallCallback"]>[0]): void {
    this.enemyManager?.setAssaultCallCallback(cb);
  }

  setEnemySoundCallback(cb: NonNullable<EnemyManager["onEnemySound"]>): void {
    if (this.enemyManager) this.enemyManager.onEnemySound = cb;
  }

  setEnemyKillCallback(cb: EnemyKillCallback): void {
    this.enemyManager?.setKillCallback(cb);
  }

  setPlayerHitCallback(cb: (bearing: number, kind: "damage" | "shield" | "break" | "god") => void): void {
    const manager = this.enemyManager;
    if (!manager) return;
    manager.onPlayerHit = (bearing, damage) => {
      if (this.invulnerable) return cb(bearing, "god");
      if (this.unlimitedHealth) return;
      // Damage is committed after the whole squad ticks. Account for earlier
      // rounds in this frame so only the one that empties the shield breaks it.
      const charge = this.overshield - (manager.getPlayerHealthDelta() - damage);
      cb(bearing, charge <= 0 ? "damage" : damage >= charge ? "break" : "shield");
    };
  }

  setEnemyNewWaveCallback(cb: (wave: number) => void): void {
    this.enemyManager?.setNewWaveCallback((wave) => {
      if (this.gameplayTuning.player.economy.resetHealthEachWave) {
        // Wave healing must never discard earned Vampire health.
        this.playerHealth = Math.max(this.playerHealth, this.gameplayTuning.player.economy.waveStartHealth);
        this.secondsSincePlayerDamage = 0;
      }
      if (this.gameplayTuning.player.economy.resetOvershieldEachWave) {
        this.overshield = 0;
      }
      if (this.gameplayTuning.player.economy.resetAmmoEachWave) {
        this.weapon.reset(this.gameplayTuning.buffs.waveCarry.activeBuffs);
      }
      cb(wave);
    });
  }

  updateWaveTransition(deltaSeconds: number): boolean {
    // The simulation is frozen, but let the final victim hit the ground.
    this.enemyManager?.finishFalls(deltaSeconds * (this.bulletTime ? this.gameplayTuning.buffs.enemyTimeScale : 1));
    return this.enemyManager?.updateWaveTransition(deltaSeconds) ?? false;
  }

  skipWaveCountdown(): boolean {
    return this.enemyManager?.skipWaveCountdown() ?? false;
  }

  reportPlayerGunshot(): void {
    this.enemyManager?.reportPlayerGunshot(this.playerController.getPosition());
  }

  reportPlayerFootstep(speedMps: number, isCrouched = false): void {
    if (speedMps <= 0.4) return;
    this.enemyManager?.reportPlayerFootstep(
      this.playerController.getPosition(),
      speedMps,
      isCrouched,
    );
  }

  isPlayerCrouched(): boolean {
    return this.playerController.isCrouched();
  }

  getBotDebugSnapshot(): EnemyManagerDebugSnapshot | null {
    return this.enemyManager?.getDebugSnapshot() ?? null;
  }

  layoutEnemyNameplates(viewportHeight: number, overlapsHud?: OverlapsHud): void {
    this.enemyManager?.layoutNameplates(this.camera, viewportHeight, overlapsHud);
  }

  setEnemyNameplatesVisible(visible: boolean): void {
    this.enemyManager?.setNameplatesVisible(visible);
  }

  setEnemyVisualsVisible(visible: boolean): void {
    this.enemyManager?.setVisualsVisible(visible);
  }

  getWaveElapsedS(): number {
    return this.enemyManager?.getWaveElapsedS() ?? 0;
  }

  setLandingCallback(cb: (impactMps: number) => void): void {
    this.onLandingCallback = cb;
  }

  setWeaponCallbacks(cbs: {
    onReloadStart?: (durationSeconds: number, emptyReload: boolean) => void;
    /** `finishedEarly`: a fire press after the latch skipped the rest of the reload. */
    onReloadEnd?: (finishedEarly: boolean) => void;
    onReloadCancel?: () => void;
    onDryFire?: () => void;
  }): void {
    if (cbs.onReloadStart !== undefined) this.weapon.onReloadStart = cbs.onReloadStart;
    if (cbs.onReloadEnd !== undefined) this.weapon.onReloadEnd = cbs.onReloadEnd;
    if (cbs.onReloadCancel !== undefined) this.weapon.onReloadCancel = cbs.onReloadCancel;
    if (cbs.onDryFire !== undefined) this.weapon.onDryFire = cbs.onDryFire;
  }

  getAllEnemiesDead(): boolean {
    return this.enemyManager?.allDead() ?? false;
  }

  hasFirstShotAccuracy(): boolean {
    return this.weapon.hasFirstShotAccuracy();
  }

  getRemainingEnemies(): number {
    return this.enemyManager?.getRemainingCount() ?? 0;
  }

  getWaveNumber(): number {
    return this.enemyManager?.getWaveNumber() ?? 0;
  }

  /** Seconds remaining until next wave, or null if no countdown is active. */
  getWaveCountdownS(): number | null {
    return this.enemyManager?.getWaveCountdownS() ?? null;
  }

  getIsDead(): boolean {
    return this.isDead;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  applyAgentAction(action: AgentAction): void {
    this.course?.choosePursuit(action.pursuit === true);
    if (action.moveX !== undefined) {
      this.agentMoveX = action.moveX;
    }
    if (action.moveZ !== undefined) {
      this.agentMoveZ = action.moveZ;
    }
    if (action.lookYawDelta !== undefined) {
      this.agentLookYawDeltaDeg = this.clamp(
        this.agentLookYawDeltaDeg + action.lookYawDelta,
        -AGENT_LOOK_ACCUM_LIMIT_DEG,
        AGENT_LOOK_ACCUM_LIMIT_DEG,
      );
    }
    if (action.lookPitchDelta !== undefined) {
      this.agentLookPitchDeltaDeg = this.clamp(
        this.agentLookPitchDeltaDeg + action.lookPitchDelta,
        -AGENT_LOOK_ACCUM_LIMIT_DEG,
        AGENT_LOOK_ACCUM_LIMIT_DEG,
      );
    }
    if (action.jump === true) {
      this.agentJumpQueued = true;
    }
    if (action.reload === true) {
      this.agentReloadQueued = true;
    }
    if (action.fire !== undefined) {
      if (!action.fire) this.aimNeedsRelease = false;
      this.agentFireHeld = action.fire;
    }
    if (action.crouch !== undefined) {
      this.agentCrouchHeld = action.crouch;
    }
  }

  /** Select combat streams independently of the installed map and its collision geometry. */
  setAgentSeed(seed: number): void {
    if (this.controlMode !== "agent") throw new Error("Agent combat seeds require Agent Mode");
    this.rankedSeed = seed;
    this.enemyManager?.setAgentSeed(seed);
    this.weapon.setAgentSeed(seed);
    this.viewPunch.reseed(deriveSubSeed(seed, "view-punch"));
    this.damageShakeRng = new DeterministicRng(deriveSubSeed(seed, "damage-shake"));
  }

  updateHunt(): void {
    if (this.course) this.enemyManager?.setHuntZone(this.course.defendedZone.id);
  }

  private startCourse(spec: RuntimeBlockoutSpec): void {
    if (this.rankedSeed === null) return;
    this.course = new AgentCourse(spec, this.rankedSeed);
    this.spawnPoseCache = spiceStreetStart(spec);
    this.restorePlayerToSpawn();
  }

  restartRun(): void {
    this.overhealDrainRemainder = 0;
    this.manualLookS = 0;
    this.trackingHead = false;
    this.playerHealth = this.gameplayTuning.player.economy.waveStartHealth;
    this.secondsSincePlayerDamage = 0;
    this.overshield = 0;
    this.isDead = false;
    this.shakeX = 0; this.shakeXVel = 0;
    this.shakeY = 0; this.shakeYVel = 0;
    this.resetInputState();
    this.weapon.reset();
    this.setAdrenalineRush(false);
    this.setBloodlust(false);
    this.resetWeaponDebugState();
    this.recoilRecovery.reset();
    this.viewPunch.reset();

    if (this.blockoutSpec) {
      if (!this.worldColliders || !this.enemyManager) buildNow(this.rebuildWorld());
      if (this.rankedSeed === null) {
        this.spawnPoseCache = this.selectSpawnPose(this.blockoutSpec, this.spawn);
        this.restorePlayerToSpawn();
      }
      this.spawnEnemies();
    } else this.updateCameraFromPlayer();
  }

  private setupLighting(): void {
    // One continuous light field across the map. Keep the playable court
    // clear, then separate the distant skyline with pale, low-density haze.
    const FOG_COLOR = 0xF0D9BD;
    const FOG_NEAR_M = 22;
    const FOG_FAR_M = 252;
    // Cool skylight over warm reflected stone keeps shaded openings readable.
    // The street visibility bake modulates indirect diffuse below overhangs.
    const AMBIENT_COLOR = 0xFFD29C;
    const AMBIENT_INTENSITY = 0.12;
    const HEMI_SKY = 0xDBE8FA;
    const HEMI_GROUND = 0xD9A36C;
    const HEMI_INTENSITY = 0.72;
    const SUN_COLOR = 0xFFD39F;
    const SUN_INTENSITY = 4.5;
    // Rake the hall and let a shaft of direct sun through the Spice Street
    // opening to the water. The old southwest angle shaded the entire basin.
    const SUN_POS: [number, number, number] = [49, 65, -32];
    const SUN_TARGET: [number, number, number] = [25, 0, 41];
    const SHADOW_MAP_SIZE = 4096;
    // Bias is NOT the lever for the wall-detail shadow problem. Tested at 0.06
    // and 0.004 while wall detail had receiveShadow=false (pixel-identical, as
    // expected — those surfaces never sampled the map), and again at 0.05 with
    // receipt enabled: the blanketed west frontage stayed at 71 against a
    // target of 148, unmoved. The planes are not self-shadowing; they are
    // genuinely resolving as occluded.
    const SHADOW_BIAS = -0.00008;
    const SHADOW_NORMAL_BIAS = 0.012;
    const SHADOW_FALLBACK_BOUNDS = 58; // replaced by the authored light-space fit after map load
    const SHADOW_RADIUS = 1;           // API default; Three's PCF-soft path ignores this value

    this.scene.fog = new Fog(FOG_COLOR, FOG_NEAR_M, FOG_FAR_M);

    const ambient = new AmbientLight(AMBIENT_COLOR, AMBIENT_INTENSITY);
    const hemi = new HemisphereLight(HEMI_SKY, HEMI_GROUND, HEMI_INTENSITY);
    hemi.position.set(0, 50, 0);
    this.ambientLight = ambient;
    this.hemiLight = hemi;

    const sun = new DirectionalLight(SUN_COLOR, SUN_INTENSITY);
    sun.position.set(...SUN_POS);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 200;
    sun.shadow.camera.left = -SHADOW_FALLBACK_BOUNDS;
    sun.shadow.camera.right = SHADOW_FALLBACK_BOUNDS;
    sun.shadow.camera.top = SHADOW_FALLBACK_BOUNDS;
    sun.shadow.camera.bottom = -SHADOW_FALLBACK_BOUNDS;
    sun.shadow.bias = SHADOW_BIAS;
    sun.shadow.normalBias = SHADOW_NORMAL_BIAS;
    sun.shadow.radius = SHADOW_RADIUS;
    sun.target.position.set(...SUN_TARGET);
    this.sunLight = sun;

    this.scene.add(ambient, hemi, sun, sun.target);

    // Live procedural desert skydome (scaled within camera.far, follows camera each frame)
    this.scene.background = null; // skydome IS the background; clearColor serves as fallback
    this.desertSky = installDesertSky({
      scene: this.scene,
      camera: this.camera,
      sunLight: sun,
      preset: "late-afternoon",
    });
    this.scene.environment = this.createEnvironmentMap?.(this.scene, this.camera.position) ?? null;
    this.scene.environmentIntensity = SCENE_ENVIRONMENT_INTENSITY;
  }

  private applyMapLightingBounds(spec: RuntimeBlockoutSpec): void {
    const sun = this.sunLight;
    if (!sun) return;
    const center = spec.mapCenter ?? {
      x: spec.playable_boundary.x + spec.playable_boundary.w * 0.5,
      y: spec.playable_boundary.y + spec.playable_boundary.h * 0.5,
    };
    const traversalElevationsM = (spec.traversalSurfaces ?? []).flatMap((surface) => (
      surface.kind === "flat"
        ? [surface.elevationM]
        : [surface.startElevationM, surface.endElevationM]
    ));
    const maxReachableElevationM = Math.max(spec.defaults.floor_height, ...traversalElevationsM);
    const minReachableElevationM = Math.min(spec.defaults.floor_height, ...traversalElevationsM);
    const maxCasterElevationM = Math.max(
      spec.defaults.ceiling_height,
      maxReachableElevationM,
      ...(spec.architecturePlacements ?? []).map((placement) => (
        placement.center.z
        + placement.sizeM.height * 0.5
        + (placement.kind === "massing" ? placement.roof.parapetHeightM : 0)
      )),
    );
    const minCasterElevationM = Math.min(
      minReachableElevationM,
      ...(spec.architecturePlacements ?? []).map((placement) => (
        placement.center.z - placement.sizeM.height * 0.5
      )),
    );

    sun.target.position.set(center.x, maxReachableElevationM * 0.35, center.y);

    // Fit the orthographic shadow camera in light space. The old square bounds
    // spent half the 2048 map's vertical resolution on empty sky and clipped the
    // far edge at 200 m. Authored massing is included so parapets and return walls
    // cannot disappear from the map merely because they sit outside the route box.
    const shadowPoints: Vector3[] = [];
    const boundary = spec.playable_boundary;
    for (const x of [boundary.x, boundary.x + boundary.w]) {
      for (const z of [boundary.y, boundary.y + boundary.h]) {
        shadowPoints.push(
          new Vector3(x, minCasterElevationM, z),
          new Vector3(x, maxCasterElevationM, z),
        );
      }
    }
    for (const placement of spec.architecturePlacements ?? []) {
      const yawRad = placement.yawDeg * DEG_TO_RAD;
      const cosYaw = Math.cos(yawRad);
      const sinYaw = Math.sin(yawRad);
      for (const widthSign of [-1, 1]) {
        for (const depthSign of [-1, 1]) {
          const localX = widthSign * placement.sizeM.width * 0.5;
          const localZ = depthSign * placement.sizeM.depth * 0.5;
          const worldX = placement.center.x + localX * cosYaw - localZ * sinYaw;
          const worldZ = placement.center.y + localX * sinYaw + localZ * cosYaw;
          shadowPoints.push(
            new Vector3(worldX, placement.center.z - placement.sizeM.height * 0.5, worldZ),
            new Vector3(
              worldX,
              placement.center.z + placement.sizeM.height * 0.5
                + (placement.kind === "massing" ? placement.roof.parapetHeightM : 0),
              worldZ,
            ),
          );
        }
      }
    }

    const lightForward = sun.target.position.clone().sub(sun.position).normalize();
    const lightRight = lightForward.clone().cross(new Vector3(0, 1, 0));
    if (lightRight.lengthSq() < 1e-8) lightRight.set(1, 0, 0);
    lightRight.normalize();
    const lightUp = lightRight.clone().cross(lightForward).normalize();
    let minLightX = Number.POSITIVE_INFINITY;
    let maxLightX = Number.NEGATIVE_INFINITY;
    let minLightY = Number.POSITIVE_INFINITY;
    let maxLightY = Number.NEGATIVE_INFINITY;
    let minLightDepth = Number.POSITIVE_INFINITY;
    let maxLightDepth = Number.NEGATIVE_INFINITY;
    const fromTarget = new Vector3();
    const fromSun = new Vector3();
    for (const point of shadowPoints) {
      fromTarget.copy(point).sub(sun.target.position);
      fromSun.copy(point).sub(sun.position);
      const lightX = fromTarget.dot(lightRight);
      const lightY = fromTarget.dot(lightUp);
      const lightDepth = fromSun.dot(lightForward);
      minLightX = Math.min(minLightX, lightX);
      maxLightX = Math.max(maxLightX, lightX);
      minLightY = Math.min(minLightY, lightY);
      maxLightY = Math.max(maxLightY, lightY);
      minLightDepth = Math.min(minLightDepth, lightDepth);
      maxLightDepth = Math.max(maxLightDepth, lightDepth);
    }

    const SHADOW_XY_PADDING_M = 2;
    const SHADOW_DEPTH_PADDING_M = 6;
    sun.shadow.camera.left = minLightX - SHADOW_XY_PADDING_M;
    sun.shadow.camera.right = maxLightX + SHADOW_XY_PADDING_M;
    sun.shadow.camera.bottom = minLightY - SHADOW_XY_PADDING_M;
    sun.shadow.camera.top = maxLightY + SHADOW_XY_PADDING_M;
    sun.shadow.camera.near = Math.max(0.5, minLightDepth - SHADOW_DEPTH_PADDING_M);
    sun.shadow.camera.far = Math.max(
      sun.shadow.camera.near + 1,
      maxLightDepth + SHADOW_DEPTH_PADDING_M,
    );
    sun.shadow.camera.updateProjectionMatrix();
  }

  private setupInitialView(): void {
    this.camera.fov = DEFAULT_FOV;
    this.camera.position.set(0, PLAYER_EYE_HEIGHT_M, 8);
    this.camera.lookAt(0, PLAYER_EYE_HEIGHT_M, 0);
    this.camera.updateProjectionMatrix();
    this.syncAnglesFromCamera();
  }

  private canAcceptGameplayInput(): boolean {
    if (this.freezeInput) {
      return false;
    }
    if (this.controlMode === "human") {
      return this.pointerLocked || this.mobileActive;
    }
    return true;
  }

  private buildTickIntent(): void {
    resetTickIntent(this.tickIntent);

    if (this.controlMode === "human") {
      if (this.mobileActive) {
        this.buildMobileIntent();
      } else {
        this.buildHumanIntent();
      }
      // Down and up can both arrive between two frames. Sample that tap once
      // only if it can fire now. Held fire still owns reload and burst timing.
      if (this.humanFirePressed) this.aimNeedsRelease = false;
      if (this.humanFirePressed && !this.tickIntent.fire && !this.tickIntent.reload && this.weapon.canFireTap()) {
        this.tickIntent.fire = true;
      }
      this.humanFirePressed = false;
    } else {
      this.buildAgentIntent();
    }

    if (!this.canAcceptGameplayInput()) {
      this.tickIntent.moveX = 0;
      this.tickIntent.moveZ = 0;
      this.tickIntent.lookYawDelta = 0;
      this.tickIntent.lookPitchDelta = 0;
      this.tickIntent.jump = false;
      this.tickIntent.fire = false;
      this.tickIntent.reload = false;
    }
  }

  private buildHumanIntent(): void {
    this.tickIntent.moveZ = (this.pressedKeys.has("KeyW") ? 1 : 0) + (this.pressedKeys.has("KeyS") ? -1 : 0);
    this.tickIntent.moveX = (this.pressedKeys.has("KeyD") ? 1 : 0) + (this.pressedKeys.has("KeyA") ? -1 : 0);
    this.tickIntent.crouch = this.pressedKeys.has("ShiftLeft") || this.pressedKeys.has("ShiftRight");
    this.tickIntent.jump = this.humanJumpQueued;
    this.tickIntent.fire = this.humanFireHeld;
    this.tickIntent.reload = this.humanReloadQueued;
    this.tickIntent.lookYawDelta = this.humanLookDeltaX * LOOK_SENSITIVITY * RAD_TO_DEG;
    this.tickIntent.lookPitchDelta = -this.humanLookDeltaY * LOOK_SENSITIVITY * RAD_TO_DEG;

    this.humanJumpQueued = false;
    this.humanReloadQueued = false;
    this.humanLookDeltaX = 0;
    this.humanLookDeltaY = 0;
  }

  private buildMobileIntent(): void {
    this.tickIntent.moveX = Math.max(-1, Math.min(1, this.mobileMoveX));
    this.tickIntent.moveZ = Math.max(-1, Math.min(1, this.mobileMoveZ));
    this.tickIntent.crouch = this.mobileCrouchHeld;
    this.tickIntent.jump = this.mobileJumpQueued;
    this.tickIntent.fire = this.mobileFireHeld;
    this.tickIntent.reload = this.mobileReloadQueued;
    this.tickIntent.lookYawDelta = this.mobileLookDeltaX
      * this.gameplayTuning.touch.lookSensitivityDegPerPixel;
    this.tickIntent.lookPitchDelta = -this.mobileLookDeltaY
      * this.gameplayTuning.touch.lookSensitivityDegPerPixel;

    this.mobileJumpQueued = false;
    this.mobileReloadQueued = false;
    this.mobileLookDeltaX = 0;
    this.mobileLookDeltaY = 0;
  }

  private buildAgentIntent(): void {
    this.tickIntent.moveX = this.agentMoveX;
    this.tickIntent.moveZ = this.agentMoveZ;
    this.tickIntent.lookYawDelta = this.agentLookYawDeltaDeg;
    this.tickIntent.lookPitchDelta = this.agentLookPitchDeltaDeg;
    this.tickIntent.jump = this.agentJumpQueued;
    this.tickIntent.fire = this.agentFireHeld;
    this.tickIntent.reload = this.agentReloadQueued;
    this.tickIntent.crouch = this.agentCrouchHeld;

    this.agentLookYawDeltaDeg = 0;
    this.agentLookPitchDeltaDeg = 0;
    this.agentJumpQueued = false;
    this.agentReloadQueued = false;
  }

  private readonly aimBeforeShot = (forward: Vector3) => {
    const aim = this.trackHead(0);
    if (aim === "head") this.camera.getWorldDirection(forward);
    return aim;
  };

  /** Zero here means a round is due. Only the weapon can request instant alignment. */
  private trackHead(sweepSeconds: number): "head" | "pickup" | null {
    this.trackingHead = false;
    if (this.aimNeedsRelease || this.lockedCameraPose || !this.canAcceptGameplayInput()) return null;
    const mode = this.aimbot?.();
    if (!mode) return null;
    if (mode === "pickup") return "pickup";
    if (sweepSeconds > 0 && this.manualLookS > 0 && !this.tickIntent.fire) return null;
    if (!this.enemyManager?.findAimbotTarget(this.camera, this.aimTarget)) return null;

    const x = this.aimTarget.x - this.camera.position.x;
    const y = this.aimTarget.y - this.camera.position.y;
    const z = this.aimTarget.z - this.camera.position.z;
    const yaw = Math.atan2(-x, -z) - this.yaw;
    const yawDelta = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    const pitchDelta = Math.atan2(y, Math.hypot(x, z)) - this.pitch;
    const angle = Math.hypot(yawDelta, pitchDelta);
    // Sweep large gaps quickly and finish small tracking corrections in one frame.
    const step = (240 * DEG_TO_RAD + 10 * angle) * sweepSeconds;
    const fraction = mode === "sweep" && step > 0 && angle > step ? step / angle : 1;
    this.setLookAngles(this.yaw + yawDelta * fraction, this.pitch + pitchDelta * fraction);
    this.recoilRecovery.reset();
    this.viewPunch.reset();
    this.trackingHead = true;
    return "head";
  }

  private applyLookIntent(): void {
    if (!this.canAcceptGameplayInput()) return;
    if (this.tickIntent.lookYawDelta === 0 && this.tickIntent.lookPitchDelta === 0) return;
    this.manualLookS = .12;

    // Agent API uses degrees-per-tick: +yaw turns right, +pitch turns up.
    const nextYaw = this.yaw - this.tickIntent.lookYawDelta * DEG_TO_RAD;
    const nextPitch = this.pitch + this.tickIntent.lookPitchDelta * DEG_TO_RAD;
    const yawBefore = this.yaw;
    const pitchBefore = this.pitch;
    this.setLookAngles(nextYaw, nextPitch);
    // Pulling against the spray cancels that much pending recovery, measured
    // after the pitch clamp so input lost to the clamp cancels nothing.
    this.recoilRecovery.consumeLookInput(this.pitch - pitchBefore, this.yaw - yawBefore);
  }

  private updateInputState(): void {
    if (!this.canAcceptGameplayInput()) {
      this.resetFrameInput();
      return;
    }

    this.frameInput.forward = this.tickIntent.moveZ;
    this.frameInput.right = this.tickIntent.moveX;
    this.frameInput.crouchHeld = this.tickIntent.crouch;
    this.frameInput.jumpPressed = this.tickIntent.jump;
  }

  private resetInputState(): void {
    this.pressedKeys.clear();
    this.aimNeedsRelease = false;
    this.humanJumpQueued = false;
    this.humanReloadQueued = false;
    this.humanFireHeld = false;
    this.humanFirePressed = false;
    this.humanLookDeltaX = 0;
    this.humanLookDeltaY = 0;
    this.agentMoveX = 0;
    this.agentMoveZ = 0;
    this.agentLookYawDeltaDeg = 0;
    this.agentLookPitchDeltaDeg = 0;
    this.agentJumpQueued = false;
    this.agentReloadQueued = false;
    this.agentFireHeld = false;
    this.agentCrouchHeld = false;
    this.weapon.cancelTrigger();
    resetTickIntent(this.tickIntent);
    this.resetFrameInput();
  }

  private resetFrameInput(): void {
    this.frameInput.forward = 0;
    this.frameInput.right = 0;
    this.frameInput.crouchHeld = false;
    this.frameInput.jumpPressed = false;
  }

  private updateCameraFromPlayer(): void {
    const position = this.playerController.getPosition();
    this.camera.position.set(position.x, position.y + this.playerController.getViewHeight(), position.z);
    this.applyAnglesToCamera();
  }

  private applyLockedCameraPose(): void {
    const pose = this.lockedCameraPose;
    if (!pose) return;

    this.camera.fov = pose.fovDeg;
    this.camera.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
    this.camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
    this.camera.updateProjectionMatrix();
    this.syncAnglesFromCamera();
  }

  private setLookAngles(nextYaw: number, nextPitch: number): void {
    this.yaw = nextYaw;
    this.pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, nextPitch));
    this.applyAnglesToCamera();
  }

  private syncAnglesFromCamera(): void {
    this.camera.getWorldDirection(this.lookDirection);
    this.pitch = Math.asin(this.lookDirection.y);
    this.yaw = Math.atan2(-this.lookDirection.x, -this.lookDirection.z);
    this.applyAnglesToCamera();
  }

  private applyAnglesToCamera(): void {
    this.camera.rotation.x = this.pitch;
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.z = 0;
  }

  private clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
  }

  private selectSpawnPose(spec: RuntimeBlockoutSpec, spawn: RuntimeSpawnId): SpawnPose {
    const authoredPlayerSpawns = (spec.authoredSpawns ?? []).filter((candidate) => candidate.kind === "player");
    const authored = authoredPlayerSpawns.find((candidate) => (
      candidate.id.toUpperCase().includes(`SPAWN_${spawn}`)
      || candidate.zoneId.toUpperCase().includes(`SPAWN_${spawn}`)
    )) ?? authoredPlayerSpawns[spawn === "B" ? 1 : 0];
    if (authored) {
      const surface = (spec.traversalSurfaces ?? []).find((candidate) => candidate.id === authored.surfaceId);
      let elevationM = spec.defaults.floor_height;
      if (surface?.kind === "flat") {
        elevationM = surface.elevationM;
      } else if (surface?.kind === "ramp") {
        const axisStart = surface.axis === "x" ? surface.rect.x : surface.rect.y;
        const axisLength = surface.axis === "x" ? surface.rect.w : surface.rect.h;
        const axisCoord = surface.axis === "x" ? authored.x : authored.y;
        const t = Math.max(0, Math.min(1, (axisCoord - axisStart) / Math.max(axisLength, 1e-6)));
        elevationM = surface.startElevationM + (surface.endElevationM - surface.startElevationM) * t;
      }
      return {
        x: authored.x,
        y: elevationM,
        z: authored.y,
        yawRad: designYawDegToWorldYawRad(authored.yawDeg),
        zoneId: authored.zoneId,
      };
    }

    const spawnZones = spec.zones.filter((zone) => zone.type === "spawn_plaza");
    const byId = spawn === "B" ? "SPAWN_B" : "SPAWN_A";
    const selected =
      spawnZones.find((zone) => zone.id.includes(byId)) ??
      spawnZones[0];

    if (selected) {
      return {
        x: selected.rect.x + selected.rect.w * 0.5,
        y: spec.defaults.floor_height,
        z: selected.rect.y + selected.rect.h * 0.5,
        yawRad: spawn === "B" ? 0 : Math.PI,
        zoneId: selected.id,
      };
    }

    return {
      x: spec.playable_boundary.x + spec.playable_boundary.w * 0.5,
      y: spec.defaults.floor_height,
      z: spec.playable_boundary.y + spec.playable_boundary.h * 0.5,
      yawRad: spawn === "B" ? 0 : Math.PI,
      zoneId: null,
    };
  }

  private *rebuildWorld(pending?: MapPreparation): BuildSteps<void> {
    const blockoutSpec = this.blockoutSpec;
    const materials = this.materials;
    if (!blockoutSpec || !materials) {
      return;
    }
    const runtimeSeed = resolveRuntimeSeed(this.mapId, this.seedOverride);

    this.clearBlockout();
    this.clearProps();

    const builtBlockout = yield* buildBlockoutSteps(blockoutSpec, {
      seed: runtimeSeed,
      floorMode: materials.resolvedFloorMode,
      wallMode: materials.resolvedWallMode,
      floorQuality: materials.floorQuality,
      floorMaterials: materials.floorMaterials,
      wallMaterials: materials.wallMaterials,
      anchors: this.anchorsSpec,
      sunOffset: this.sunLight?.position.clone().sub(this.sunLight.target.position),
      breezeTime: this.breezeTime,
      facadeModels: materials.facadeModels,
    });
    this.wallDetailStats = builtBlockout.wallDetailStats;
    this.blockoutRoot = builtBlockout.root;
    applyStaticMaterialRenderBudget(builtBlockout.root);
    this.scene.add(builtBlockout.root);
    pending?.onBlockout?.(builtBlockout.root);
    yield;

    this.propColliders = [];
    this.renderedAnchorIds = [];
    this.renderedPropPlacements = [];
    this.propStats = {
      seed: runtimeSeed,
      candidatesTotal: 0,
      collidersPlaced: 0,
      rejectedClearZone: 0,
      rejectedBounds: 0,
      rejectedGapRule: 0,
    };

    if (this.anchorsSpec) {
      const builtProps = this.stagedProps ?? (yield* buildPropsSteps({
        desktopFinishes: this.desktopFinishes,
        mapId: this.mapId,
        blockout: blockoutSpec,
        anchors: this.anchorsSpec,
        seedOverride: this.seedOverride,
        propModels: materials.propModels,
      }));
      this.stagedProps = null;
      this.propsRoot = builtProps.root;
      applyStaticMaterialRenderBudget(builtProps.root);
      this.propColliders = builtProps.colliders;
      this.propStats = builtProps.stats;
      this.renderedAnchorIds = builtProps.renderedAnchorIds;
      this.renderedPropPlacements = builtProps.renderedPlacements;
      this.scene.add(builtProps.root);
      if (this.scene.environment) {
        applyKitEnvironmentResponse(builtProps.root, this.scene.environment);
      }
    }
    if (this.scene.environment) {
      applyKitEnvironmentResponse(builtBlockout.root, this.scene.environment);
    }
    // Independently authored sections, roofs, walls and props share some faces;
    // clip the hidden duplicates so coincident surfaces cannot z-fight.
    yield;
    const roots = this.propsRoot ? [builtBlockout.root, this.propsRoot] : [builtBlockout.root];
    yield* resolveCoplanarSurfacesSteps(roots, pending?.coplanar.plan);
    this.wallFootVisibility = yield* buildWallFootVisibility(builtBlockout.root, this.propsRoot);

    yield;
    const colliders = [...builtBlockout.colliders, ...this.propColliders].sort((a, b) => a.id.localeCompare(b.id));
    this.installColliders(blockoutSpec, this.anchorsSpec, colliders);
  }

  /** Server replay supplies the same static collision set without staging a visual world. */
  installColliders(
    blockoutSpec: RuntimeBlockoutSpec,
    anchors: RuntimeAnchorsSpec | null,
    colliders: RuntimeColliderAabb[],
  ): void {
    this.blockoutSpec = blockoutSpec;
    this.anchorsSpec = anchors;
    this.runtimeColliders = colliders;
    this.worldColliders = new WorldColliders(
      colliders,
      blockoutSpec.playable_boundary,
      blockoutSpec.traversalSurfaces ?? [],
    );
    this.playerController.setWorld(this.worldColliders);
    const spawnPose = this.selectSpawnPose(blockoutSpec, this.spawn);
    this.spawnPoseCache = spawnPose;
    this.playerController.setSpawn(spawnPose.x, spawnPose.y, spawnPose.z);
    this.recoilRecovery.reset();
    this.viewPunch.reset();
    this.setLookAngles(spawnPose.yawRad, 0);
  }

  /** The enemy template gates only spawning. Static world construction can
   * finish before its download or retry. */
  spawnEnemies(): void {
    const blockoutSpec = this.blockoutSpec;
    if (blockoutSpec) this.startCourse(blockoutSpec);
    const spawnPose = this.spawnPoseCache;
    if (!this.worldColliders || !blockoutSpec || !spawnPose) throw new Error("Cannot spawn before map assembly");
    this.enemyManager?.resetForRun(this.scene);
    this.enemyManager?.setTacticalContext(blockoutSpec, this.anchorsSpec ?? null);
    this.enemyManager?.spawn(this.worldColliders, {
      mode: "initial",
      playerPos: {
        x: spawnPose.x,
        y: spawnPose.y,
        z: spawnPose.z,
      },
      ...(!this.course ? { playerSpawnId: this.spawn } : {}),
    });
    this.updateHunt();
    if (!this.freezeInput) {
      this.updateCameraFromPlayer();
    }
  }

  private restorePlayerToSpawn(): boolean {
    if (!this.blockoutSpec) return false;
    const pose = this.spawnPoseCache ?? this.selectSpawnPose(this.blockoutSpec, this.spawn);
    this.spawnPoseCache = pose;
    this.playerController.setSpawn(
      pose.x,
      pose.y,
      pose.z,
    );
    this.recoilRecovery.reset();
    this.viewPunch.reset();
    this.setLookAngles(pose.yawRad, 0);
    this.updateCameraFromPlayer();
    return true;
  }

  private resetWeaponDebugState(): void {
    this.weaponShotsFiredLastFrame = 0;
    this.weaponShotIndex = 0;
    this.weaponSpreadDeg = 0;
    this.weaponBloomDeg = 0;
    this.weaponLastShotRecoilPitchDeg = 0;
    this.weaponLastShotRecoilYawDeg = 0;
  }

  private clearBlockout(): void {
    if (this.blockoutRoot) {
      this.scene.remove(this.blockoutRoot);
      disposeObjectRoot(this.blockoutRoot);
      this.blockoutRoot = null;
    }
    this.worldColliders = null;
    this.runtimeColliders = [];
  }

  private clearProps(): void {
    this.wallFootVisibility = null;
    if (this.propsRoot) {
      this.scene.remove(this.propsRoot);
      disposeObjectRoot(this.propsRoot);
      this.propsRoot = null;
    }
    this.propColliders = [];
    this.worldColliders = null;
    this.runtimeColliders = [];
  }
}
