import { KitRotation, ORIGINAL_KIT, describeKit, kitFromId } from "./combat/CombatKit";
import { ASSAULT_DURATION_S, getHitDirection, type HitDirection } from "../../../shared/agentAssault";
import { PointLight, Vector3 } from "three";
import { RUNTIME_TEXT_API_VERSION } from "../shared/runtimeTextApi";
import { Game } from "./game/Game";
import { advanceCourse, applyCombatBuff, killRecovery, resolveCombatShot } from "./game/agentCombat";
import { yieldForInput } from "./map/world/sceneBuild";
import { loadCoplanarPlan } from "./map/world/loadCoplanarPlan";
import { LocalRunStats } from "./game/LocalRunStats";
import { PlayerGait } from "./game/PlayerGait";
import { createViewModelLighting } from "./weapons/viewModelLighting";
import { IncomingRoundFx } from "./buffs/IncomingRoundFx";
import { BuffImpactFx } from "./buffs/BuffImpactFx";
import { BuffTransfer } from "./buffs/BuffTransfer";
import { PerfHud } from "./debug/PerfHud";
import { preloadEnemyVisualAssets, setEnemyVisualModelStreamingEnabled, withRaiderFadeWarmup } from "./enemies/EnemyVisual";
import { isMovementGesture, PointerLockController } from "./input/PointerLock";
import { loadMap } from "./map/spec/loadMap";
import { resolveShot } from "./map/spec/shots";
import { Renderer } from "./render/Renderer";
import { withinDesktopSampleBudget } from "./render/DynamicResolution";
import { createGraphicsContext, headlessGraphics } from "./render/graphicsContext";
import { warmupRuntimeAssets } from "./warmup";
import { GRAPHICS_FAILED, GRAPHICS_LOST, LaunchError } from "./bootstrap/launchError";
import { AGENT_PROFILE, OVERTIME_TARGET, SPRINT_SECONDS } from "../../../shared/agentRanked";
import type { AgentSession } from "../agent/session";
import { screenCell } from "../agent/sight";
import { controllerView } from "../agent/observation";
import { SceneView } from "../agent/sceneView";
import { AgentClock } from "./bootstrap/AgentClock";
import { waitForStartup, waitForWarmupBeforeDeadline } from "./bootstrap/warmupDeadline";
import {
  collectSceneTextures,
  prepareModelTextures,
  uploadTexturesInBatches,
  waitForPendingAssetLoads,
  verifyFirstDraw,
} from "./render/sceneReadiness";
import {
  QaAssetReadinessTracker,
  createQaAssetPlan,
  preloadQaDirectTextures,
  resolveQaAssetProfile,
  resolveQaAssetTimeoutMs,
} from "./qa/assetReadiness";
import { createShotEnclosureSampler, WeaponAudio } from "./audio/WeaponAudio";
import { footingAt } from "./audio/worldSounds";
import { AmmoHud } from "./ui/AmmoHud";
import { HealthHud } from "./ui/HealthHud";
import { DeathScreen, type ScoreOutcome } from "./ui/DeathScreen";
import { humanMuted, setHumanMuted } from "../shared/humanSound";
import { HitVignette } from "./ui/HitVignette";
import { GodShield } from "./ui/GodShield";
import { KillFeed } from "./ui/KillFeed";
import { HitMarker } from "./ui/HitMarker";
import { ScoreHud } from "./ui/ScoreHud";
import { AgentProgressHud } from "./ui/AgentProgressHud";
import "./ui/combatHud.css";
import { RoundEndScreen } from "./ui/RoundEndScreen";
import { TimerHud } from "./ui/TimerHud";
import { DamageNumbers, type DamageNumberHit } from "./ui/DamageNumbers";
import { PauseMenu } from "./ui/PauseMenu";
import { FadeOverlay } from "./ui/FadeOverlay";
import { HeadshotBanner } from "./ui/HeadshotBanner";
import { CountdownHud } from "./ui/CountdownHud";
import { allowsPlayMetrics } from "./bootstrap/playPerformance";
import { parseRuntimeUrlParams, resolveDesktopMaxPixelRatio, resolveDynamicResolution } from "./utils/UrlParams";
import { normalizeAgentAction, type AgentAction } from "./input/AgentAction";
import { isMobileDevice } from "./input/MobileDetect";
import { TouchInputManager } from "./input/TouchInputManager";
import { MobileTouchHud } from "./ui/MobileTouchHud";
import { MobileFullscreenHint } from "./ui/MobileFullscreenHint";
import { BulletHoleManager } from "./effects/BulletHoleManager";
import { BuffManager } from "./buffs/BuffManager";
import { BUFF_TYPES, type BuffType } from "./buffs/BuffTypes";
import { BuffTextHud } from "./ui/BuffTextHud";
import { VampireSiphon } from "./ui/VampireSiphon";
import { BuffVignette } from "./ui/BuffVignette";
import { getGameplayTuning } from "./tuning/gameplayTuning";
import {
  isAutomatedClient,
  isLocalhostHostname,
  isInternalDebugSurface as resolveInternalDebugSurface,
} from "../shared/hostEnvironment";
import {
  getSharedChampionSnapshot,
  loadSharedChampion,
  requestSharedChampionCheckpoint,
  startSharedChampionRunSession,
  submitSharedChampionRunSession,
  type SharedChampionRunSession,
} from "../shared/sharedChampionClient";
import {
  SharedChampionRunLifecycle,
  createSharedChampionRunSummary,
  type SharedChampionRunCompletion,
} from "../shared/sharedChampionRunLifecycle";
import {
  deriveSharedChampionBoardKey,
  getWaveEnemyCount,
  type SharedChampionRunSummary,
  type SharedChampionSnapshot,
} from "../../../shared/highScore";
import { resolveGameplayProfileIdentity } from "../../../shared/gameplayProfile";
import {
  PUBLIC_AGENT_API_VERSION,
  PUBLIC_AGENT_CONTRACT,
} from "../../../shared/publicAgentContract";

import {
  applyOverviewRenderLod,
  collectScenePerfSnapshot,
  collectVisibleAssetTelemetry,
  type ScenePerfSnapshot,
} from "./bootstrap/sceneTelemetry";
import { findCurrentZone, collectLandmarkState, collectVisibleAnchorIds } from "./bootstrap/mapTelemetry";
import { getAppRoot, createRuntimeRoot, createOverlay, createCrosshair, configureMobileHud } from "./bootstrap/hud";
import {
  shouldReplaceSharedChampion,
  makeScoreStorageKey,
  normalizeScoreValue,
  readBestScore,
  readBestHolder,
  writeBestScore,
} from "./bootstrap/scoreStorage";
import { loadRuntimeMaterials } from "./bootstrap/assetLoading";
import type {
  RevealPhase,
  PublicAgentFeedbackEvent,
  PublicAgentFeedbackEventInput,
  RuntimeTextState,
  PublicAgentRunSummary,
  PublicAgentObserveState,
  RuntimeHandle,
  RuntimeBootstrapOptions,
} from "./bootstrap/runtimeState";
export type { RuntimeTextState, RuntimeHandle } from "./bootstrap/runtimeState";

type ViewModelInstance = import("./weapons/Ak47AnimatedViewModel").WeaponViewModel;

const OVERVIEW_VIEWMODEL_DISABLE_HEIGHT_M = 10;
const PERF_SCENE_SAMPLE_INTERVAL_MS = 300;
const PERF_CPU_FRAME_SAMPLE_LIMIT = 120;
const POINTER_LOCK_BANNER_GRACE_MS = 2600;
const AGENT_VISIBLE_RENDER_INTERVAL_MS = 1000 / 60;
const AGENT_WAKE_INTERVAL_MS = 125;
/** Frames that may throw back-to-back before the loop stops trying. */
const MAX_CONSECUTIVE_FRAME_ERRORS = 10;
const TEXTURE_STABLE_WINDOW_MS = 500;
const MAP_ASSET_SETTLE_TIMEOUT_MS = 10_000;
const MAP_SCENE_COMPILE_TIMEOUT_MS = 10_000;
// Software GPU work can remain pending after Three's compileAsync completes.
// Measured cold initialization takes ~30s until its completion fence retires;
// bound that startup stage separately from the 9s steady-state QA operations.
const SOFTWARE_FRAME_INIT_TIMEOUT_MS = 60_000;
const ENEMY_TEMPLATE_BOOT_TIMEOUT_MS = 10_000;

const PUBLIC_AGENT_FEEDBACK_MAX_EVENTS = 24;

type QueuedCombatFeedbackEvent =
  | {
      type: "hit";
      isHeadshot: boolean;
    }
  | ({ type: "damage-number" } & DamageNumberHit)
  | {
      type: "kill";
      enemyName: string;
      isHeadshot: boolean;
    };

type DebugCombatFeedbackPayload = {
  isHeadshot?: boolean;
  didKill?: boolean;
  damage?: number;
  enemyName?: string;
};

type DebugBuffOrbPayload = {
  count?: number;
};

type DebugBuffVignettePayload = {
  action?: "activate" | "deactivate" | "clear";
  type?: BuffType;
  exclusive?: boolean;
};

function isDebugBuffType(value: string): value is BuffType {
  return (BUFF_TYPES as readonly string[]).includes(value);
}

function splitOverlayMessages(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function releaseResources(cleanup: Array<() => void>): void {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch (error) {
      console.error("[runtime] cleanup failed", error);
    }
  }
}

export async function bootstrapRuntime(options: RuntimeBootstrapOptions): Promise<RuntimeHandle> {
  // A rejected bootstrap never hands a teardown handle back to the menu.
  const cleanup: Array<() => void> = [];
  try {
    return await mountRuntime(options, cleanup);
  } catch (error) {
    releaseResources(cleanup);
    throw error;
  }
}

async function mountRuntime(options: RuntimeBootstrapOptions, cleanup: Array<() => void>): Promise<RuntimeHandle> {
  function own<T extends { dispose(): void }>(resource: T): T {
    cleanup.push(() => resource.dispose());
    return resource;
  }
  const bootStartedAtMs = performance.now();
  const { controller, performanceReport } = options;
  const { signal } = controller;
  signal.throwIfAborted();
  const parsedUrlParams = parseRuntimeUrlParams(window.location.search);
  const qaAssetProfile = resolveQaAssetProfile(window.location.search);
  const deterministicQa = qaAssetProfile !== null;
  const qaTelemetryTargets = new Set(parsedUrlParams.qaTargets);
  const shadowsEnabled = parsedUrlParams.shadows;
  const controlMode = options.controlMode ?? parsedUrlParams.controlMode;
  const assault = controlMode === "agent";
  const query = new URLSearchParams(window.location.search);
  const enhanced = assault && (query.get("driver") === "1" || query.get("pilot") === "1");
  const agentClock = assault && !deterministicQa ? new AgentClock() : null;
  const playerName = options.playerName ?? parsedUrlParams.playerName ?? "";
  if (!playerName && !options.player) {
    throw new Error("Runtime requires a validated player name.");
  }
  const runtimeParams = {
    ...parsedUrlParams,
    controlMode,
    playerName,
  };
  const mobile = isMobileDevice();
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const gameplayProfileResolution = resolveGameplayProfileIdentity({
    controlMode: runtimeParams.controlMode,
    isMobile: mobile,
  });
  if (!gameplayProfileResolution.supported) {
    throw new Error("Agent gameplay is available on desktop only.");
  }
  const gameplayProfileIdentity = gameplayProfileResolution.identity;
  const gameplayTuning = getGameplayTuning(gameplayProfileIdentity.profileId);
  if (mobile && runtimeParams.controlMode === "human" && !gameplayTuning.touch.enabled) {
    throw new Error(`Gameplay profile ${gameplayProfileIdentity.profileId} does not enable touch input.`);
  }
  const isLocalHostRuntime = isLocalhostHostname(window.location.hostname);
  const managed = enhanced && !deterministicQa && !(isLocalHostRuntime && query.get("practice") === "1")
    && runtimeParams.mapId === "bazaar-map" && !runtimeParams.shot && runtimeParams.spawn === "A"
    && runtimeParams.seed === null && !runtimeParams.debug && !runtimeParams.unlimitedHealth;
  let session: AgentSession | undefined;
  const buffTest = import.meta.env.DEV && isLocalHostRuntime && controlMode === "human"
    && !runtimeParams.shot && new URLSearchParams(window.location.search).get("buffTest") === "1";

  // Damage-free playtests are opt-in on localhost, including headless human
  // and agent runs. Without the explicit flag, normal combat remains active.
  const isAutomatedRuntime = isAutomatedClient();
  const isInternalDebugSurface = !managed && resolveInternalDebugSurface(import.meta.env.DEV, window.location.hostname);
  // Keep ranked boards and authored shot/QA controls on their original rules.
  // An explicit local kit also works with the deterministic simulation clock.
  const requestedKit = new URLSearchParams(window.location.search).get("kit");
  const fixedKit = kitFromId(requestedKit);
  // An isolated development server can exercise the original kit and the
  // scoring lifecycle together. A production URL can never opt QA into it.
  const localScoringTest = import.meta.env.DEV && isLocalHostRuntime && query.get("practice") === "0" && !requestedKit;
  const practiceKits = !managed && isInternalDebugSurface && !localScoringTest && !mobile && !runtimeParams.shot
    && (!deterministicQa || !!fixedKit || requestedKit === "shuffle");
  const rotation = new KitRotation(controlMode, practiceKits ? fixedKit : ORIGINAL_KIT);
  let kit = rotation.current;
  const sharedChampionRunSubmissionEnabled =
    !assault && !practiceKits && !buffTest && !isAutomatedRuntime && query.get("practice") !== "1"
    && runtimeParams.mapId === "bazaar-map" && runtimeParams.spawn === "A" && !runtimeParams.shot
    && !runtimeParams.debug && !runtimeParams.unlimitedHealth
    && (localScoringTest || (!deterministicQa && runtimeParams.seed === null));
  const manualPlaytestAssistsEnabled =
    isLocalHostRuntime
    && !isAutomatedRuntime
    && runtimeParams.controlMode === "human"
    && runtimeParams.unlimitedHealthExplicit === true;
  const effectiveUnlimitedHealth = isLocalHostRuntime && runtimeParams.unlimitedHealthExplicit === true;

  const agentRenderIntervalMs = managed ? AGENT_VISIBLE_RENDER_INTERVAL_MS : 1000 / 30;
  const maxPixelRatio = mobile ? 1 : managed ? 1.25 : resolveDesktopMaxPixelRatio(window.location.search);
  const nativeDpr = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
  const autoDesktop = !mobile && resolveDynamicResolution(window.location.search, { controlMode });
  const needsAA = nativeDpr < 1.5 && (!autoDesktop || withinDesktopSampleBudget(window.innerWidth, window.innerHeight, nativeDpr));
  const allowHeadless = isLocalHostRuntime && (deterministicQa || controlMode === "agent");
  const driverSetup = managed && query.get("driver") === "1"
    ? await waitForStartup(import("../agent/session").then(({ AgentSession }) => AgentSession.connect()), signal)
    : undefined;
  // Only a windowless SDK life can opt out of rasterization. The camera,
  // environment, animated Raiders and sight checks still run normally.
  const headlessAgent = driverSetup?.headless === true;
  const graphics = own(headlessAgent ? headlessGraphics() : createGraphicsContext(needsAA, allowHeadless));
  let runtimeActive = false;
  let disposed = false;
  let agentVideoLost = false;
  const onGraphicsLost = (event?: Event): void => {
    if (disposed || signal.aborted) return;
    // A running agent observes the CPU scene. A reset of the spectator's
    // GPU should never discard a life, restart the clock or spend a ticket.
    if (runtimeActive && session) {
      event?.preventDefault();
      if (!agentVideoLost) {
        agentVideoLost = true;
        session.controller.breakPresentation(true);
        session.highlights.clear();
        // Chrome otherwise paints a white broken-image tile behind the HUD.
        graphics.canvas.style.visibility = "hidden";
        agentProgress?.setVideoInterrupted(true);
      }
      return;
    }
    controller.abort(new LaunchError(GRAPHICS_LOST));
    if (runtimeActive) options.onGraphicsLost({ mode: controlMode, playerName: runtimeParams.playerName });
  };
  graphics.canvas.addEventListener("webglcontextlost", onGraphicsLost);
  cleanup.push(() => graphics.canvas.removeEventListener("webglcontextlost", onGraphicsLost));
  const requireGraphics = (): void => {
    signal.throwIfAborted();
    if (graphics.renderer?.getContext().isContextLost()) throw new LaunchError(GRAPHICS_LOST);
  };

  // Prime the actual human rendering profile before revealing the scene. Automation
  // can opt in with ?bootGate=1. Software GL has its own completion fence.
  const humanBootGateEligible =
    !deterministicQa
    && runtimeParams.controlMode === "human"
    && runtimeParams.shot === null
    && (navigator.webdriver !== true || runtimeParams.forceHumanBootGate)
    && graphics.renderer !== null
    && !graphics.softwareRendering;

  const modelTextures = humanBootGateEligible && graphics.renderer
    ? own(prepareModelTextures(graphics.renderer)) : null;
  const warmupAssets = own(await warmupRuntimeAssets({ requested: true, signal, modelTextures, headlessAgent }));
  let viewModel: ViewModelInstance | null = null;
  let buffTransfer: BuffTransfer | null = null;
  requireGraphics();

  // Without a map there is no playable runtime. Reject before mounting any UI.
  const mapAssets = warmupAssets.mapAssets ?? await waitForStartup(loadMap(runtimeParams.mapId), signal);
  signal.throwIfAborted();
  const sliced = controlMode === "human" && !deterministicQa
    ? {
        signal,
        coplanar: loadCoplanarPlan(runtimeParams.mapId, runtimeParams.seed, signal),
        ...(modelTextures ? { onBlockout: modelTextures.enqueue } : {}),
      }
    : undefined;
  if (sliced) {
    await yieldForInput();
    requireGraphics();
  }
  const runtimeRoot = createRuntimeRoot(getAppRoot());
  runtimeRoot.inert = true;
  runtimeRoot.style.visibility = "hidden";
  cleanup.push(() => runtimeRoot.remove());
  const warningOverlay = createOverlay(runtimeRoot, {
    left: "16px",
    top: "16px",
    borderRadius: "10px",
    padding: "8px 12px",
    border: "1px solid rgba(85, 74, 15, 0.48)",
    background: "rgba(255, 242, 200, 0.92)",
    color: "#4f4300",
    fontSize: "12px",
    lineHeight: "1.35",
  });

  const crosshair = createCrosshair(runtimeRoot);
  const perfHud = own(new PerfHud(runtimeRoot, runtimeParams.perf));
  const ammoHud = own(new AmmoHud(runtimeRoot, gameplayTuning.player.economy.magazineCapacity));
  const healthHud = own(new HealthHud(runtimeRoot));
  healthHud.setGodModeEnabled(effectiveUnlimitedHealth);
  const hitVignette = own(new HitVignette(runtimeRoot));
  const deathScreen = own(new DeathScreen(runtimeRoot, managed
    ? { autoRespawnS: null, restartOnBackdropClick: false } : gameplayTuning.flow.deathRestart));
  const hitMarker = own(new HitMarker(crosshair));
  let runStats = new LocalRunStats(gameplayTuning.identity);
  const scoreHud = own(new ScoreHud(runtimeRoot, mobile));
  const agentProgress = controlMode === "agent" ? own(new AgentProgressHud(runtimeRoot)) : null;
  const killFeed = own(new KillFeed(scoreHud.root));
  const roundEndScreen = own(new RoundEndScreen(runtimeRoot, mobile, gameplayTuning.buffs));
  const timerHud = own(new TimerHud(runtimeRoot));
  const headshotBanner = own(new HeadshotBanner(runtimeRoot, mobile));
  const countdownHud = own(new CountdownHud(runtimeRoot));
  const damageNumbers = own(new DamageNumbers(runtimeRoot, !mobile));
  const fadeOverlay = own(new FadeOverlay(runtimeRoot));
  killFeed.prewarm(4);
  damageNumbers.prewarm(4);

  let respawnInProgress = false;
  const effectiveFloorQuality = mobile ? "1k" : runtimeParams.floorQuality;
  const qaAssetPlan = qaAssetProfile
    ? createQaAssetPlan(mapAssets, qaAssetProfile, {
        floorPbr: runtimeParams.floorMode === "pbr" && !mobile,
        wallPbr: runtimeParams.wallMode === "pbr" && !mobile,
        textureTier: effectiveFloorQuality === "1k" ? "1k" : "2k",
      })
    : null;
  const qaAssetTracker = qaAssetPlan
    ? new QaAssetReadinessTracker(
        qaAssetPlan,
        resolveQaAssetTimeoutMs(window.location.search),
      )
    : null;
  if (qaAssetTracker) {
    window.__qa_capture_state = () => qaAssetTracker.state();
    cleanup.push(() => { delete window.__qa_capture_state; });
  }
  const qaDirectTextureResult = qaAssetTracker && qaAssetPlan
    ? preloadQaDirectTextures(qaAssetPlan, qaAssetTracker).then(
        () => null,
        (error: unknown) => error,
      )
    : null;

  const resolvedShot = resolveShot(mapAssets.shots, runtimeParams.shot);
  const overviewShotAtBoot =
    (resolvedShot?.cameraPose?.pos.y ?? 0) > OVERVIEW_VIEWMODEL_DISABLE_HEIGHT_M;

  const renderer = own(new Renderer(runtimeRoot, {
    graphics,
    controlMode,
    ao: (mobile || overviewShotAtBoot) ? false : runtimeParams.ao,
    post: !(mobile || overviewShotAtBoot),
    maxPixelRatio: mobile ? 1.0 : managed ? maxPixelRatio : undefined,
    minPixelRatio: mobile ? 0.75 : undefined,
    targetFrameMs: assault ? agentRenderIntervalMs : undefined,
    disableShadows: mobile || overviewShotAtBoot || !shadowsEnabled,
  }));
  let qaFrameCounter = 0;
  let qaRenderedFrameCounter = 0;
  let qaLastFrameAt: number | null = null;
  let qaLastStateSerializationAt: number | null = null;
  let qaStateSerializationInProgress = false;
  const weaponAudio = own(new WeaponAudio());
  weaponAudio.setCombatKit(kit);
  const shotEnclosure = createShotEnclosureSampler(mapAssets.blockout);
  // Keep tooling silent. A person watching an LLM or a spec drive the game
  // should not get gunfire and ambience out of their speakers, and agent mode
  // is by definition nobody sitting at the keyboard. Real players match none of
  // these conditions, so production audio is unaffected. ?audio=1 forces sound
  // back on for an agent run, ?audio=0 forces it off anywhere.
  const audioForced = runtimeParams.audioForced;
  const audioSuppressedByDefault =
    isAutomatedClient() || runtimeParams.controlMode === "agent";
  const audioMuted = audioForced === "1"
    ? false
    : audioForced === "0" || audioSuppressedByDefault;
  weaponAudio.setMuted(audioMuted);
  if (assault) {
    timerHud.countdown(ASSAULT_DURATION_S);
    scoreHud.enableAssault(audioMuted, enabled => {
      weaponAudio.setMuted(!enabled);
      if (enabled) weaponAudio.ensureResumedFromGesture();
    });
  }
  if (audioMuted) {
    console.info("[runtime:audio] muted (automated or agent-driven session)");
  }
  const viewModelEnabled = runtimeParams.vm && !deterministicQa && !headlessAgent;
  let viewModelVisible = false;

  const appendWarning = (message: string): void => {
    if (warningOverlay.textContent && warningOverlay.textContent.length > 0) {
      warningOverlay.textContent = `${warningOverlay.textContent}\n${message}`;
    } else {
      warningOverlay.textContent = message;
    }
    warningOverlay.style.display = "block";
  };

  const shotActive = resolvedShot?.active ?? false;
  const shotId = resolvedShot?.id ?? null;
  const inputFrozen = resolvedShot?.freezeInput ?? false;
  runtimeRoot.dataset.beautyShot = shotActive ? "true" : "false";

  let bulletHoles: BulletHoleManager | null = null;

  // Sky lighting and the HUD do not depend on the surface or model packs.
  if (sliced) {
    await yieldForInput();
    requireGraphics();
  }
  const game = new Game({
    headlessAgent,
    deferInputBindings: true,
    desktopFinishes: !mobile,
    gameplayTuning,
    controlMode: runtimeParams.controlMode,
    mapId: runtimeParams.mapId,
    seedOverride: runtimeParams.seed,
    createEnvironmentMap: (scene, position) => renderer.createPmremEnvironment(scene, position),
    freezeInput: inputFrozen,
    spawn: runtimeParams.spawn,
    debug: runtimeParams.debug,
    mountEl: runtimeRoot,
    aimbot: () => {
      if (!buffManager.isBuffActive("aimbot")) return null;
      if (visibleAimedOrb()) return "pickup";
      return reducedMotion.matches ? "snap" : "sweep";
    },
    onWeaponShot: (shot) => {
      session?.controller.settleView();
      renderer.markCombat();
      const bloodlust = game.getBloodlustIntensity();
      const bottomless = buffManager.isBuffActive("unlimited_ammo");
      const gold = bottomless && !reducedMotion.matches;
      viewModel?.triggerShotFx(shot, bloodlust);
      viewModel?.onBuffShot?.(bloodlust > 0, bottomless);
      const { x, z } = game.camera.position;
      weaponAudio.playAk47Shot(runActiveTimeS - shot.lateS, shotEnclosure(x, z), bloodlust);
      game.reportPlayerGunshot();
      runStats.recordShotFired();
      sharedChampionRunLifecycle.recordShotFired();

      const camPos = game.camera.position;
      const shotDir = camFwdScratch.copy(shot.direction);
      const { orbHit, oneTap, result } = resolveCombatShot(game, buffManager, shot, shotDir);
      if (session) {
        const { moments, clockTick } = session.controller;
        const powers: string[] = [];
        if (result?.kills) {
          if (oneTap) powers.push("One Tap");
          if (result.arcs.length || result.shock) powers.push("Chain Lightning");
          if (result.explosion) powers.push("Explosive Rounds");
          if (bloodlust > 0) powers.push("Bloodlust");
          if (bottomless) powers.push("Bottomless Mag");
        }
        moments.shot(clockTick, !!result?.hits.length || orbHit.hit, result?.kills ?? 0, powers);
      }
      buffVignette.shot(result?.rail?.length ?? 0, !!shot.aimLocked);
      const crowded = !!result && (result.arcs.length > 2 || !!(result.explosion && result.shock));
      if (result?.directHit && result.explosion) {
        buffVignette.blast();
        buffImpactFx.explosion(result.explosion, undefined, result.blastHeight, crowded);
        weaponAudio.playSurfaceImpact("blast", result.explosion, game.camera);
      }
      if (result?.aimPoint) buffImpactFx.aimGlint(result.aimPoint);
      if ((oneTap || gold || result?.aimPoint) && !reducedMotion.matches) {
        const muzzle = viewModel?.projectBuffPoint?.("muzzle", tracerOrigin);
        if (muzzle || oneTap || gold) {
          // Freeze a world-space muzzle at firing time. A small offset keeps
          // shots visible when the rifle is hidden and the ray runs end-on.
          game.camera.updateMatrixWorld();
          if (muzzle) tracerOrigin.z = 0;
          else tracerOrigin.set(.16, -.32, 0);
          tracerOrigin.unproject(game.camera).sub(camPos).setLength(.58).add(camPos);
          if (gold || oneTap) tracerEnd.copy(camPos).addScaledVector(shotDir, shot.travelDistance);
          if (oneTap) buffImpactFx.rail(tracerOrigin, result?.rail ?? [], shot.hitPoint ?? tracerEnd);
          if (muzzle && result?.aimPoint) buffImpactFx.tracer(tracerOrigin, result.aimPoint, "aimbot");
        }
      }
      if (result?.hits.length) {
        runStats.recordShotHit();
        sharedChampionRunLifecycle.recordShotHit(result.kills);
        pushPublicFeedback({ type: "enemy-hit" });
        // Schedule contact while this round still owns the audio clock.
        // Multiple rounds may fire before the HUD drains on a late frame.
        const first = result.hits[0]!;
        weaponAudio.playHitThud(first.isHeadshot, first.worldPos, game.camera);
        enqueueCombatFeedback({ type: "hit", isHeadshot: first.isHeadshot });
        if (result.directHit && result.kills && oneTap) weaponAudio.playBuffImpact("oneTap");
        if (result.shock || result.arcs.length) {
          weaponAudio.playBuffImpact("shock");
          buffVignette.shock(result.arcs.length);
        }
        if (result.shock) buffImpactFx.shock(result.shock, game.camera.position, crowded);
        for (const [index, { from, to }] of result.arcs.entries()) buffImpactFx.lightning(from, to, index, crowded);
        // Draw the direct hit last so it takes priority over nearby splash.
        for (let i = result.hits.length - 1; i >= 0; i--) {
          enqueueCombatFeedback({
            type: "damage-number", ...result.hits[i]!, rapidFire: bloodlust > 0,
            pierceIndex: i < (result.rail?.length ?? 0) ? i : 0,
          });
        }
      }
      if (!result?.directHit) {
        bulletHoles?.spawnFromShot(
          camPos,
          shotDir,
          shot.hit && shot.hitPoint && shot.hitNormal
            ? { distance: shot.travelDistance, point: shot.hitPoint, normal: shot.hitNormal }
            : null,
          shot.travelDistance,
        );
      }
      // The synchronous surface pass replaces the range endpoint with the
      // visible mark. A direct hit always ends at the first struck target.
      if (gold) buffImpactFx.tracer(tracerOrigin, result?.directHit ? result.hits[0]!.worldPos : tracerEnd, "unlimited_ammo");
      if (orbHit.hit) buffManager.collectOrbAtIndex(orbHit.orbIndex);
    },
    // Only a hand-driven local playtest gets the boosted traversal speed;
    // everything else runs at the production RUN_SPEED_MPS so movement, enemy
    // lead and time-to-cover all behave the way a real player experiences them.
    ...(manualPlaytestAssistsEnabled ? { playerRunSpeedMps: 9 } : {}),
    unlimitedHealth: effectiveUnlimitedHealth,
    ...(runtimeParams.debug ? { onTogglePerfHud: () => perfHud.toggle() } : {}),
  });
  cleanup.push(() => game.teardown());
  game.setCombatKit(kit);
  let labelsVisible = !shotActive;
  game.setEnemyNameplatesVisible(labelsVisible);
  game.setEnemyVisualsVisible(!shotActive);
  // The shot briefly lights nearby walls and floor. It stays in the scene at
  // zero so firing never changes the light count (and recompiles materials).
  const muzzleWorldLight = new PointLight(0xffa04a, 0, 7, 2);
  const muzzleWorldOffset = new Vector3();
  const viewModelLighting = createViewModelLighting();
  game.scene.add(muzzleWorldLight);

  // Bullet hole decals on world surfaces
  bulletHoles = new BulletHoleManager(game.scene, runtimeParams.seed ?? 1, {
    backgroundBuild: humanBootGateEligible && !mobile,
    ...(modelTextures ? { onAtlasTexture: modelTextures.enqueueSurface } : {}),
    getSurfaceRoots: () => game.getBulletDecalSurfaceRoots(),
    reducedMotion,
    onImpact: (surface, point, normal) => {
      tracerEnd.copy(point);
      // A recessed shopfront can be metres from its combat box. Keep the blast
      // on the bullet mark while the combat ray still decides cover and damage.
      if (buffManager.isBuffActive("explosive_rounds")) {
        buffVignette.blast();
        buffImpactFx.explosion(point, normal);
        weaponAudio.playSurfaceImpact("blast", point, game.camera);
      } else weaponAudio.playSurfaceImpact(
        surface === "default" ? "stone" : surface === "foliage" ? "soft" : surface, point, game.camera,
      );
    },
  });

  cleanup.push(() => bulletHoles?.dispose(game.scene));

  // ── Buff system ─────────────────────────────────────────────────────────────
  const buffManager = own(new BuffManager(game.scene, {
    seed: runtimeParams.seed ?? (deterministicQa ? 1 : null),
    tuning: gameplayTuning.buffs,
    ...(managed && { canReach: position => game.canSeeImpact(position) }),
  }));
  const buffImpactFx = own(new BuffImpactFx(game.scene));
  const tracerOrigin = new Vector3();
  const tracerEnd = new Vector3();
  const lastLock = new Vector3();
  let lockVisible = false;
  let nearSlowRound = false;
  let timeDilation = 0;
  const incoming = own(new IncomingRoundFx(game.scene, point => game.canSeeImpact(point)));
  const projectiles = game.enemyProjectiles;
  renderer.setBulletRipple(incoming.ripple);
  const siphon = own(new VampireSiphon(runtimeRoot, healthHud));
  const siphonSources: { x: number; y: number; z: number }[] = [];
  const buffTextHud = own(new BuffTextHud(runtimeRoot, gameplayTuning));
  const buffVignette = own(new BuffVignette(runtimeRoot, gameplayTuning.buffs));
  const godShield = own(new GodShield(runtimeRoot, reducedMotion));
  const orbCenter = new Vector3();
  const orbProjection = new Vector3();
  function visibleAimedOrb() {
    const orb = buffManager.aimedOrb(game.camera, camFwdScratch);
    if (!orb) return null;
    orbCenter.set(orb.spawnX, orb.spawnY, orb.spawnZ);
    return game.canSeePickup(orbCenter, camFwdScratch, game.camera.position.distanceTo(orbCenter)) ? orb : null;
  }
  let timerExtension = 0;

  const resetAllBuffModifiers = (): void => {
    game.setAdrenalineRush(false);
    game.setBloodlust(false);
    game.setWeaponFreeReloads(false);
    game.setOvershield(0);
    game.clearOverheal();
    previousHealth = game.getPlayerHealth();
    game.setInvulnerable(false);
    game.setBulletTime(false);
    timerExtension = 0;
    weaponAudio.setBuffMotion(false, false);
    buffImpactFx.clear();
    projectiles?.clear();
    incoming.clear();
    lockVisible = false;
    nearSlowRound = false;
    timeDilation = 0;
    renderer.setTimeDilation(0);
    buffTransfer?.clear();
    viewModel?.onBuffEvent?.("clear");
    siphon.clear();
    siphonSources.length = 0;
    buffVignette.clear();
    godShield.clear();
  };

  const clearAllBuffRuntimeState = (): void => {
    buffManager.clearAllBuffs();
    resetAllBuffModifiers();
    buffTextHud.clear();
  };

  const pauseMenu = own(new PauseMenu(runtimeRoot, gameplayTuning, mobile, buffTest ? (type, stack) => {
    if (!stack) clearAllBuffRuntimeState();
    if (type) buffManager.debugActivateBuff(type);
  } : undefined));
  pauseMenu.setWeapon(kit.weapon);

  buffManager.setOnBuffActivated((type, context, orb) => {
    applyCombatBuff(game, gameplayTuning.buffs, type, context);
    if (type === "god_mode" && context !== "reapplied") godShield.activate();
    if (context !== "reapplied") {
      if (session && orb) {
        session.controller.metrics.pickups++;
        const cache = orb.charged && buffManager.cacheOutcomes.at(-1);
        if (cache && cache.choice !== "expired") {
          session.controller.moments.pickup(session.controller.clockTick, cache.choice, cache.durationS);
        }
      }
      sharedChampionRunLifecycle.recordBuffPickup(type, orb?.berserkerBonus === true);
      buffVignette.activate(type, orb?.berserkerBonus);
      if (orb) {
        buffTransfer?.start(type, orb);
        viewModel?.onBuffEvent?.("pickup");
      }
      buffTextHud.announce(type, orb?.berserkerBonus);
      void weaponAudio.playBuffPickup(type);
    }
  });

  buffManager.setOnBuffExpired((type) => {
    sharedChampionRunLifecycle.recordBuffExpiry(type);
    applyCombatBuff(game, gameplayTuning.buffs, type, "expired");
    if (type === "god_mode") godShield.expire();
    if (buffVignette.dominantType === type) buffTransfer?.start(type, null);
    buffVignette.deactivate(type);
  });

  // Wire enemy gunshot audio (quiet distant shots from AI enemies)
  game.setEnemyAudio(weaponAudio);
  let incomingDirection: HitDirection | undefined;
  game.setPlayerHitCallback((bearing, kind) => {
    if (assault && (kind === "damage" || kind === "break")) {
      incomingDirection = getHitDirection(bearing + game.camera.rotation.y);
    }
    if (kind === "shield" || kind === "break") buffVignette.armorHit(kind === "break");
    if (kind === "god") godShield.hit(bearing);
    else hitVignette.indicate(bearing, kind);
    if (kind !== "damage") weaponAudio.playBuffImpact(kind);
  });

  game.setLandingCallback((impactMps) => {
    viewModel?.onLanding?.(impactMps);
    weaponAudio.playLanding(footingAt(mapAssets.blockout, game.getPlayerPosition()), impactMps);
  });

  // Weapon audio callbacks: reload sounds + dry-fire click
  game.setWeaponCallbacks({
    onReloadStart: (durationSeconds, emptyReload) => {
      weaponAudio.playReloadStart(durationSeconds, emptyReload);
      pushPublicFeedback({ type: "reload-start" });
    },
    onReloadEnd: (finishedEarly) => {
      // An early finish (fire after the latch) drops the unstarted handguard
      // return foley; the seat already sounding rings out.
      weaponAudio.playReloadEnd(finishedEarly);
      pushPublicFeedback({ type: "reload-end" });
    },
    onReloadCancel: () => weaponAudio.stopReload(),
    onDryFire: () => weaponAudio.playDryFire(),
  });

  let pointerLock: PointerLockController | null = null;
  const shouldRequestPointerLock = !(isLocalHostRuntime && isAutomatedRuntime);
  const liveHuman = controlMode === "human" && !inputFrozen && !deterministicQa && !isAutomatedRuntime;

  // Pause menu: resume by re-requesting pointer lock (desktop) or just unfreezing (mobile).
  // Local automation has no valid browser root for pointer lock and drives the
  // deterministic simulation directly, so it intentionally skips this call.
  pauseMenu.onResume = () => {
    if (runtimeParams.controlMode === "human" && !mobile && shouldRequestPointerLock) {
      pointerLock?.requestLock();
    }
  };
  pauseMenu.onReturnToLobby = () => {
    const lobbyUrl = `${window.location.origin}${window.location.pathname}`;
    window.location.href = lobbyUrl;
  };
  if (!assault && !mobile) deathScreen.onReturnToLobby = pauseMenu.onReturnToLobby;

  let pendingKillHeal = 0;
  let pendingKillReserveAmmo = 0;
  game.setEnemyKillCallback((name, isHeadshot, deathPos, enemyIndex) => {
    session?.controller.recordKill(game.getPlayerHealth());
    game.onCombatBuffKill();
    buffVignette.kill();
    enqueueCombatFeedback({
      type: "kill",
      enemyName: name,
      isHeadshot,
    });
    pushPublicFeedback({ type: "kill" });
    const vampire = buffManager.isBuffActive("vampire");
    const recovered = killRecovery(game, vampire, gameplayTuning);
    pendingKillHeal += recovered;
    if (vampire && recovered > 0) {
      const chest = { ...deathPos, y: deathPos.y + 1.15 };
      if (game.canSeeImpact(chest)) siphonSources.push(chest);
    }
    pendingKillReserveAmmo += gameplayTuning.player.economy.killReserveAmmo;
    buffManager.onEnemyDeath(enemyIndex, deathPos, game.getWaveNumber());
    if (buffManager.isBuffActive("berserker") && (!session || buffManager.extendedLastKill)) {
      timerExtension += gameplayTuning.buffs.killExtensionS;
      viewModel?.onBuffEvent?.("kill");
    }
  });

  // New wave → keep run score, but reset per-wave breakdowns and timing.
  game.setEnemyNewWaveCallback((_wave) => {
    roundEndScreen.hide();
    roundEndShowing = false;
    roundEndElapsedS = 0;
    waveElapsedS = 0;
    timerHud.reset();
    timerHud.start();
    runStats.startWave();

    // Carry behavior is part of the immutable tuning identity, so future
    // profile revisions do not need mode-specific branches here.
    buffManager.onNewWave();
    const waveCarry = gameplayTuning.buffs.waveCarry;
    if (waveCarry.activeBuffs) {
      buffManager.reapplyActiveBuffEffects();
    } else {
      clearAllBuffRuntimeState();
    }
    if (!waveCarry.droppedOrbs) {
      buffManager.clearOrbs();
    }
  });

  // Death screen restart handler — fires on both click and auto-countdown.
  // Fade to black → reset the run → fade back in for a smooth transition.
  deathScreen.onRespawn = () => {
    // Restart is a real user gesture; profiles that release pointer lock on
    // death reacquire it before entering asynchronous fade callbacks, where
    // browsers no longer consider the request gesture-authorized.
    if (
      gameplayTuning.flow.deathRestart.releasePointerLock
      && runtimeParams.controlMode === "human"
      && !mobile
      && shouldRequestPointerLock
    ) {
      pointerLock?.requestLock();
    }
    // Time spent reviewing the score must never run down the next life.
    agentClock?.reset(performance.now());
    respawnInProgress = true;
    beginSharedChampionRun();
    // Begin the new bank on the gesture. Slow speech can use the existing
    // fade, but a failed download must never prevent a restart.
    const voices = weaponAudio.setCombatKit(rotation.current);
    fadeOverlay.fadeOut(0.18, async () => {
      if (voices) {
        await waitForWarmupBeforeDeadline(voices, 650).catch(() => null);
        if (disposed || signal.aborted) return;
        agentClock?.reset(performance.now());
      }
      // Reset happens while the screen is black so the restart feels atomic.
      pendingAgentActions.length = 0;
      combatFeedbackQueue.length = 0;
      pendingKillHeal = 0;
      pendingKillReserveAmmo = 0;
      lastCombatFeedbackMs = 0;
      lastKillFeedbackMs = 0;
      kit = rotation.start();
      game.setCombatKit(kit);
      if (session) {
        game.setAgentSeed(session.seed);
        buffManager.setAgentSeed(session.seed);
      }
      game.restartRun();
      viewModel?.reset?.();
      viewModel?.setWeapon(kit.weapon);
      pauseMenu.setWeapon(kit.weapon);
      if (practiceKits) countdownHud.announce(kit);
      clearAllBuffRuntimeState();
      buffManager.resetWaveProgress();
      roundEndScreen.hide();
      roundEndShowing = false;
      roundEndElapsedS = 0;
      killFeed.clear();
      headshotBanner.clear();
      hitMarker.clear();
      hitVignette.clear();
      damageNumbers.clear();
      bulletHoles?.clear();
      scoreHud.reset();
      agentProgress?.start();
      session?.show();
      scoreSubmission = null;
      waveElapsedS = 0;
      timerHud.reset();
      if (assault) timerHud.countdown(ASSAULT_DURATION_S);
      timerHud.start();
      runStats = new LocalRunStats(gameplayTuning.identity);
      runActiveTimeS = 0;
      lastDamageCause = null;
      previousHealth = game.getPlayerHealth();
      hearingTimerS = 0;
      playerGait.reset();
      wasAlive = true;
      feedbackEpisodeId += 1;
      resetPublicFeedback();
      game.setFreezeInput(waitingForScore);
      pauseMenu.hide();
      respawnInProgress = false;
      pauseIfAway();
      // Brief hold at black, then fade back in
      setTimeout(() => {
        fadeOverlay.fadeIn(0.3);
      }, 60);
    });
  };

  if (sliced && warmupAssets.models) {
    const props = await waitForStartup(warmupAssets.models.props, signal);
    if (props) {
      await yieldForInput();
      const root = await game.prepareProps(mapAssets, props, signal);
      modelTextures?.enqueue(root);
    }
  }

  const materials = await waitForStartup(loadRuntimeMaterials({
    runtimeParams, mobile, warmupAssets, mapAssets, headlessAgent,
    qaAssetPlan, qaAssetTracker, effectiveFloorQuality, appendWarning,
    signal,
  }), signal, late => {
    late.propModels?.dispose();
    late.facadeModels?.dispose();
  });
  const { resolvedFloorMode, resolvedWallMode, floorMaterials, wallMaterials, propModels, facadeModels } = materials;
  cleanup.push(() => propModels?.dispose(), () => facadeModels?.dispose());

  signal.throwIfAborted();
  if (qaDirectTextureResult) {
    const directTextureError = await waitForStartup(qaDirectTextureResult, signal);
    if (directTextureError !== null) {
      throw new Error(
        `[qa-assets] direct texture preload failed; capture is blocked: ${
          directTextureError instanceof Error ? directTextureError.message : String(directTextureError)
        }`,
      );
    }
  }

  if (sliced) await yieldForInput();
  requireGraphics();
  await game.prepareMapSpecs(mapAssets, { ...materials, floorQuality: effectiveFloorQuality }, sliced);
  requireGraphics();

  const enemyVisualsReady = warmupAssets.enemyVisualsReady
    ? await waitForStartup(warmupAssets.enemyVisualsReady, signal) : false;
  setEnemyVisualModelStreamingEnabled(enemyVisualsReady);
  if (!deterministicQa && runtimeParams.controlMode !== "human" && !enemyVisualsReady) {
    appendWarning("Enemy model warmup failed. Using fallback enemy meshes to avoid late asset streaming.");
  }

  if (
    !deterministicQa && runtimeParams.controlMode === "human"
    && !enemyVisualsReady
  ) {
    // Settle a failed warmup before spawning so bodies never change mid-combat.
    const templateReady = await waitForStartup(waitForWarmupBeforeDeadline(
      preloadEnemyVisualAssets().then(() => true, () => false),
      ENEMY_TEMPLATE_BOOT_TIMEOUT_MS,
    ), signal) === true;
    setEnemyVisualModelStreamingEnabled(templateReady);
    if (!templateReady) {
      appendWarning("Enemy model unavailable. Using fallback enemy meshes.");
    }
  }

  signal.throwIfAborted();
  if (managed) {
    const { AgentSession } = await import("../agent/session");
    const name = await (options.player ?? Promise.resolve(runtimeParams.playerName));
    if (!name) throw new Error("Agent name required.");
    session = own(await AgentSession.open(name, query.get("driver") === "1", runtimeRoot, deathScreen.root, driverSetup));
    signal.throwIfAborted();
    game.setAgentSeed(session.seed);
    buffManager.setAgentSeed(session.seed);
  }
  game.spawnEnemies();
  viewModel = warmupAssets.viewModel ? await waitForStartup(warmupAssets.viewModel, signal) : null;
  const viewModelPrewarmed = Boolean(viewModel);
  if (viewModelEnabled && viewModel) {
    viewModel.setAspect(renderer.getAspect());
  }
  if (viewModelEnabled && !viewModel) {
    try {
      const { createAk47ViewModel } = await import("./weapons/Ak47AnimatedViewModel");
      signal.throwIfAborted();
      viewModel = createAk47ViewModel();
      cleanup.push(() => viewModel?.dispose());
      viewModel.setAspect(renderer.getAspect());
      await waitForStartup(viewModel.load(), signal);
    } catch (error: unknown) {
      signal.throwIfAborted();
      const message = `Failed to load AK47 viewmodel\n${error instanceof Error ? error.message : String(error)}`;
      appendWarning(message);
      viewModel?.dispose();
      viewModel = null;
    }
  }

  viewModel?.setWeapon(kit.weapon);

  const bootTelemetry = {
    revealPhase: "warming" as RevealPhase,
    warmupTimedOut: warmupAssets.timedOut,
    // Preserve the boot telemetry field. Network delays no longer lower graphics quality.
    performanceSafeFallback: false,
    enemyVisualsReady,
    viewModelPrewarmed,
    hiddenWarmupRenderDone: false,
    precompiled: false,
    precompileTimedOut: false,
    textureStabilityTimedOut: false,
    readyAtMs: null as number | null,
    readyTextureCount: null as number | null,
    textureStableAtMs: null as number | null,
    stableTextureCount: null as number | null,
    lateTextureGrowth: 0,
  };
  let trackedBootTextureCount: number | null = null;
  let lastBootTextureChangeAtMs: number | null = null;

  const markBootReady = (): void => {
    const now = performance.now();
    const perfInfo = renderer.getPerfInfo();
    bootTelemetry.readyAtMs = now - bootStartedAtMs;
    bootTelemetry.readyTextureCount = perfInfo.textures;
    trackedBootTextureCount = perfInfo.textures;
    lastBootTextureChangeAtMs = now;
  };

  const updateBootTextureTelemetry = (): void => {
    if (bootTelemetry.readyAtMs === null || bootTelemetry.textureStableAtMs !== null) return;

    const now = performance.now();
    const textureCount = renderer.getPerfInfo().textures;
    if (trackedBootTextureCount === null) {
      trackedBootTextureCount = textureCount;
      lastBootTextureChangeAtMs = now;
      return;
    }

    if (textureCount !== trackedBootTextureCount) {
      if (textureCount > trackedBootTextureCount) {
        bootTelemetry.lateTextureGrowth += textureCount - trackedBootTextureCount;
      }
      trackedBootTextureCount = textureCount;
      lastBootTextureChangeAtMs = now;
    }

    if (lastBootTextureChangeAtMs !== null && now - lastBootTextureChangeAtMs >= TEXTURE_STABLE_WINDOW_MS) {
      bootTelemetry.textureStableAtMs = now - bootStartedAtMs;
      bootTelemetry.stableTextureCount = trackedBootTextureCount;
    }
  };

  if (overviewShotAtBoot) {
    // At overview altitude sub-2.5 m meshes are only a few pixels wide, yet the
    // uncullable whole-map draw list makes the deterministic review camera take
    // tens of seconds per frame. Preserve all landmark assemblies and macro
    // architecture while omitting only sub-pixel detail for this debug view.
    cleanup.push(applyOverviewRenderLod(game.scene));
  }
  if (resolvedShot?.cameraPose) {
    game.setCameraPose(resolvedShot.cameraPose);
  }
  if (resolvedShot?.warning) {
    warningOverlay.textContent = resolvedShot.warning;
    warningOverlay.style.display = "block";
  }

  // Let any async map assignments resolve before we draw the first visible gameplay frame.
  await Promise.resolve();
  let pausedFramePresented = false;
  let viewportDpr = window.devicePixelRatio;
  syncViewportNow();
  renderer.requestShadowUpdate();

  const overviewCameraAtBoot = game.camera.position.y > OVERVIEW_VIEWMODEL_DISABLE_HEIGHT_M;
  viewModelVisible = Boolean(viewModelEnabled && viewModel && !overviewCameraAtBoot);
  let hudOverview: boolean | undefined;
  let preciseCrosshair: boolean | undefined;
  function syncHudVisibility(overview: boolean) {
    if (hudOverview === overview) return;
    hudOverview = overview;
    crosshair.style.display = overview ? "none" : "block";
    ammoHud.setVisible(!overview);
    healthHud.setVisible(!overview);
    timerHud.setVisible(!overview);
  }
  syncHudVisibility(overviewCameraAtBoot);

  if (viewModel) {
    buffTransfer = own(new BuffTransfer(viewModel, reducedMotion));
    viewModel.setEnvironment?.(game.scene.environment, !mobile);
    viewModel.updateFromMainCamera(game.camera, 0);
    const weaponDebug = viewModel.getAlignmentSnapshot();
    game.setWeaponDebugSnapshot(weaponDebug.loaded, weaponDebug.dot, weaponDebug.angleDeg);
  } else {
    game.setWeaponDebugSnapshot(false, -1, 180);
  }

  // Finish the first GPU submission before activating the combat clock.
  // Otherwise shader setup can consume seconds of the agent's opening life.
  // The fence polls independently of rAF, including during a minimized boot.
  const shouldVerifyDraw = !deterministicQa && !headlessAgent;
  const software = renderer.softwareRendering;
  const prepareScene = humanBootGateEligible || software;
  const disposeWarmupOrb = buffManager.warmupOrbRenderer(game.camera);
  const disposeWarmupImpact = buffImpactFx.warmup();
  const disposeWarmupRounds = incoming.warmup();
  async function drawAndVerify(): Promise<void> {
    requireGraphics();
    const started = performance.now();
    renderFrameNow();
    if (software) {
      await waitForStartup(renderer.waitForFrameReady(SOFTWARE_FRAME_INIT_TIMEOUT_MS), signal);
      console.info(`[runtime:boot] software first draw completed (${(performance.now() - started).toFixed(1)}ms)`);
    }
    if (graphics.renderer) await verifyFirstDraw(graphics.renderer, signal, software);
    bootTelemetry.hiddenWarmupRenderDone = true;
  }
  try {
    if (prepareScene) {
      const assetSettle = await waitForPendingAssetLoads(MAP_ASSET_SETTLE_TIMEOUT_MS, signal);
      modelTextures?.dispose();
      requireGraphics();
      // Three submits the shaders synchronously. While the hardware driver
      // links them, feed it the already resolved textures in small batches.
      const compilation = waitForStartup(waitForWarmupBeforeDeadline(
        withRaiderFadeWarmup(game.scene, () => renderer.compileSceneAsync(
          game.scene, game.camera, viewModel?.viewModelScene ?? null,
          viewModel?.viewModelCamera ?? null, viewModelVisible,
        )).then(() => true),
        MAP_SCENE_COMPILE_TIMEOUT_MS,
      ), signal);
      const webgl = renderer.getWebGLRenderer();
      const upload = async () => {
        await yieldForInput();
        requireGraphics();
        return webgl ? uploadTexturesInBatches(webgl, [
          ...(viewModel?.viewModelScene ? collectSceneTextures(viewModel.viewModelScene) : []),
          ...collectSceneTextures(game.scene, game.camera),
        ], signal) : 0;
      };
      const [compiled, uploaded] = await Promise.all([
        compilation,
        software ? compilation.then(ready => ready ? upload() : 0) : upload(),
      ]);
      bootTelemetry.precompiled = compiled === true;
      bootTelemetry.precompileTimedOut = !bootTelemetry.precompiled;
      if (software && !bootTelemetry.precompiled) {
        throw new Error(`Software scene precompile exceeded ${MAP_SCENE_COMPILE_TIMEOUT_MS}ms`);
      }
      requireGraphics();
      console.info(`[runtime:boot] map readiness (assets=${assetSettle}, compiled=${bootTelemetry.precompiled}, texturesUploaded=${uploaded})`);
      await yieldForInput();
    }
    syncViewportIfChanged();
    if (prepareScene || shouldVerifyDraw) await drawAndVerify();
  } catch (error) {
    signal.throwIfAborted();
    // A failed compile must stop any concurrent uploads before disposal.
    const failure = new LaunchError(GRAPHICS_FAILED, error);
    controller.abort(failure);
    throw failure;
  } finally {
    disposeWarmupRounds();
    disposeWarmupImpact();
    disposeWarmupOrb();
  }

  requireGraphics();
  options.onPrepared();
  markBootReady();
  bootTelemetry.revealPhase = "ready";
  console.info(`[runtime:boot] runtime marked ready at ${bootTelemetry.readyAtMs?.toFixed(1) ?? "n/a"}ms`);

  // Park the prepared scene here. Do not install the game API, capture
  // controls, start audio or open a scored session while the menu owns input.
  if (options.player) runtimeParams.playerName = await waitForStartup(options.player, signal);
  requireGraphics();
  // Resizing the drawing buffer clears it. A hidden scene may have waited
  // through a rotation, keyboard dismissal or window resize before submission.
  if (syncViewportIfChanged() && shouldVerifyDraw) await drawAndVerify();
  requireGraphics();
  if (!runtimeParams.playerName) throw new Error("Runtime requires a validated player name.");
  if (!assault && !mobile) {
    // The speaker may have changed while the lobby held the prepared scene.
    const muted = humanMuted(audioMuted, audioForced === "0" || audioForced === "1");
    weaponAudio.setMuted(muted);
    pauseMenu.enableSound(muted, enabled => {
      setHumanMuted(!enabled);
      weaponAudio.setMuted(!enabled);
      if (enabled) {
        weaponAudio.ensureResumedFromGesture();
        weaponAudio.startAmbient();
      }
    });
  }
  weaponAudio.prewarmCombatFeedback();

  let touchInput: TouchInputManager | null = null;
  let mobileTouchHud: MobileTouchHud | null = null;
  let mobileFlashUpdate: ((dt: number, health: number, mag: number) => void) | null = null;

  if (
    mobile
    && gameplayTuning.touch.enabled
    && !inputFrozen
    && runtimeParams.controlMode === "human"
  ) {
    // ── Mobile: touch controls instead of pointer lock ──────────────
    game.setMobileActive(true);
    touchInput = own(new TouchInputManager(runtimeRoot, {
      joystickRadiusPx: gameplayTuning.touch.joystickRadiusPx,
      moveDeadzone: gameplayTuning.touch.moveDeadzone,
      aimAssistEnabled: gameplayTuning.touch.aimAssist.enabled,
    }));
    mobileTouchHud = own(new MobileTouchHud(runtimeRoot, touchInput));

    // Pause button wiring
    mobileTouchHud.onPause = () => {
      if (game.getIsDead() || inputFrozen) return;
      if (pauseMenu.isVisible()) {
        pauseMenu.resume();
      } else {
        pauseMenu.show();
      }
    };

    // Unlock audio on first touch (since there's no pointer lock gesture)
    const unlockAudioOnTouch = (): void => {
      weaponAudio.ensureResumedFromGesture();
      weaponAudio.startAmbient();
      runtimeRoot.removeEventListener("touchstart", unlockAudioOnTouch);
    };
    runtimeRoot.addEventListener("touchstart", unlockAudioOnTouch, { passive: true });

    mobileFlashUpdate = configureMobileHud(healthHud, ammoHud, timerHud);

    // Add touch-action: manipulation to root to prevent 300ms tap delay
    runtimeRoot.style.touchAction = "manipulation";

    // Show one-time fullscreen hint
    const fullscreenHint = new MobileFullscreenHint(runtimeRoot);
    fullscreenHint.show();
  } else if (!inputFrozen && runtimeParams.controlMode === "human") {
    // ── Desktop: pointer lock as before ─────────────────────────────
    pointerLock = own(new PointerLockController({
      lockEl: renderer.canvas,
      onLockChange: (locked) => {
        game.setPointerLocked(locked);
        if (locked) {
          pointerLockBannerGraceMs = POINTER_LOCK_BANNER_GRACE_MS;
          weaponAudio.ensureResumedFromGesture();
          weaponAudio.startAmbient(); // begin wind loop once audio is unlocked
          // The lock is back: the player is playing again.
          pauseMenu.hide();
        } else {
          pointerLockBannerGraceMs = 0;
          // Losing the lock (Escape, alt-tab, OS focus steal) means the player
          // can no longer aim. Raise the pause menu so the simulation halts
          // instead of leaving them to be shot while they cannot fight back.
          if (runtimeActive && !game.getIsDead() && !inputFrozen && !respawnInProgress) {
            pauseMenu.show();
          }
        }
      },
      onMouseDelta: (deltaX, deltaY) => {
        const dx = deltaX * pauseMenu.mouseSensitivity;
        const dy = deltaY * pauseMenu.mouseSensitivity;
        game.onMouseDelta(dx, dy);
        swayMouseDeltaX += dx;
        swayMouseDeltaY += dy;
      },
    }));
  }

  let runtimeLoopStarted = false;
  let runtimeBindingsAttached = false;
  let rafId = 0;
  let previousFrameTime = performance.now();
  let previousHealth = 100;
  let hearingTimerS = 0;
  const playerGait = new PlayerGait();
  let pointerLockBannerGraceMs = 0;
  // Accumulated mouse delta for weapon sway (reset each frame after feeding to viewmodel)
  let swayMouseDeltaX = 0;
  let swayMouseDeltaY = 0;
  // Round / wave timing
  let waveElapsedS = 0;         // time elapsed since current wave started
  let roundEndShowing = false;  // includes the short freeze before the recap
  let roundEndElapsedS = 0;     // active, unpaused time spent in intermission
  let startCountdownS = 0;      // pre-combat countdown after the loading screen; sim and wave timer wait on it
  roundEndScreen.onContinue = () => {
    const skipAfterS = gameplayTuning.flow.skipAvailableAfterS;
    if (
      pauseMenu.isVisible()
      || !roundEndShowing
      || skipAfterS === null
      || roundEndElapsedS < skipAfterS
    ) return;
    if (game.skipWaveCountdown()) {
      game.updateWaveTransition(0);
    }
  };

  let lastSubmittedAtMs: number | null = null;
  let perfMsPerFrame = 0;
  let perfFps = 0;
  const perfCpuFrameSamples: number[] = [];
  const recordCpuFrameSample = (sampleMs: number): void => {
    if (!Number.isFinite(sampleMs) || sampleMs < 0) return;
    perfCpuFrameSamples.push(sampleMs);
    if (perfCpuFrameSamples.length > PERF_CPU_FRAME_SAMPLE_LIMIT) {
      perfCpuFrameSamples.splice(0, perfCpuFrameSamples.length - PERF_CPU_FRAME_SAMPLE_LIMIT);
    }
  };
  const cpuFrameMedianMs = (): number => {
    if (perfCpuFrameSamples.length === 0) return 0;
    const sorted = [...perfCpuFrameSamples].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? (sorted[middle - 1]! + sorted[middle]!) * 0.5
      : sorted[middle]!;
  };
  let perfDrawCalls = 0;
  let perfTriangles = 0;
  let perfGeometries = 0;
  let perfTextures = 0;
  let scenePerfSampleElapsed = PERF_SCENE_SAMPLE_INTERVAL_MS;
  let scenePerfSnapshot: ScenePerfSnapshot = {
    materials: 0,
    instancedMeshes: 0,
    instancedInstances: 0,
    meshes: 0,
    potentialTriangles: 0,
    groups: {},
    topMeshes: [],
  };
  const camFwdScratch = new Vector3();
  const scoreStorageKey = makeScoreStorageKey(
    runtimeParams.mapId,
    deriveSharedChampionBoardKey(session ? AGENT_PROFILE : gameplayProfileIdentity) + (practiceKits ? ":practice-kits" : ""),
  );
  let bestScore = readBestScore(scoreStorageKey);
  const returningToBoard = bestScore > 0;
  const reportGameplay = sharedChampionRunSubmissionEnabled && allowsPlayMetrics(navigator);
  let attempt = 0;
  let damageTaken = 0;
  pauseMenu.setSessionBest(bestScore, readBestHolder(scoreStorageKey));
  let sharedChampionSnapshot: SharedChampionSnapshot = getSharedChampionSnapshot(gameplayProfileIdentity);
  let scoreSubmission: Promise<ScoreOutcome> | null = null;
  const applySharedChampionSnapshot = (snapshot: SharedChampionSnapshot): void => {
    const nextChampion = shouldReplaceSharedChampion(sharedChampionSnapshot.champion, snapshot.champion)
      ? snapshot.champion
      : sharedChampionSnapshot.champion;
    sharedChampionSnapshot = {
      status: nextChampion ? "ready" : snapshot.status,
      champion: nextChampion,
    };
    pauseMenu.setSharedChampion(sharedChampionSnapshot);
  };
  applySharedChampionSnapshot(sharedChampionSnapshot);
  if (!managed) void loadSharedChampion({ profileIdentity: gameplayProfileIdentity }).then((snapshot) => {
    if (disposed) return;
    applySharedChampionSnapshot(snapshot);
  });
  const sharedChampionRunLifecycle = new SharedChampionRunLifecycle<SharedChampionRunSession>(gameplayTuning.identity);
  let waitingForScore = false;
  let admissionWaitS = 0;
  let localNoticeS = 0;
  const beginSharedChampionRun = (): void => {
    if (!sharedChampionRunSubmissionEnabled) return;
    attempt++;
    damageTaken = 0;
    // Start during the countdown or restart fade. Neither life can inherit a
    // buff from the previous one. No game time runs until admission settles.
    waitingForScore = true;
    admissionWaitS = 0;
    localNoticeS = 0;
    const generation = sharedChampionRunLifecycle.begin(() => startSharedChampionRunSession({
      playerName: runtimeParams.playerName,
      controlMode: runtimeParams.controlMode,
      mapId: runtimeParams.mapId,
      ...gameplayProfileIdentity,
    }), undefined, requestSharedChampionCheckpoint);
    void sharedChampionRunLifecycle.whenCurrentSessionReady().then(ready => {
      if (disposed || generation !== sharedChampionRunLifecycle.getCurrentGeneration()) return;
      waitingForScore = false;
      if (!ready) localNoticeS = 3;
    });
  };
  const finalizeSharedChampionRun = async (input: {
    sharedChampionRunSummary: SharedChampionRunSummary;
    runCompletion: SharedChampionRunCompletion<SharedChampionRunSession> | null;
    localScore: number;
  }): Promise<ScoreOutcome> => {
    if (!sharedChampionRunSubmissionEnabled) return "test";
    // Every validated completion belongs in the private run history. The
    // server independently decides whether it also replaces the public
    // champion for this immutable profile/revision board.
    const runSession = await (input.runCompletion?.sessionPromise ?? Promise.resolve(null));
    if (!runSession) return "offline";
    const { snapshot, accepted, updated, reason } = await submitSharedChampionRunSession(runSession, input.sharedChampionRunSummary);
    if (!disposed) applySharedChampionSnapshot(snapshot);
    if (!accepted) return reason === "expired" ? "expired" : "unconfirmed";
    if (reason === "record-review") return "record-review";
    // A discrepancy must never look like confirmation of a higher score.
    const submittedScore = input.sharedChampionRunSummary.finalScore;
    if (submittedScore !== input.localScore) return { submittedScore, record: updated };
    return updated ? "record" : "submitted";
  };
  let lastRunScore: number | null = null;
  let lastRunSummary: PublicAgentRunSummary | null = null;
  let runActiveTimeS = 0;
  const assaultExpired = () => assault && (game.course?.expired ?? runActiveTimeS >= ASSAULT_DURATION_S);
  const runEnded = () => game.getIsDead() || assaultExpired();
  let lastDamageCause: PublicAgentRunSummary["deathCause"] | null = null;
  let wasAlive = !game.getIsDead();
  let feedbackEpisodeId = 1;
  let feedbackEventId = 0;
  let recentPublicFeedbackEvents: PublicAgentFeedbackEvent[] = [];
  const pendingAgentActions: AgentAction[] = [];
  const resetPublicFeedback = (): void => {
    feedbackEventId = 0;
    recentPublicFeedbackEvents = [];
  };
  const pushPublicFeedback = (event: PublicAgentFeedbackEventInput): void => {
    feedbackEventId += 1;
    const nextEvent = {
      id: feedbackEventId,
      ...event,
    };
    recentPublicFeedbackEvents = [...recentPublicFeedbackEvents, nextEvent].slice(-PUBLIC_AGENT_FEEDBACK_MAX_EVENTS);
  };
  if (assault) {
    game.setAssaultCallCallback(event => {
      pushPublicFeedback({ type: `backup-${event}` });
      scoreHud.reportCall(event);
      if (event === "started") weaponAudio.playBackupRadio();
    });
  }
  if (enhanced) {
    game.setEnemySoundCallback((type, bearing) => {
      pushPublicFeedback({ type, direction: getHitDirection(bearing + game.camera.rotation.y) });
    });
  }
  const applyQueuedAgentActions = (): void => {
    if (pendingAgentActions.length === 0) return;
    if (runtimeParams.controlMode === "agent") {
      for (const action of pendingAgentActions) {
        game.applyAgentAction(action);
      }
    }
    pendingAgentActions.length = 0;
  };
  const combatFeedbackQueue: QueuedCombatFeedbackEvent[] = [];
  let lastCombatFeedbackMs = 0;
  let lastKillFeedbackMs = 0;
  const debugFeedbackForwardScratch = new Vector3();
  const debugBuffForwardScratch = new Vector3();
  const enqueueCombatFeedback = (event: QueuedCombatFeedbackEvent): void => {
    combatFeedbackQueue.push(event);
  };
  const enqueueDebugCombatFeedback = (payload: DebugCombatFeedbackPayload): void => {
    const isHeadshot = payload.isHeadshot === true;
    const didKill = payload.didKill === true;
    const damage = Math.max(0, payload.damage ?? (isHeadshot ? 100 : 25));
    const enemyName = payload.enemyName?.trim() || "DebugTarget";

    game.camera.getWorldDirection(debugFeedbackForwardScratch);
    const worldPos = {
      x: game.camera.position.x + debugFeedbackForwardScratch.x * 8,
      y: game.camera.position.y + debugFeedbackForwardScratch.y * 8,
      z: game.camera.position.z + debugFeedbackForwardScratch.z * 8,
    };

    weaponAudio.playHitThud(isHeadshot, worldPos, game.camera);
    enqueueCombatFeedback({ type: "hit", isHeadshot });
    enqueueCombatFeedback({
      type: "damage-number",
      worldPos,
      enemyId: enemyName,
      damage,
      isHeadshot,
    });
    if (didKill) {
      enqueueCombatFeedback({
        type: "kill",
        enemyName,
        isHeadshot,
      });
    }
  };
  const drainCombatFeedback = (): void => {
    if (combatFeedbackQueue.length === 0) {
      lastCombatFeedbackMs = 0;
      lastKillFeedbackMs = 0;
      return;
    }

    const queued = combatFeedbackQueue.splice(0, combatFeedbackQueue.length);
    const feedbackStartedAtMs = performance.now();
    let killFeedbackMs = 0;

    for (const event of queued) {
      switch (event.type) {
        case "hit": {
          if (event.isHeadshot) {
            headshotBanner.trigger();
          }
          hitMarker.trigger(event.isHeadshot);
          break;
        }
        case "damage-number": {
          damageNumbers.spawn(event, game.camera);
          break;
        }
        case "kill": {
          const killStartedAtMs = performance.now();
          weaponAudio.playKillDing();
          runStats.recordKill(event.isHeadshot, !!game.course);
          killFeed.addKill(event.enemyName, event.isHeadshot, kit.weapon);
          sharedChampionRunLifecycle.recordKill(event.isHeadshot);
          scoreHud.showKill(runStats, event.isHeadshot);
          killFeedbackMs += performance.now() - killStartedAtMs;
          break;
        }
      }
    }

    lastCombatFeedbackMs = performance.now() - feedbackStartedAtMs;
    lastKillFeedbackMs = killFeedbackMs;
  };

  const state = (): RuntimeTextState => {
    const yawPitch = game.getYawPitchDeg();
    const playerPosition = game.getPlayerPosition();
    const playerVelocity = game.getPlayerVelocity();
    const playerCollision = game.getPlayerCollisionState();
    const botDebug = game.getBotDebugSnapshot();
    const currentZone = findCurrentZone(
      mapAssets.blockout,
      playerPosition.x,
      playerPosition.y,
      playerPosition.z,
    );
    const warningMessages = splitOverlayMessages(warningOverlay.textContent);
    const visibleAnchorIds = collectVisibleAnchorIds(
      mapAssets.anchors.anchors,
      game.getRenderedAnchorIds(),
      game.scene,
      game.camera,
    );
    const visualTelemetry = collectVisibleAssetTelemetry(
      game,
      mapAssets.blockout,
      qaTelemetryTargets,
    );
    for (const asset of visualTelemetry.visibleAssets) {
      if (asset.anchorId) visibleAnchorIds.add(asset.anchorId);
    }
    const landmarkState = collectLandmarkState(
      mapAssets.anchors.anchors,
      visibleAnchorIds,
      game.camera,
      renderer.getWidth(),
      renderer.getHeight(),
    );
    const shotCameraPosition = resolvedShot?.cameraPose?.pos ?? null;
    const shotCameraZone = shotCameraPosition
      ? findCurrentZone(
          mapAssets.blockout,
          shotCameraPosition.x,
          shotCameraPosition.y,
          shotCameraPosition.z,
        )
      : null;
    const alive = !runEnded();
    const pointerLocked = game.isPointerLocked();
    const currentScore = runStats.score;
    const finalScore = lastRunScore ?? currentScore;
    const gameOverVisible = deathScreen.isVisible();
    const visibility = document.visibilityState === "hidden" ? "hidden" : "visible";
    const buffPerf = buffManager.getPerfSnapshot();
    return {
      apiVersion: RUNTIME_TEXT_API_VERSION,
      mode: "runtime",
      profile: gameplayProfileIdentity,
      kit: describeKit(kit),
      map: {
        loaded: true,
        mapId: runtimeParams.mapId,
        seed: game.getPropsBuildStats().seed,
        spawn: runtimeParams.spawn,
        colliderCount: game.getColliderCount(),
        wallDetails: {
          enabled: game.getWallDetailStats().enabled,
          density: game.getWallDetailStats().density,
          segmentsDecorated: game.getWallDetailStats().segmentsDecorated,
          instanceCount: game.getWallDetailStats().instanceCount,
        },
      },
      shot: {
        active: shotActive,
        id: shotId,
        cameraZoneId: shotCameraZone?.id ?? null,
        cameraPose: resolvedShot?.cameraPose ?? null,
      },
      render: {
        webgl: renderer.hasWebGL,
        viewport: {
          width: renderer.getWidth(),
          height: renderer.getHeight(),
        },
        warnings: warningMessages,
        visibleSceneTags: [...visibleAnchorIds].sort(),
        visibleAssets: visualTelemetry.visibleAssets,
        artifactTags: visualTelemetry.artifactTags,
      },
      boot: {
        ...bootTelemetry,
      },
      // Include explicit camera data so screenshot review gates can assert framing consistency.
      // This prevents top-down/floor-only compare-shot regressions from passing unnoticed.
      view: {
        camera: {
          pos: {
            x: game.camera.position.x,
            y: game.camera.position.y,
            z: game.camera.position.z,
          },
          yawDeg: yawPitch.yaw,
          pitchDeg: yawPitch.pitch,
          fovDeg: game.camera.fov,
          aspect: game.camera.aspect,
        },
      },
      gameplay: {
        active: runtimeActive,
        alive,
        health: Math.max(0, Math.round(game.getPlayerHealth())),
        pointerLocked,
        focused: document.hasFocus(),
        visibility,
        inputFrozen,
        grounded: game.getGrounded(),
        speedMps: game.getSpeedMps(),
      },
      agent: {
        enabled: runtimeParams.controlMode === "agent",
        name: runtimeParams.controlMode === "agent" ? runtimeParams.playerName : "",
      },
      player: {
        name: runtimeParams.playerName,
        pos: playerPosition,
        vel: playerVelocity,
        withinPlayableBounds: game.isPlayerWithinPlayableBounds(),
        zoneId: currentZone?.id ?? null,
        zoneType: currentZone?.type ?? null,
        zoneLabel: currentZone?.label ?? null,
        collision: playerCollision,
      },
      bots: {
        waveNumber: game.getWaveNumber(),
        waveElapsedS: game.getWaveElapsedS(),
        tier: botDebug?.tier ?? 0,
        aliveCount: botDebug?.aliveCount ?? 0,
        remainingCount: game.getRemainingEnemies(),
        graphNodeCount: botDebug?.graphNodeCount ?? 0,
        searchPhase: botDebug?.searchPhase ?? "caution",
        topSearchZones: botDebug?.topSearchZones ?? [],
        squadTasks: botDebug?.squadTasks ?? [],
        roleCounts: botDebug?.roleCounts ?? {
          anchor: 0,
          rifler: 0,
          flanker: 0,
          roamer: 0,
        },
        preventedFriendlyFireCount: botDebug?.preventedFriendlyFireCount ?? 0,
        lastSeenPlayer: botDebug?.lastSeenPlayer ?? null,
        lastHeardPlayer: botDebug?.lastHeardPlayer ?? null,
        lastSpawn: botDebug?.lastSpawn ?? null,
        ...(runtimeParams.debug && botDebug ? { enemies: botDebug.enemies } : {}),
      },
      landmarks: landmarkState,
      assets: {
        floor: {
          requestedMode: runtimeParams.floorMode,
          activeMode: resolvedFloorMode,
          materialCount: floorMaterials?.getMaterialIds().length ?? 0,
        },
        wall: {
          requestedMode: runtimeParams.wallMode,
          activeMode: resolvedWallMode,
          materialCount: wallMaterials?.getMaterialIds().length ?? 0,
        },
        props: {
          requestedVisualMode: "bazaar",
          activeVisualMode: "bazaar",
          modelCount: propModels?.getModelCount() ?? 0,
        },
      },
      score: {
        current: currentScore,
        best: bestScore,
        ...(lastRunScore !== null ? { lastRun: lastRunScore } : {}),
      },
      sharedChampion: managed ? null : sharedChampionSnapshot.champion,
      gameOver: {
        visible: gameOverVisible,
        finalScore,
        bestScore,
        canPlayAgain: gameOverVisible,
      },
      props: {
        candidatesTotal: game.getPropsBuildStats().candidatesTotal,
        collidersPlaced: game.getPropsBuildStats().collidersPlaced,
        rejections: {
          clearZone: game.getPropsBuildStats().rejectedClearZone,
          bounds: game.getPropsBuildStats().rejectedBounds,
          gapRule: game.getPropsBuildStats().rejectedGapRule,
        },
      },
      weapon: {
        enabled: viewModelEnabled,
        visible: viewModelVisible,
        loaded: game.getWeaponDebugSnapshot().loaded,
        alignDot: game.getWeaponDebugSnapshot().dot,
        alignAngleDeg: game.getWeaponDebugSnapshot().angleDeg,
      },
      perf: {
        visible: perfHud.isVisible(),
        fps: perfFps,
        msPerFrame: perfMsPerFrame,
        cpuFrameMedianMs: cpuFrameMedianMs(),
        cpuFrameSampleCount: perfCpuFrameSamples.length,
        drawCalls: perfDrawCalls,
        triangles: perfTriangles,
        geometries: perfGeometries,
        textures: perfTextures,
        materials: scenePerfSnapshot.materials,
        instancedMeshes: scenePerfSnapshot.instancedMeshes,
        instancedInstances: scenePerfSnapshot.instancedInstances,
        meshes: scenePerfSnapshot.meshes,
        potentialTriangles: scenePerfSnapshot.potentialTriangles,
        groups: scenePerfSnapshot.groups,
        topMeshes: scenePerfSnapshot.topMeshes,
        combatFeedbackQueue: combatFeedbackQueue.length,
        lastCombatFeedbackMs,
        lastKillFeedbackMs,
        orbCount: buffPerf.orbCount,
        orbCapacity: buffPerf.orbCapacity,
        orbSpawnMs: buffPerf.orbSpawnMs,
        orbUpdateMs: buffPerf.orbUpdateMs,
      },
    };
  };

  const image = enhanced ? new SceneView() : undefined;
  function publicSight(alive: boolean): PublicAgentObserveState["perception"] {
    if (!runtimeActive || !alive) return { visibleTargets: [], movementBlocked: false };
    const perception = game.getPublicPerception(enhanced, image);
    if (!perception.screen) return perception;
    const camera = game.camera;
    for (const orb of buffManager.droppedPickups) {
      const center = orbCenter.set(orb.spawnX, orb.spawnY, orb.spawnZ);
      const ndc = orbProjection.copy(center).project(camera);
      const cell = screenCell(perception.screen, ndc, camera.aspect);
      if (!cell) continue;
      const dir = ndc.subVectors(center, camera.position);
      const distance = dir.length();
      if (!game.canSeePickup(center, dir.normalize(), distance)) continue;
      image?.surface(center, orb.charged ? .38 : .24, orb.charged ? 8 : 7);
      perception.visibleOrbs.push(cell);
    }
    if (image) perception.view = image.rows();
    return perception;
  }

  const publicObserveState = (): PublicAgentObserveState => {
    const alive = !runEnded();
    const ammoSnapshot = game.getAmmoSnapshot();
    const status = assault ? game.getAssaultStatus() : null;
    const course = game.course;
    const pos = course && game.getPlayerPosition();
    const { yaw, pitch } = course ? game.getYawPitchDeg() : { yaw: 0, pitch: 0 };
    return {
      apiVersion: PUBLIC_AGENT_API_VERSION,
      ...(course && pos && alive ? { navigation: course.navigation(pos, yaw, pitch) } : {}),
      ...(status ? { activeBuffs: alive ? buffTextHud.publicCaptions() : [], assault: {
        stage: status.stage,
        remainingS: Math.ceil((course?.timeLeft ?? (ASSAULT_DURATION_S - runActiveTimeS)) * 100) / 100,
        ...(course && pos ? {
          overtime: course.overtime, overtimeKills: course.overtimeKills, overtimeGoal: course.overtimeGoal,
          sprintScore: course.sprintScore, overtimeTarget: OVERTIME_TARGET,
          ...(alive ? {
            hunt: course.hunt(pos, yaw), pursuit: course.pursuitStatus(pos), cache: buffManager.cacheOffer,
          } : {}),
        } : {}),
        enemiesAlive: status.alive,
        callRemainingS: alive ? Math.ceil(status.callRemainingS * 100) / 100 : 0,
      } } : {}),
      contract: PUBLIC_AGENT_CONTRACT,
      kit: describeKit(kit),
      mode: "runtime",
      profile: managed ? AGENT_PROFILE : gameplayProfileIdentity,
      runtimeReady: runtimeActive,
      gameplay: {
        alive,
        gameOverVisible: deathScreen.isVisible(),
      },
      health: Math.max(0, Math.round(game.getPlayerHealth())),
      ammo: {
        mag: Math.max(0, Math.floor(ammoSnapshot.mag)),
        reserve: Math.max(0, Math.floor(ammoSnapshot.reserve)),
        reloading: ammoSnapshot.reloading,
      },
      score: {
        current: normalizeScoreValue(runStats.score),
        best: normalizeScoreValue(bestScore),
        lastRun: lastRunScore === null ? null : normalizeScoreValue(lastRunScore),
        scope: "browser-session",
      },
      sharedChampion: managed ? null : sharedChampionSnapshot.champion,
      lastRunSummary,
      feedback: {
        episodeId: feedbackEpisodeId,
        recentEvents: recentPublicFeedbackEvents.map((event) => ({ ...event })),
      },
      perception: publicSight(alive),
    };
  };

  function syncViewportNow(): void {
    pausedFramePresented = false;
    viewportDpr = window.devicePixelRatio;
    renderer.resize();
    siphon.resize();
    game.setAspect(renderer.getAspect());
    viewModel?.setAspect(renderer.getAspect());
  }

  function syncViewportIfChanged(): boolean {
    const nextWidth = Math.max(1, runtimeRoot.clientWidth || window.innerWidth);
    const nextHeight = Math.max(1, runtimeRoot.clientHeight || window.innerHeight);
    if (renderer.getWidth() === nextWidth && renderer.getHeight() === nextHeight
      && (!autoDesktop || viewportDpr === window.devicePixelRatio)) return false;
    syncViewportNow();
    return true;
  }

  function renderFrameNow(countdownS: number | null = 0): void {
    const showLabels = !shotActive && !pauseMenu.isVisible();
    if (showLabels !== labelsVisible) {
      labelsVisible = showLabels;
      game.setEnemyNameplatesVisible(showLabels);
    }
    damageNumbers.render(renderer.getWidth(), renderer.getHeight(), reducedMotion.matches);
    game.layoutEnemyNameplates(renderer.getHeight(), damageNumbers.overlaps);
    renderer.renderWithViewModel(
      game.scene,
      game.camera,
      viewModel?.viewModelScene ?? null,
      viewModel?.viewModelCamera ?? null,
      viewModelVisible,
      game.wallFootVisibility,
      countdownS,
    );
  }

  function drawSpectatorView(): void {
    if (!session || !agentClock) return;
    const now = performance.now();
    session.controller.present(game.camera, renderFrameNow, agentClock.presentationFraction(now), now);
    captureSpectatorFrame();
  }

  function captureSpectatorFrame() {
    if (session && game.course && graphics.renderer && !respawnInProgress) {
      session.highlights.capture(renderer.canvas, game.course.elapsedS, runStats.kills, game.course.overtime,
        game.getPlayerHealth(), runStats.score, session.worldTarget, session.personalTarget);
    }
  }

  function onResize(): void {
    syncViewportNow();
    mobileTouchHud?.relayout();
  }

  const step = (deltaMs: number, options: { renderFrame?: boolean; live?: boolean } = {}): void => {
    const cpuFrameStartedAtMs = performance.now();
    const clampedMs = Math.min(Math.max(deltaMs, 0), 100);
    const dt = clampedMs / 1000;
    const renderFrame = options.renderFrame ?? true;
    let waveTransitionedThisFrame = false;
    applyQueuedAgentActions();

    // An overlay owning the screen suspends the simulation and hands touch
    // input back to that overlay's own buttons.
    const overlaySuspended = pauseMenu.isVisible();
    const intermissionSuspended = roundEndShowing
      && gameplayTuning.flow.freezeSimulationDuringIntermission;
    if (startCountdownS > 0 && !overlaySuspended) startCountdownS = Math.max(0, startCountdownS - dt);
    const canStart = !overlaySuspended && !respawnInProgress && !runEnded() && startCountdownS <= 0;
    if (waitingForScore && canStart) {
      admissionWaitS += dt;
      if (admissionWaitS >= 2) {
        // Keep the entire run local. A late response cannot activate scoring
        // in the middle of combat, or cancel a subsequent attempt.
        sharedChampionRunLifecycle.cancelCurrent();
        waitingForScore = false;
        localNoticeS = 3;
      }
    }
    if (canStart && localNoticeS > 0) localNoticeS = Math.max(0, localNoticeS - dt);
    countdownHud.update(startCountdownS, overlaySuspended ? 0 : dt,
      !canStart ? "" : localNoticeS > 0 ? "Local play · Scores unavailable"
      : waitingForScore && admissionWaitS > 0.15 ? "Connecting to leaderboard…" : "");
    const simulationSuspended = overlaySuspended || intermissionSuspended || runEnded() || startCountdownS > 0 || waitingForScore;
    // The weapon's reload timer only advances on simDt, so the scheduled reload
    // foley has to hold and resume with it or it runs ahead of the hand.
    weaponAudio.setReloadPaused(simulationSuspended);

    // Feed mobile touch input before game update
    if (touchInput) {
      touchInput.setCaptureEnabled(!simulationSuspended && !game.getIsDead());
      swayMouseDeltaX += touchInput.lookDeltaX;
      swayMouseDeltaY += touchInput.lookDeltaY;
      game.feedMobileInput({
        moveX: touchInput.moveX,
        moveZ: touchInput.moveZ,
        lookDeltaX: touchInput.lookDeltaX,
        lookDeltaY: touchInput.lookDeltaY,
        fire: touchInput.fireHeld,
        firePressed: touchInput.firePressed,
        jump: touchInput.jumpQueued,
        reload: touchInput.reloadQueued,
        crouch: touchInput.crouchHeld,
      });
      touchInput.consumeFrame();

      // Update button visual feedback
      mobileTouchHud?.updateFireVisual(touchInput.fireHeld);
      mobileTouchHud?.updateCrouchVisual(touchInput.crouchHeld);

      // Hide touch controls during death/pause
      const touchVisible = !game.getIsDead() && !simulationSuspended;
      mobileTouchHud?.setVisible(touchVisible);
    }

    // Freeze game input when pause menu or overlays are open (death-freeze is managed inside Game.ts)
    if (simulationSuspended) {
      game.setFreezeInput(true);
    } else if (!game.getIsDead() && !inputFrozen) {
      game.setFreezeInput(false);
    }
    // Freezing input alone only stops the *player* acting. Enemies, weapon
    // timers and buff durations run off the simulation clock, so a paused game
    // has to advance that clock by zero or the player is shot dead while the
    // pause menu is up. UI/overlay animation keeps the real dt below.
    // Count active combat only. Never process a shot beyond the official deadline.
    const simDt = simulationSuspended ? 0 : assault && !game.course ? Math.min(dt, ASSAULT_DURATION_S - runActiveTimeS) : dt;
    if (simDt > 0 && !game.getIsDead() && !roundEndShowing) {
      runActiveTimeS += simDt;
      if (assault && !game.course && ASSAULT_DURATION_S - runActiveTimeS < 1e-8) runActiveTimeS = ASSAULT_DURATION_S;
      sharedChampionRunLifecycle.beginActiveFrame(simDt);
    } else {
      sharedChampionRunLifecycle.endActiveFrame();
    }
    const beforeMove = game.getPlayerPosition();
    // Finish the last shot on the intermission clock. This never advances
    // input, AI, score, pickups or buff timers, and pausing stops both clocks.
    const visualDt = intermissionSuspended && !overlaySuspended ? dt : simDt;
    const debrisDt = visualDt * (buffManager.isBuffActive("bullet_time") ? gameplayTuning.buffs.enemyTimeScale : 1);
    buffImpactFx.update(visualDt, debrisDt);
    if (!buffManager.isBuffActive("vampire")) previousHealth -= game.decayOverheal(simDt);
    incomingDirection = undefined;
    game.update(simDt);
    // Count actual HP lost after shields and before the killing shot's heal.
    // The visible hit feedback below still follows the final health change.
    const lost = previousHealth - game.getPlayerHealth();
    if (simDt > 0 && lost > 0 && !respawnInProgress) {
      if (session) session.controller.metrics.damageTaken += lost;
      else if (reportGameplay) damageTaken += lost;
      lastDamageCause = "enemy-fire";
    }
    if (renderFrame && !shotActive && projectiles) incoming.draw(projectiles.active, game.camera, reducedMotion.matches);
    if (!deterministicQa && !shotActive && !mobile && !reducedMotion.matches) {
      game.breezeTime.value += simDt;
    }
    // Enemy shots and the player's killing shot can resolve in the same frame.
    // Apply earned sustain after incoming damage so healing is not silently
    // lost against the pre-damage health cap; lethal damage still ends the run.
    if (pendingKillHeal > 0) {
      const vampire = buffManager.isBuffActive("vampire");
      const restored = game.restorePlayerHealth(pendingKillHeal, vampire);
      if (vampire && !game.getIsDead()) {
        siphon.collect(siphonSources, restored, game.camera);
        if (restored > 0) {
          buffVignette.heal();
          viewModel?.onBuffEvent?.("heal");
          weaponAudio.playBuffImpact("siphon");
        }
      }
      siphonSources.length = 0;
      pendingKillHeal = 0;
    }
    if (pendingKillReserveAmmo > 0) {
      game.grantWeaponReserveAmmo(pendingKillReserveAmmo);
      pendingKillReserveAmmo = 0;
    }
    if (intermissionSuspended && !overlaySuspended && !game.getIsDead()) {
      roundEndElapsedS += dt;
      waveTransitionedThisFrame = game.updateWaveTransition(dt);
    } else if (roundEndShowing && !overlaySuspended && !game.getIsDead()) {
      // A future profile may explicitly opt into a live intermission.
      // EnemyManager's normal update owns the countdown in that mode, so only
      // track elapsed time here and avoid advancing the transition twice.
      roundEndElapsedS += dt;
    }
    drainCombatFeedback();
    const course = game.course;
    if (course && simDt > 0) {
      const priorPursuits = course.pursuitsWon;
      const hunts = course.huntResults.length;
      advanceCourse(game, buffManager, runStats);
      runActiveTimeS = course.elapsedS;
      if (session) {
        const { moments, clockTick } = session.controller;
        session.controller.metrics.huntMisses = course.huntMisses;
        moments.update(clockTick, runStats.score, course.overtime, session.personalTarget, session.worldTarget, session.ranked);
        if (course.pursuitsWon > priorPursuits) moments.pursuit(clockTick, true);
        else if (course.huntResults.length > hunts && course.huntResults.at(-1)?.points === 100) moments.pursuit(clockTick, false);
      }
      if (course.overtime === 1 && course.elapsedS === SPRINT_SECONDS) session?.bankSprint(runStats.score);
    }
    sharedChampionRunLifecycle.endActiveFrame();

    const currentHealth = game.getPlayerHealth();
    const aliveNow = !runEnded();
    const survived = assaultExpired() && !game.getIsDead();
    if (!aliveNow && wasAlive) {
      siphon.clear();
      buffTextHud.clear();
      lastRunScore = normalizeScoreValue(runStats.score);
      const nextBestScore = buffTest ? bestScore : Math.max(bestScore, lastRunScore);
      const deathCause = survived ? "unknown" : lastDamageCause ?? "unknown";
      const publicRunActiveTimeS = Math.round(Math.max(0, runActiveTimeS) * 10) / 10;
      const sharedChampionRunCompletion = scoreSubmission
        ? null
        : sharedChampionRunLifecycle.complete();
      const sharedChampionRunSummary = createSharedChampionRunSummary(
        sharedChampionRunCompletion,
        deathCause,
      );
      // A previous positive best in this tab is a return signal, never a
      // player identifier or a count of unique people.
      if (reportGameplay && sharedChampionRunCompletion) sharedChampionRunSummary.play = {
        attempt: Math.min(attempt, 65_535), damageTaken: Math.round(damageTaken),
        returning: returningToBoard, improved: lastRunScore > bestScore,
      };
      lastRunSummary = {
        kit: describeKit(kit),
        survivalTimeS: publicRunActiveTimeS,
        kills: runStats.kills,
        headshots: runStats.headshots,
        shotsFired: runStats.shotsFired,
        shotsHit: runStats.shotsHit,
        accuracy: runStats.accuracy,
        finalScore: lastRunScore,
        bestScore: normalizeScoreValue(nextBestScore),
        ...(assault ? { endReason: survived ? "time-up" : "death" } as const : {}),
        ...(course ? {
          sprintScore: course.sprintScore ?? runStats.score, overtime: course.overtime, hunts: course.hunts,
          overtimeKills: course.overtimeKills, overtimeGoal: course.overtimeGoal,
          pursuitsTried: course.pursuitsTried, pursuitsWon: course.pursuitsWon,
          cacheShots: buffManager.cacheOutcomes.filter(o => o.choice === "shoot").length,
          cacheWalks: buffManager.cacheOutcomes.filter(o => o.choice === "walk").length,
          huntResults: course.huntResults, pace: course.splits,
        } : {}),
        ...(!survived ? { deathCause } : {}),
      };
      if (nextBestScore > bestScore) {
        bestScore = lastRunScore;
        writeBestScore(scoreStorageKey, bestScore, runtimeParams.playerName);
        pauseMenu.setSessionBest(bestScore, runtimeParams.playerName);
      }
      scoreSubmission ??= session ? session.verify(lastRunSummary) : finalizeSharedChampionRun({
        sharedChampionRunSummary,
        runCompletion: sharedChampionRunCompletion,
        localScore: lastRunScore,
      });
    }
    wasAlive = aliveNow;
    updateBootTextureTelemetry();

    // ── Health tracking & hit vignette ───────────────────────────────────────
    if (currentHealth < previousHealth) {
      renderer.markCombat();
      hitVignette.triggerHit(previousHealth - currentHealth);
      pushPublicFeedback({
        type: "damage-taken",
        amount: Math.max(1, Math.round(previousHealth - currentHealth)),
        ...(incomingDirection ? { direction: incomingDirection } : {}),
      });
    }
    previousHealth = currentHealth;
    hitVignette.setHealth(currentHealth);

    // AI hearing keeps the gameplay cadence. Local audio and the hands follow
    // actual travel, including sliding along walls and coming to a full stop.
    const grounded = game.getGrounded();
    const playerCrouched = game.isPlayerCrouched();
    const playerPosition = game.getPlayerPosition();
    weaponAudio.updateAmbient(mapAssets.blockout, playerPosition.x, playerPosition.z);
    if (simDt > 0) {
      const stepInterval = playerGait.update(
        playerPosition.x - beforeMove.x, playerPosition.z - beforeMove.z,
        game.getYawPitchDeg().yaw * Math.PI / 180, simDt, grounded, game.getUnblockedSpeedMps(),
      );
      const speedMps = playerGait.stepSpeedMps;
      if (speedMps > 0.5) {
        hearingTimerS -= simDt;
        if (hearingTimerS <= 0) {
          hearingTimerS = speedMps > 4.5 ? 0.45 : 0.65;
          game.reportPlayerFootstep(speedMps, playerCrouched);
        }
      } else {
        hearingTimerS = 0;
      }

      if (stepInterval > 0) {
        viewModel?.onFootstep?.(stepInterval);
        const volume = playerCrouched ? gameplayTuning.enemy.perception.hearing.crouchRangeMultiplier : 1;
        weaponAudio.playFootstep(Math.min(1, playerGait.stepSpeedMps / 6) * volume, footingAt(mapAssets.blockout, playerPosition));
      }
    }

    // ── Wave timing & round-end screen ───────────────────────────────────────
    if (simDt > 0 && !game.getIsDead() && !roundEndShowing && !waveTransitionedThisFrame) {
      waveElapsedS += simDt;
    }
    const allDead = !assault && game.getAllEnemiesDead();
    if (allDead && !roundEndShowing && !game.getIsDead()) {
      // First frame all enemies are dead — show the round-end screen with stats
      roundEndShowing = true;
      roundEndElapsedS = 0;
      pushPublicFeedback({ type: "wave-complete" });
    }
    if (roundEndShowing && gameplayTuning.flow.showRoundSummary) {
      if (roundEndScreen.root.hidden && roundEndElapsedS >= 0.5) {
        roundEndScreen.show(waveElapsedS, game.getWaveNumber(), {
          ...runStats.wave,
          runTotal: runStats.score,
          totalEnemies: getWaveEnemyCount(game.getWaveNumber()),
        }, buffManager.getNextWaveBuffs(), game.getOvershield(), buffManager.getBerserkerKills());
      }
      const countdown = game.getWaveCountdownS() ?? 0;
      const skipAfterS = gameplayTuning.flow.skipAvailableAfterS;
      roundEndScreen.update(
        countdown,
        skipAfterS !== null && roundEndElapsedS >= skipAfterS,
      );
    }

    const assaultStatus = assault ? game.getAssaultStatus() : null;
    const finishing = !aliveNow && !deathScreen.isVisible() && !respawnInProgress;
    if (finishing) {
      agentProgress?.stop();
      if (gameplayTuning.flow.deathRestart.releasePointerLock) pointerLock?.release();
      deathScreen.show({
        playerName: runtimeParams.playerName,
        finalScore: runStats.score,
        submission: scoreSubmission ?? Promise.resolve("unconfirmed"),
        ...(assaultStatus ? { stage: assaultStatus.stage, survived, overtime: course?.overtime ?? 0 } : {
          waveReached: game.getWaveNumber(),
          wavesCleared: Math.max(0, game.getWaveNumber() - 1),
        }),
        kills: lastRunSummary?.kills ?? runStats.kills,
        headshots: lastRunSummary?.headshots ?? runStats.headshots,
        accuracy: lastRunSummary?.accuracy ?? 0,
        activeTimeS: lastRunSummary?.survivalTimeS ?? runActiveTimeS,
      });
      if (session && lastRunSummary && scoreSubmission) {
        session.review(lastRunSummary, scoreSubmission, () => {
          if (disposed || signal.aborted) return;
          deathScreen.hide();
          deathScreen.onRespawn?.();
        }, lastRunSummary.pace);
      }
    }

    const overviewCamera = game.camera.position.y > OVERVIEW_VIEWMODEL_DISABLE_HEIGHT_M;
    viewModelVisible = Boolean(viewModelEnabled && viewModel && !overviewCamera);
    const precise = game.hasFirstShotAccuracy();
    if (precise !== preciseCrosshair) {
      preciseCrosshair = precise;
      crosshair.classList.toggle("precise", precise);
    }
    if (assaultStatus) scoreHud.setAssault(assaultStatus.stage, assaultStatus.alive, assaultStatus.callRemainingS);
    else scoreHud.setWave(game.getWaveNumber(), game.getRemainingEnemies());
    if (session && course && aliveNow && (renderFrame || course.elapsedS % 1 === 0)) {
      const split = Math.floor(course.elapsedS);
      const prior = session.paceAt(split);
      agentProgress?.showMoment(session.controller.moments.caption(session.controller.clockTick));
      scoreHud.setAgentStatus({
        score: runStats.score, ranked: session.ranked, personalBest: session.personalTarget,
        ...(!session.ranked && { trainingBest: session.trainingBest?.score ?? null }),
        worldRecord: session.worldTarget, hasWorldReference: session.hasWorldReference,
        paceDelta: prior == null ? null : course.currentSplit - prior,
        cache: buffManager.cacheOffer, pursuit: course.pursuitStatus(playerPosition), pursuitArmed: session.controller.pursuitArmed,
        sprintScore: course.sprintScore, sprintVerified: session.sprintVerified,
        overtimeTarget: OVERTIME_TARGET, overtime: course.overtime, overtimeKills: course.overtimeKills,
        overtimeGoal: course.overtimeGoal, hunt: course.hunt(playerPosition, game.getYawPitchDeg().yaw),
      });
    }
    syncHudVisibility(overviewCamera);
    if (!overviewCamera) {
      const ammoSnap = game.getAmmoSnapshot();
      ammoHud.update(ammoSnap, gameplayTuning.buffs.freeReloads && buffManager.isBuffActive("unlimited_ammo"));
      healthHud.update({
        health: currentHealth,
        maxHealth: gameplayTuning.player.economy.maxHealth,
        overhealCap: gameplayTuning.buffs.vampireMaxHealth,
        overshield: game.getOvershield(),
      }, dt);
      mobileFlashUpdate?.(dt, currentHealth, ammoSnap.mag);
    }

    // ── Buff system per-frame update ──────────────────────────────────────────
    // simDt: buff durations are gameplay state and must not burn down while paused.
    buffManager.update(simDt, playerPosition);
    const slow = buffManager.isBuffActive("bullet_time");
    if (slow || timeDilation > 0) {
      timeDilation = reducedMotion.matches ? Number(slow)
        : Math.max(0, Math.min(1, timeDilation + simDt * (slow ? 5 : -4)));
      renderer.setTimeDilation(timeDilation);
    }
    const nearby = slow && !!projectiles?.active.some(round => round.position.distanceToSquared(game.camera.position) < 2.5 ** 2);
    if (nearby && !nearSlowRound) buffVignette.nearPass();
    nearSlowRound = nearby;
    const lock = buffManager.isBuffActive("aimbot") ? game.getTrackedHead() : null;
    const acquired = !!lock && (!lockVisible || lastLock.distanceToSquared(lock) > .64);
    buffVignette.lock(!!lock, acquired);
    if (lock) {
      if (acquired) buffImpactFx.lock(lock);
      lastLock.copy(lock);
    }
    lockVisible = !!lock;
    // Iron Skin lasts until broken: once damage empties the shield, end it.
    if (buffManager.isBuffActive("health_boost") && game.getOvershield() <= 0) {
      buffManager.consumeBuff("health_boost");
    }
    const activeBuffs = buffManager.getActiveBuffs();
    if (timerExtension > 0) {
      const kills = buffManager.getBerserkerKills();
      buffVignette.extend(kills);
      weaponAudio.playBuffImpact("extend", kills);
    }
    const shield = game.getOvershield();
    const maxHp = gameplayTuning.player.economy.maxHealth;
    const buffState = activeBuffs.length ? {
      bloodlustIntensity: game.getBloodlustIntensity(),
      rpm: game.getBloodlustRpm(), rushS: game.getRushRemainingS(),
      steady: game.getSteadyFireProgress(), berserkerKills: buffManager.getBerserkerKills(),
      vampireHeal: killRecovery(game, true, gameplayTuning),
      fixedBerserker: buffManager.berserkerWindowFixed,
      managedAgent: !!session,
      strafe: playerGait.rightMps / Math.max(1, playerGait.speedMps),
      shield: shield / gameplayTuning.buffs.shieldHealth,
      bonusHp: Math.max(0, currentHealth - maxHp) / (gameplayTuning.buffs.vampireMaxHealth - maxHp),
    } : undefined;
    if (aliveNow) buffTextHud.update(activeBuffs, shield, simDt, timerExtension, buffState);
    timerExtension = 0;
    const rushing = buffManager.isBuffActive("speed_boost") && playerGait.speedMps > 1;
    const audible = simDt > 0 && !game.getIsDead() && !overviewCamera;
    weaponAudio.setBuffMotion(audible && rushing, audible && buffManager.isBuffActive("bullet_time"));
    const weaponAmmo = game.getAmmoSnapshot();
    godShield.update(simDt, game.camera.rotation.y, renderFrame);
    buffVignette.update(simDt, playerGait.speedMps, weaponAmmo.reloading, renderFrame, buffState);
    if (renderFrame && simDt > 0) {
      const orb = !overviewCamera && aliveNow && !weaponAmmo.reloading ? visibleAimedOrb() : null;
      if (orb) {
        // Keep enemy faces and nameplates above the pickup unobstructed.
        orbCenter.y -= .55;
        buffTextHud.focus(orb, simDt, 50 - 50 * orbCenter.project(game.camera).y);
      } else {
        buffTextHud.focus(null, 0);
      }
    }

    // ── Timer: pause while dead, round-end showing, or the game is paused ────
    if (game.getIsDead() || roundEndShowing || simulationSuspended) {
      timerHud.pause();
    } else {
      timerHud.start();
    }
    pointerLockBannerGraceMs = Math.max(0, pointerLockBannerGraceMs - clampedMs);
    const docWithWebkitFullscreen = document as Document & { webkitFullscreenElement?: Element | null };
    const fullscreenElement = document.fullscreenElement ?? docWithWebkitFullscreen.webkitFullscreenElement ?? null;
    const chromeBannerLikelyVisible = pointerLockBannerGraceMs > 0 || Boolean(fullscreenElement);
    timerHud.setChromeBannerClearance(chromeBannerLikelyVisible);
    if (assault) timerHud.countdown(course?.timeLeft ?? (ASSAULT_DURATION_S - runActiveTimeS), course?.overtime);
    else timerHud.update(dt);

    // ── Always-on effects ────────────────────────────────────────────────────
    fadeOverlay.update(dt);
    hitVignette.update(overlaySuspended ? 0 : dt, game.camera.rotation.y, renderFrame,
      game.getOvershield() / gameplayTuning.buffs.shieldHealth);
    deathScreen.update(dt);
    scoreHud.update(dt);
    killFeed.update(dt);
    headshotBanner.update(dt);
    hitMarker.update(dt);
    damageNumbers.update(dt);
    bulletHoles?.update(debrisDt);

    // Reuse the last paused pose until a resize, restore or resume. A live
    // minimized Agent still advances weapons and animations on every tick.
    const frozenPose = overlaySuspended && pausedFramePresented && !renderFrame;
    if (viewModel && !frozenPose) {
      viewModel.setFrameInput(playerGait.speedMps, grounded, swayMouseDeltaX, swayMouseDeltaY,
        playerGait.rightMps, playerGait.forwardMps, game.getPlayerVelocity().y);
      viewModel.setAmmoState?.(weaponAmmo);
      // Finish the last kill's hand reactions during intermission. Buff time,
      // streak progress and overheal still use the simulation clock.
      viewModel.setBuffGlow?.(buffVignette.dominantType, buffVignette.glowPulse, visualDt);
      viewModel.setWorldLighting?.(game.sampleViewModelLighting(viewModelLighting));
      viewModel.updateFromMainCamera(game.camera, visualDt);
      buffTransfer?.update(visualDt, game.camera);
      const flash = viewModel.getMuzzleFlash?.(muzzleWorldOffset) ?? 0;
      muzzleWorldLight.intensity = flash * 10;
      if (flash > 0) muzzleWorldLight.position.copy(game.camera.position).add(muzzleWorldOffset);
      const weaponDebug = viewModel.getAlignmentSnapshot();
      game.setWeaponDebugSnapshot(weaponDebug.loaded, weaponDebug.dot, weaponDebug.angleDeg);
    } else if (!viewModel) {
      game.setWeaponDebugSnapshot(false, -1, 180);
    }
    swayMouseDeltaX = 0;
    swayMouseDeltaY = 0;

    siphon.update(visualDt, game.camera, renderFrame, viewModelVisible ? viewModel : null);
    // A kill can win on the exact closing tick, including a tick between
    // normal draws. Capture the actual shot before the recap starts playing.
    const closingFrame = session && finishing && !reducedMotion.matches && agentViewActive() &&
      graphics.renderer && renderer.isFrameReady();
    if (renderFrame || closingFrame) {
      const active = !simulationSuspended && aliveNow && !roundEndShowing;
      if (session && active) drawSpectatorView();
      else renderFrameNow(active || (startCountdownS > 0 && !overlaySuspended) ? startCountdownS : null);
      if (closingFrame) captureSpectatorFrame();
      // Count submitted live frames, including any missed refreshes between
      // them. Simulation time is capped, and manual QA advances its own clock.
      if (options.live && renderer.hasWebGL && document.visibilityState === "visible") {
        const now = performance.now();
        if (lastSubmittedAtMs !== null && now > lastSubmittedAtMs) {
          const elapsed = now - lastSubmittedAtMs;
          perfMsPerFrame = perfMsPerFrame > 0 ? perfMsPerFrame * 0.9 + elapsed * 0.1 : elapsed;
          perfFps = 1000 / perfMsPerFrame;
        }
        lastSubmittedAtMs = now;
        performanceReport?.frame(active ? now : null, renderer.getCurrentPixelRatio());
      }
      const perfInfo = renderer.getPerfInfo();
      perfDrawCalls = perfInfo.drawCalls;
      perfTriangles = perfInfo.triangles;
      perfGeometries = perfInfo.geometries;
      perfTextures = perfInfo.textures;
      qaAssetTracker?.recordRenderedFrame(perfInfo.textures);
      qaRenderedFrameCounter += 1;
    }

    if (renderFrame && perfHud.isVisible()) {
      const buffPerf = buffManager.getPerfSnapshot();

      scenePerfSampleElapsed += clampedMs;
      if (scenePerfSampleElapsed >= PERF_SCENE_SAMPLE_INTERVAL_MS) {
        scenePerfSnapshot = collectScenePerfSnapshot(game.scene, viewModel?.viewModelScene ?? null);
        scenePerfSampleElapsed = 0;
      }

      perfHud.update({
        fps: perfFps,
        msPerFrame: perfMsPerFrame,
        drawCalls: perfDrawCalls,
        triangles: perfTriangles,
        geometries: perfGeometries,
        textures: perfTextures,
        materials: scenePerfSnapshot.materials,
        instancedMeshes: scenePerfSnapshot.instancedMeshes,
        instancedInstances: scenePerfSnapshot.instancedInstances,
        dpr: renderer.getCurrentPixelRatio(),
        dprCap: renderer.getPixelRatioCap(),
        debugEnabled: runtimeParams.debug,
        orbCount: buffPerf.orbCount,
        orbCapacity: buffPerf.orbCapacity,
        orbSpawnMs: buffPerf.orbSpawnMs,
        orbUpdateMs: buffPerf.orbUpdateMs,
      });
    } else if (renderFrame) {
      // Sample immediately when the HUD is re-enabled.
      scenePerfSampleElapsed = PERF_SCENE_SAMPLE_INTERVAL_MS;
    }
    if (renderFrame) {
      recordCpuFrameSample(performance.now() - cpuFrameStartedAtMs);
    }
    qaFrameCounter += 1;
    qaLastFrameAt = Date.now();
  };

  const advanceSimulation = (ms: number, options: { renderFrame?: boolean } = {}): void => {
    const frameMs = 1000 / 60;
    let remaining = Math.max(0, ms);

    if (remaining === 0) {
      step(0, options);
      return;
    }

    while (remaining > 0) {
      const nextStep = Math.min(frameMs, remaining);
      remaining -= nextStep;
      // Keep every simulation/animation step, but present only the final state.
      // advanceTime(500) previously submitted 30 full map renders synchronously.
      step(nextStep, { renderFrame: options.renderFrame !== false && remaining <= 0 });
    }
  };

  let lastAgentRenderTime = 0;
  let manualRenderPending = 0;
  let manualRenderQueue = Promise.resolve();
  const queueManualRender = (update: () => void): Promise<void> => {
    manualRenderPending += 1;
    const next = manualRenderQueue.then(async () => {
      await renderer.waitForFrameReady();
      if (!disposed && runtimeActive) update();
    }).finally(() => { manualRenderPending -= 1; });
    // The caller receives failures; a failed request must not poison later ones.
    manualRenderQueue = next.catch(() => {});
    return next;
  };
  let consecutiveFrameErrors = 0;
  let agentTimerId: number | null = null;
  let agentMinimized = session?.minimized ?? false;
  let paintOnReply = false;
  const agentViewActive = () => !agentMinimized && !agentVideoLost && !document.hidden;
  const stepAgent = (ms: number, renderFrame: boolean) => step(ms, { renderFrame, live: true });
  const onDecision = () => {
    const draw = paintOnReply && agentViewActive() && manualRenderPending === 0 && renderer.isFrameReady();
    paintOnReply = false;
    if (wakeAgent(draw)) lastAgentRenderTime = previousFrameTime;
  };
  const readyForInput = () => {
    if (!session || runEnded() || respawnInProgress) return true;
    if (game.course && session.waitingForHandoff(game.course.elapsedS, restartAfterWarmup)) return false;
    const watching = agentViewActive() && performance.now() - previousFrameTime < 75;
    return session.controller.ready(publicObserveState, action => game.applyAgentAction(action), onDecision,
      watching ? agentClock?.nextTickMs : undefined);
  };
  function restartAfterWarmup() {
    if (disposed || signal.aborted || session?.ended) return;
    // A partial demonstration is never a personal best, an episode or a
    // scored attempt. Use the existing local reset without reloading Bazaar.
    deathScreen.hide();
    deathScreen.onRespawn?.();
  }
  const wakeAgent = (draw: boolean): boolean => {
    if (session?.ended || !agentClock || !runtimeLoopStarted || disposed || consecutiveFrameErrors >= MAX_CONSECUTIVE_FRAME_ERRORS) return false;
    const render = draw && agentViewActive();
    // A strategy edit can leave the result on screen for minutes. Only
    // redraw on resize or restore, never replay elapsed review time.
    if (deathScreen.isSettled()) {
      if (!render || pausedFramePresented) return false;
      step(0, { renderFrame: true });
      return true;
    }
    const drawn = agentClock.advance(performance.now(), render, stepAgent, managed ? readyForInput : undefined);
    // Never start GPU work between asking the SDK and processing its reply.
    // A cold shader compilation can otherwise consume the decision deadline.
    if (!drawn && render && session && !respawnInProgress && !runEnded()) {
      if (session.controller.awaitingReply) {
        paintOnReply = true;
        return false;
      }
      // The clock may be between steps or showing the approach to a shot.
      // Draw the current view without ticking physics, ammo or the driver.
      drawSpectatorView();
      return true;
    }
    return drawn;
  };
  // A minimized Chromium window can keep reporting "visible". The SDK also
  // wakes a throttled page. Only the local clock can earn simulation ticks.
  const onAgentMinimized = (event: Event): void => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "boolean") return;
    if (headlessAgent || event.detail === agentMinimized) {
      if (!agentViewActive() || performance.now() - previousFrameTime >= 75) wakeAgent(false);
      return;
    }
    agentMinimized = event.detail;
    if (agentMinimized) session?.highlights.clear();
    session?.controller.breakPresentation();
    paintOnReply = false;
    session?.controller.settleView();
    pausedFramePresented = false;
    renderer.resetFrameTiming();
    lastSubmittedAtMs = null;
    perfMsPerFrame = 0;
    perfFps = 0;
    lastAgentRenderTime = 0;
  };
  // Losing the window can leave the scene visible and ticking. This also
  // covers a launch that finished while the player was on another tab.
  function pauseIfAway(): void {
    if (!liveHuman || (document.visibilityState === "visible" && document.hasFocus())) return;
    pointerLock?.release();
    touchInput?.setCaptureEnabled(false);
    if (!game.getIsDead() && !respawnInProgress) pauseMenu.show();
  }
  const onVisibilityModeChange = (): void => {
    paintOnReply = false;
    session?.controller.breakPresentation();
    session?.controller.settleView();
    pauseIfAway();
    pausedFramePresented = false;
    renderer.resetFrameTiming();
    performanceReport?.frame(null);
    lastSubmittedAtMs = null;
    perfMsPerFrame = 0;
    perfFps = 0;
    previousFrameTime = performance.now();
    lastAgentRenderTime = 0;
    // Reset mobile touch state — browser drops touch events when app is backgrounded
    touchInput?.resetState();
    // Never reset the agent simulation clock at a visibility transition.
    wakeAgent(false);
  };

  const animate = (time: number): void => {
    if (disposed) return;
    // isContextLost can turn true before the browser posts the loss event.
    if (!agentVideoLost && renderer.isContextLost()) {
      onGraphicsLost();
      if (!agentVideoLost) return;
    }
    // An unchanged CSS viewport can move between screens without a resize event.
    if (autoDesktop && viewportDpr !== window.devicePixelRatio) syncViewportNow();
    const deltaMs = time - previousFrameTime;
    previousFrameTime = time;
    // Draw once without nameplates behind the pause menu. The DOM, input
    // and UI timers still run, and resizing invalidates the frozen canvas.
    const paused = assault ? deathScreen.isSettled() : pauseMenu.isVisible();
    const shouldRender = (!paused || !pausedFramePresented)
      && (!assault || lastAgentRenderTime === 0 || time - lastAgentRenderTime >= agentRenderIntervalMs - .35);
    // The frame is re-armed in `finally`. Re-arming only after step() returned
    // meant a single uncaught exception anywhere in the simulation permanently
    // killed the loop: the game froze mid-run with no message and no recovery.
    // A repeatedly-throwing frame is surfaced and then given up on rather than
    // spinning silently forever.
    try {
      // Keep simulation/UI updates running while a software GPU completes its
      // previous draw. Submitting more frames can wedge the browser command queue.
      const renderFrame = shouldRender && (!agentClock || agentViewActive()) && manualRenderPending === 0 && renderer.isFrameReady();
      const drawn = agentClock ? wakeAgent(renderFrame) : renderFrame;
      if (!agentClock) step(deltaMs, { renderFrame, live: true });
      if (drawn) {
        paintOnReply = false;
        lastAgentRenderTime = time;
        pausedFramePresented = paused;
        if (paused) {
          renderer.resetFrameTiming();
          lastSubmittedAtMs = null;
        }
      }
      consecutiveFrameErrors = 0;
    } catch (error) {
      consecutiveFrameErrors += 1;
      console.error(`[runtime:loop] frame failed (${consecutiveFrameErrors})`, error);
      if (consecutiveFrameErrors === 1) {
        appendWarning(
          `The game hit an unexpected error and may behave oddly. Reload if it does not recover.\n${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (consecutiveFrameErrors >= MAX_CONSECUTIVE_FRAME_ERRORS) {
        performanceReport?.loopStopped();
        if (driverSetup) session?.stop("Game loop stopped after repeated frame failures.");
        appendWarning("Stopping the game loop after repeated errors. Please reload the page.");
        console.error("[runtime:loop] giving up after repeated frame failures");
        return;
      }
    } finally {
      if (!disposed && consecutiveFrameErrors < MAX_CONSECUTIVE_FRAME_ERRORS) {
        rafId = window.requestAnimationFrame(animate);
      }
    }
  };

  const onDesktopKeyDown = (e: KeyboardEvent): void => {
    if (controlMode !== "human" || e.repeat || game.getIsDead() || inputFrozen) return;
    if (buffTest && e.code === "KeyB" && !e.altKey && !e.metaKey && !e.ctrlKey && !pauseMenu.isVisible()) {
      pointerLock?.release();
      pauseMenu.showBuffPicker();
      return;
    }
    if (e.code !== "Escape") {
      if (liveHuman && pointerLock && !pointerLock.isLocked() && !pauseMenu.isVisible()
        && !roundEndShowing && isMovementGesture(e)) pointerLock.requestLock();
      return;
    }
    if (pauseMenu.closeDetail()) return;
    if (pauseMenu.isVisible()) {
      pauseMenu.resume();
      return;
    }
    // With native capture the browser handles Escape via pointerlockchange.
    if (document.pointerLockElement !== renderer.canvas) {
      pointerLock?.release();
      pauseMenu.show();
    }
  };

  const attachRuntimeBindings = (): void => {
    if (runtimeBindingsAttached) return;
    runtimeBindingsAttached = true;
    if (!mobile) {
      window.addEventListener("keydown", onDesktopKeyDown);
    }
    if (liveHuman) window.addEventListener("blur", pauseIfAway);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibilityModeChange);
    if (session) {
      const onAgentViewRestored = () => {
        if (!agentVideoLost || disposed || renderer.isContextLost()) return;
        agentVideoLost = false;
        renderer.restoreAgentView();
        graphics.canvas.style.removeProperty("visibility");
        agentProgress?.setVideoInterrupted(false);
        onVisibilityModeChange();
      };
      graphics.canvas.addEventListener("webglcontextrestored", onAgentViewRestored);
      cleanup.push(() => graphics.canvas.removeEventListener("webglcontextrestored", onAgentViewRestored));
    }
    pointerLock?.init();
    touchInput?.init();
  };

  const readQaFramingSnapshot = () => {
    const visibleAnchorIds = collectVisibleAnchorIds(
      mapAssets.anchors.anchors,
      game.getRenderedAnchorIds(),
      game.scene,
      game.camera,
    );
    return {
      camera: {
        fovDeg: game.camera.fov,
        aspect: game.camera.aspect,
      },
      landmarks: collectLandmarkState(
        mapAssets.anchors.anchors,
        visibleAnchorIds,
        game.camera,
        renderer.getWidth(),
        renderer.getHeight(),
      ),
    };
  };
  let qaRevealFramingSnapshot: ReturnType<typeof readQaFramingSnapshot> | null = null;

  const beginReveal = (): void => {
    if (disposed) return;
    if (bootTelemetry.revealPhase === "active") return;
    syncViewportIfChanged();
    bootTelemetry.revealPhase = "revealing";
    if (deterministicQa) qaRevealFramingSnapshot = readQaFramingSnapshot();
    console.info("[runtime:boot] reveal started");
  };

  const activate = (fromLobby: boolean): void => {
    if (disposed || runtimeActive) return;
    syncViewportIfChanged();
    requireGraphics();
    runtimeActive = true;
    rotation.start();
    if (practiceKits) countdownHud.announce(kit);
    agentProgress?.start();
    session?.show();
    runtimeRoot.inert = false;
    runtimeRoot.style.visibility = "visible";
    runtimeRoot.style.pointerEvents = "auto";
    game.attachInputBindings();
    beginSharedChampionRun();
    bootTelemetry.revealPhase = "active";
    console.info("[runtime:boot] runtime active");
    attachRuntimeBindings();
    previousFrameTime = performance.now();
    lastAgentRenderTime = 0;
    onVisibilityModeChange();
    if (buffTest) pauseMenu.showBuffPicker();
    // Only the submitted lobby can hand off an active user gesture. A direct
    // link or a slower launch waits for a movement key or a canvas click.
    if (liveHuman && fromLobby && !pauseMenu.isVisible() && navigator.userActivation?.isActive) {
      pointerLock?.requestLock();
    }
    // Automated and agent runtimes drive the simulation directly and expect it live at activate.
    if (runtimeParams.controlMode === "human" && !deterministicQa && !buffTest) startCountdownS = 5;
    timerHud.start();
    if (!runtimeLoopStarted && !deterministicQa) {
      runtimeLoopStarted = true;
      if (agentClock) {
        agentClock.reset(performance.now());
        window.addEventListener("clawd:agent-minimized", onAgentMinimized);
        // A browser may suspend rAF while still reporting "visible". The
        // timer keeps unassisted games running; SDK wakes cover timer throttling.
        agentTimerId = window.setInterval(() => {
          const painting = agentViewActive() && performance.now() - previousFrameTime < 75;
          if (!deathScreen.isSettled() && (!managed || !painting)) wakeAgent(false);
        }, managed ? 50 : AGENT_WAKE_INTERVAL_MS);
      }
      rafId = window.requestAnimationFrame(animate);
    }
  };

  // A managed match has exactly one controller. Legacy manual inputs and
  // time stepping must not form a second, unrecorded control channel.
  if (managed) delete window.agent_apply_action;
  else window.agent_apply_action = (action: AgentAction) => {
    // Settle elapsed time with the previous held inputs before queueing a change.
    wakeAgent(false);
    if (runEnded()) return;
    const normalized = normalizeAgentAction(action);
    if (!normalized) return;
    pendingAgentActions.push(normalized);
  };
  const reportObservation = () => {
    const observation = publicObserveState();
    return enhanced ? controllerView(observation) : observation;
  };
  window.agent_observe = () => {
    wakeAgent(false);
    return JSON.stringify(reportObservation());
  };
  window.render_game_to_text = () => {
    qaStateSerializationInProgress = true;
    try {
      return JSON.stringify(isInternalDebugSurface ? state() : reportObservation());
    } finally {
      qaLastStateSerializationAt = Date.now();
      qaStateSerializationInProgress = false;
    }
  };
  if (!managed) window.advanceTime = async (ms: number) => {
    // At extreme magnitudes subtracting one frame no longer advances the loop.
    if (!Number.isFinite(ms) || ms > Number.MAX_SAFE_INTEGER) {
      throw new RangeError("Expected a finite simulation duration within the safe numeric range.");
    }
    if (!runtimeActive) return;
    const renderFrame = !deterministicQa && (runtimeParams.controlMode !== "agent" || document.visibilityState === "visible");
    if (!renderFrame) {
      advanceSimulation(ms, { renderFrame: false });
      return;
    }
    await queueManualRender(() => {
      advanceSimulation(ms, { renderFrame: true });
    });
  };
  // QA and perf probes for local development, deterministic QA and automated
  // clients (the Playwright harness); real players' browsers do not get them.
  if (!managed && (isInternalDebugSurface || deterministicQa || isAutomatedRuntime)) {
    window.__runtime_ready_state = () => ({
      mapLoaded: true,
      revealPhase: bootTelemetry.revealPhase,
      shotActive,
      shotId,
      qaCaptureReady: qaAssetTracker?.state().ready ?? true,
      qaAssetPlanHash: qaAssetPlan?.hash ?? null,
    });
    window.__debug_render_perf = () => ({
      ...renderer.getPerfInfo(),
      bootReadyMs: bootTelemetry.readyAtMs,
      cpuFrameMedianMs: cpuFrameMedianMs(),
      cpuFrameSampleCount: perfCpuFrameSamples.length,
      scene: collectScenePerfSnapshot(game.scene, viewModel?.viewModelScene ?? null),
    });
    window.__qa_performance_state = () => ({
      perf: {
        ...renderer.getPerfInfo(),
        fps: perfFps,
        msPerFrame: perfMsPerFrame,
        cpuFrameMedianMs: cpuFrameMedianMs(),
        cpuFrameSampleCount: perfCpuFrameSamples.length,
      },
      boot: { readyAtMs: bootTelemetry.readyAtMs },
    });
    window.__qa_render_frame = async () => {
      if (!runtimeActive) return;
      await queueManualRender(() => {
        advanceSimulation(0, { renderFrame: true });
      });
    };
    window.__qa_route_state = () => {
      const playerPosition = game.getPlayerPosition();
      const currentZone = findCurrentZone(
        mapAssets.blockout,
        playerPosition.x,
        playerPosition.y,
        playerPosition.z,
      );
      return {
        gameplay: { alive: !runEnded() },
        player: {
          pos: playerPosition,
          withinPlayableBounds: game.isPlayerWithinPlayableBounds(),
          zoneId: currentZone?.id ?? null,
          collision: game.getPlayerCollisionState(),
        },
      };
    };
  }
  if (deterministicQa) {
    window.__qa_framing_state = () => {
      const current = readQaFramingSnapshot();
      return {
        revealPhase: bootTelemetry.revealPhase,
        ...current,
        revealing: qaRevealFramingSnapshot,
      };
    };
  }
  if (!managed && (isInternalDebugSurface || deterministicQa || isAutomatedRuntime)) {
    window.__qa_heartbeat = () => {
      const now = Date.now();
      const staleAfterMs = deterministicQa ? 10_000 : 2_500;
      return {
        timestamp: now,
        frameCounter: qaFrameCounter,
        renderedFrameCounter: qaRenderedFrameCounter,
        runtimePhase: disposed ? "disposed" : bootTelemetry.revealPhase,
        mainLoopAdvancing: runtimeActive
          && !disposed
          && qaLastFrameAt !== null
          && now - qaLastFrameAt <= staleAfterMs,
        lastFrameAt: qaLastFrameAt,
        lastStateSerializationAt: qaLastStateSerializationAt,
        stateSerializationInProgress: qaStateSerializationInProgress,
        disposed,
        frozen: inputFrozen,
      };
    };
  }
  if (isInternalDebugSurface) {
    window.__debug_emit_combat_feedback = (payload: DebugCombatFeedbackPayload) => {
      enqueueDebugCombatFeedback(payload);
    };
    window.__debug_trigger_hit_vignette = (damage = 25) => {
      hitVignette.triggerHit(damage);
    };
    window.__debug_eliminate_all_bots = () => game.eliminateAllEnemiesForDebug();
    window.__debug_set_buff_orbs = (payload: DebugBuffOrbPayload) => {
      game.camera.getWorldDirection(debugBuffForwardScratch);
      return buffManager.debugSetOrbCount(
        Math.max(0, Math.floor(payload.count ?? 0)),
        game.getPlayerPosition(),
        debugBuffForwardScratch,
      );
    };
    window.__debug_set_buff_vignette = (payload: DebugBuffVignettePayload = {}) => {
      const action = payload.action ?? (payload.type ? "activate" : "clear");
      const exclusive = payload.exclusive !== false;
      const readState = () => {
        buffVignette.update(0);
        return {
          buffs: buffManager.getActiveBuffs().map((buff) => buff.type),
          visual: buffVignette.getDebugState(),
        };
      };
      if (action === "clear") {
        clearAllBuffRuntimeState();
        return readState();
      }

      const requestedType = payload.type;
      if (!requestedType || !isDebugBuffType(requestedType)) {
        return readState();
      }

      if (action === "deactivate") {
        buffManager.debugDeactivateBuff(requestedType);
        return readState();
      }

      if (exclusive) {
        clearAllBuffRuntimeState();
      }
      buffManager.debugActivateBuff(requestedType);
      return readState();
    };
    window.__debug_set_player_pose = (payload: { x: number; y: number; z: number; yawDeg?: number; pitchDeg?: number }) => {
      const yawRad = typeof payload.yawDeg === "number" ? (payload.yawDeg * Math.PI) / 180 : undefined;
      const pitchRad = typeof payload.pitchDeg === "number" ? (payload.pitchDeg * Math.PI) / 180 : undefined;
      game.debugSetPlayerPose({ x: payload.x, y: payload.y, z: payload.z }, yawRad, pitchRad);
    };
    window.__debug_reset_bot_knowledge = () => {
      game.resetBotKnowledgeForDebug();
    };
    window.__debug_suppress_bot_intel_ms = (durationMs: number) => {
      game.suppressBotIntelForDebug(durationMs);
    };
  }

  const teardown = (): void => {
    if (disposed) return;
    disposed = true;
    runtimeActive = false;
    sharedChampionRunLifecycle.cancelCurrent();
    if (document.pointerLockElement === renderer.canvas) document.exitPointerLock();

    window.cancelAnimationFrame(rafId);
    if (agentTimerId !== null) window.clearInterval(agentTimerId);
    window.removeEventListener("clawd:agent-minimized", onAgentMinimized);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("pagehide", teardown);
    window.removeEventListener("beforeunload", teardown);
    document.removeEventListener("visibilitychange", onVisibilityModeChange);
    delete window.agent_apply_action;
    delete window.agent_observe;
    delete window.render_game_to_text;
    delete window.__runtime_ready_state;
    delete window.__debug_render_perf;
    delete window.__qa_performance_state;
    delete window.advanceTime;
    delete window.__qa_render_frame;
    delete window.__qa_route_state;
    delete window.__qa_heartbeat;
    delete window.__qa_framing_state;
    delete window.__debug_emit_combat_feedback;
    delete window.__debug_trigger_hit_vignette;
    delete window.__debug_eliminate_all_bots;
    delete window.__debug_set_buff_orbs;
    delete window.__debug_set_buff_vignette;
    delete window.__debug_set_player_pose;
    delete window.__debug_reset_bot_knowledge;
    delete window.__debug_suppress_bot_intel_ms;

    if (!mobile) window.removeEventListener("keydown", onDesktopKeyDown);
    window.removeEventListener("blur", pauseIfAway);
    releaseResources(cleanup);
  };

  window.addEventListener("pagehide", teardown);
  window.addEventListener("beforeunload", teardown);

  console.info("[runtime:boot] bootstrap handle ready");

  return {
    teardown,
    getRootElement: () => runtimeRoot,
    beginReveal,
    activate,
  };
}
