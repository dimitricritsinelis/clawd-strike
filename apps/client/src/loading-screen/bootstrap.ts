import { parseLoadingUrlParams } from "../runtime/utils/UrlParams";
import { RUNTIME_TEXT_API_VERSION } from "../shared/runtimeTextApi";
import { humanMuted, setHumanMuted } from "../shared/humanSound";
import { LoadingAmbientAudio } from "./audio";
import {
  getLoadingScreenAmbientAudioSources,
  prepareLobbyBackground,
} from "./assets";
import { AGENT_ENDPOINT, type Standing } from "../../../shared/agentRanked";
import { rememberWorld } from "../agent/worldReference";
import type { LoadingAmbientAudioOptions } from "./audio";
import type { LoadingScreenHandoff, LoadingScreenInitialNameEntry, LoadingScreenMode, RuntimeLaunchSelection } from "./types";
import { createAgentBoard } from "./agentBoard";
import { createLobbyRecord } from "./record";
import { createLoadingScreenUI } from "./ui";
import { getSharedChampionSnapshot, loadSharedChampion } from "../shared/sharedChampionClient";
import {
  PUBLIC_AGENT_API_VERSION,
  PUBLIC_AGENT_CONTRACT,
} from "../../../shared/publicAgentContract";
import { isAutomatedClient, isInternalDebugSurface as resolveInternalDebugSurface } from "../shared/hostEnvironment";
import { resolveGameplayProfileIdentity } from "../../../shared/gameplayProfile";
import { isMobileDevice } from "../runtime/input/MobileDetect";

export type BootstrapLoadingScreenOptions = {
  handoff?: LoadingScreenHandoff;
  audio?: Partial<LoadingAmbientAudioOptions>;
  initialNameEntry?: LoadingScreenInitialNameEntry | RuntimeLaunchSelection | null;
};

export type LoadingScreenHandle = {
  teardown: () => void;
  setTransitioning: (active: boolean) => void;
  showBanner: (message: string) => void;
};

const DEFAULT_AUDIO: LoadingAmbientAudioOptions = {
  sources: getLoadingScreenAmbientAudioSources(),
  gain: 0.2,
  playFromSec: 0,
  loopStartSec: 0,
  loopEndSec: Number.POSITIVE_INFINITY,
  startDelayMs: 0,
};

const OVERLAY_FAILURE_BANNER = "Menu art unavailable";

export function bootstrapLoadingScreen(options: BootstrapLoadingScreenOptions = {}): LoadingScreenHandle {
  const isInternalDebugSurface = resolveInternalDebugSurface(import.meta.env.DEV, window.location.hostname);
  const { runtimeUrlIsAgent, audioForced } = parseLoadingUrlParams(window.location.search);
  const mobileDevice = isMobileDevice();
  const params = new URLSearchParams(location.search);
  const autoAgent = runtimeUrlIsAgent && !mobileDevice && (params.get("driver") === "1" || params.get("pilot") === "1");
  const loadingProfileResolution = resolveGameplayProfileIdentity({
    controlMode: runtimeUrlIsAgent ? "agent" : "human",
    isMobile: mobileDevice,
  });
  let loadingProfileIdentity = loadingProfileResolution.supported
    ? loadingProfileResolution.identity
    : resolveGameplayProfileIdentity({ controlMode: "human", isMobile: true }).identity;

  const loadingAmbient = new LoadingAmbientAudio({ ...DEFAULT_AUDIO, ...(options.audio ?? {}) });
  let disposed = false;
  let selectedMode: LoadingScreenMode | null = null;
  let selectedPlayerName: string = "";
  let sharedChampionSnapshot = getSharedChampionSnapshot(loadingProfileIdentity);
  let championLoadSerial = 0;
  let rankedBoard = false;
  const record = createLobbyRecord();
  const agentBoard = createAgentBoard();

  const resolveLoadingIdentity = (mode: LoadingScreenMode) => {
    const resolution = resolveGameplayProfileIdentity({
      controlMode: mode,
      isMobile: mobileDevice,
    });
    return resolution.supported
      ? resolution.identity
      : resolveGameplayProfileIdentity({ controlMode: "human", isMobile: true }).identity;
  };

  // Keep the public observation for the selected profile current even while the menu is open.
  const previewLoadingBoard = (mode: LoadingScreenMode, forceLoad = false, ranked = false): void => {
    // Managed launches go straight into the FPS. They need neither a lobby
    // snapshot nor a visit to the archived PostgreSQL board.
    if (autoAgent) return;
    const nextIdentity = resolveLoadingIdentity(mode);
    const identityChanged = nextIdentity !== loadingProfileIdentity;
    if (!identityChanged && !forceLoad && rankedBoard === ranked) return;
    rankedBoard = ranked;
    if (ranked) {
      loadingProfileIdentity = nextIdentity;
      sharedChampionSnapshot = { champion: null, status: "idle" };
      const serial = ++championLoadSerial;
      record.clear();
      agentBoard.show([], "Loading leaderboard…");
      void fetch(AGENT_ENDPOINT, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(6_000),
      })
        .then(async response => {
          if (!response.ok) throw new Error("Unavailable");
          const board: Standing = await response.json();
          rememberWorld(board);
          if (!disposed && serial === championLoadSerial) agentBoard.show(board.top);
        }).catch(() => {
          if (!disposed && serial === championLoadSerial) agentBoard.show([], "Leaderboard unavailable");
        });
      return;
    }

    loadingProfileIdentity = nextIdentity;
    sharedChampionSnapshot = getSharedChampionSnapshot(loadingProfileIdentity);
    record.update(loadingProfileIdentity.profileId, sharedChampionSnapshot);
    const requestSerial = ++championLoadSerial;
    void loadSharedChampion({ profileIdentity: loadingProfileIdentity }).then((snapshot) => {
      if (disposed || requestSerial !== championLoadSerial) return;
      sharedChampionSnapshot = snapshot;
      record.update(loadingProfileIdentity.profileId, snapshot);
    });
  };

  const ui = createLoadingScreenUI({
    onPauseAudio: () => loadingAmbient.pause(),
    onWarmupAudio: () => {
      if (disposed) return;
      if (loadingAmbient.isMuted()) return;
      void loadingAmbient.start();
    },
    onMuteToggle: () => {
      if (disposed) return;
      const nextMuted = !loadingAmbient.isMuted();
      if (!mobileDevice) setHumanMuted(nextMuted);
      loadingAmbient.setMuted(nextMuted);
      if (!nextMuted) {
        // User gesture: attempt playback immediately (or after configured delay).
        void loadingAmbient.start();
      }
      ui.setMuteState(loadingAmbient.isMuted());
      ui.flashMuteToggle();
    },
    onPreviewMode: (mode, ranked) => {
      if (disposed) return;
      previewLoadingBoard(mode, false, ranked || (mode === "agent" && autoAgent));
      options.handoff?.onPreviewMode?.(mode);
    },
    onSelectMode: (mode, playerName) => {
      if (disposed) return;
      selectedMode = mode;
      selectedPlayerName = playerName;
      const runtimeUrl = new URL(window.location.href);
      runtimeUrl.searchParams.set("mode", mode);
      if (playerName.trim().length > 0) {
        runtimeUrl.searchParams.set("name", playerName.trim());
      } else {
        runtimeUrl.searchParams.delete("name");
      }
      window.history.replaceState(window.history.state, "", `${runtimeUrl.pathname}${runtimeUrl.search}${runtimeUrl.hash}`);
      if (!loadingAmbient.isMuted()) {
        void loadingAmbient.start();
      }

      const transitionToGame = options.handoff?.transitionToGame;
      if (transitionToGame) {
        ui.setTransitioning(true);
        void transitionToGame({
          mode,
          playerName,
        });
        return;
      }

      ui.showBanner("Runtime unavailable");
    },
  });

  function teardown() {
    if (disposed) return;
    disposed = true;

    window.removeEventListener("pagehide", teardown);
    window.removeEventListener("beforeunload", teardown);

    ui.dispose();
    record.clear();
    agentBoard.dispose();
    loadingAmbient.stop();
  }

  window.addEventListener("pagehide", teardown);
  window.addEventListener("beforeunload", teardown);

  // Start muted for tooling-driven sessions (WebDriver, the Claude browser) and
  // for agent runs, so an LLM playtest never plays menu music at whoever is
  // watching. ?audio=1 forces it on, ?audio=0 forces it off. Real players match
  // none of these, so production behaviour is unchanged.
  const defaultMuted = audioForced === "1"
    ? false
    : audioForced === "0" || isAutomatedClient() || runtimeUrlIsAgent;
  const ambientMuted = mobileDevice || runtimeUrlIsAgent
    ? defaultMuted : humanMuted(defaultMuted, audioForced === "1" || audioForced === "0");
  loadingAmbient.setMuted(ambientMuted);
  ui.setMuteState(loadingAmbient.isMuted());
  ui.show();
  ui.setBackgroundReady(false);
  ui.setAssetReady(false);
  ui.setTransitioning(false);
  if (options.initialNameEntry) {
    ui.primeNameEntry(options.initialNameEntry);
  }

  void (async () => {
    const backgroundPreloadPromise = prepareLobbyBackground().then(() => {
      if (!disposed) ui.setBackgroundReady(true);
    });
    const mainMenuSurfacePromise = ui.prepareMainMenuSurface();
    // Queue the tiny text field before the map texture requests compete for
    // the browser's network and image decoder slots.
    void ui.prepareNameEntrySurface();

    const mainMenuReady = await mainMenuSurfacePromise;
    if (disposed) return;

    await backgroundPreloadPromise;
    if (disposed) return;
    if (!mainMenuReady) {
      console.warn("[loading-screen] main menu surface failed to resolve");
      ui.showBanner(OVERLAY_FAILURE_BANNER, { persist: true });
      return;
    }

    ui.setAssetReady(true);
    options.handoff?.onMenuReady?.();
  })();

  if (!rankedBoard) previewLoadingBoard(runtimeUrlIsAgent ? "agent" : "human", true, autoAgent);

  if (!ambientMuted) void loadingAmbient.start();

  window.agent_apply_action = (_action: unknown) => {
    // Runtime-only API. Loading screen intentionally ignores agent actions.
  };

  const publicObserveState = () => ({
    apiVersion: PUBLIC_AGENT_API_VERSION,
    contract: PUBLIC_AGENT_CONTRACT,
    mode: "loading-screen" as const,
    profile: loadingProfileIdentity,
    runtimeReady: false,
    gameplay: {
      alive: false,
      gameOverVisible: false,
    },
    health: null,
    ammo: null,
    score: {
      current: 0,
      best: 0,
      lastRun: null,
      scope: "browser-session" as const,
    },
    sharedChampion: sharedChampionSnapshot.champion,
    lastRunSummary: null,
    feedback: null,
    perception: { visibleTargets: [], movementBlocked: false },
  });

  window.agent_observe = () => JSON.stringify(publicObserveState());

  window.render_game_to_text = () => {
    if (!isInternalDebugSurface) {
      return JSON.stringify(publicObserveState());
    }

    const uiState = ui.getState();
    return JSON.stringify({
      apiVersion: RUNTIME_TEXT_API_VERSION,
      mode: "loading-screen",
      profile: loadingProfileIdentity,
      ui: {
        visible: true,
        startVisible: uiState.startVisible,
        backgroundReady: uiState.backgroundReady,
        assetsReady: uiState.assetsReady,
        nameEntryReady: uiState.nameEntryReady,
        infoReady: uiState.infoReady,
        transitioning: uiState.transitioning,
        muteState: loadingAmbient.isMuted() ? "muted" : "unmuted",
        messageVisible: uiState.bannerVisible,
        selectedMode,
        selectedPlayerName,
      },
      sharedChampion: sharedChampionSnapshot,
      gameplay: {
        active: false,
        reason: "runtime not bootstrapped yet",
      },
    });
  };

  return {
    teardown,
    setTransitioning(active) {
      if (disposed) return;
      ui.setTransitioning(active);
    },
    showBanner(message) {
      if (disposed) return;
      ui.showBanner(message, { persist: true });
    },
  };
}
