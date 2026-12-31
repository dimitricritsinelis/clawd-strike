import creditsUrl from "../../../THIRD_PARTY_NOTICES.md?url";
import "./styles.css";
import type { LoadingScreenHandle } from "./loading-screen/bootstrap";
import { bootstrapLoadingScreen } from "./loading-screen/bootstrap";
import type { RuntimeLaunchSelection } from "./loading-screen/types";
import { GRAPHICS_LOST, LaunchError, STARTUP_TIMEOUT } from "./runtime/bootstrap/launchError";
import { canReportPlay, PlayPerformance } from "./runtime/bootstrap/playPerformance";
import { isMobileDevice } from "./runtime/input/MobileDetect";
import type { RuntimeHandle } from "./runtime/bootstrap";
import { waitForStartup } from "./runtime/bootstrap/warmupDeadline";
import { shouldSpeculate } from "./runtime/bootstrap/speculation";
import { parseAutoStartSelection } from "./runtime/utils/UrlParams";

const creditsLink = document.querySelector<HTMLAnchorElement>("#credits-link");
if (creditsLink) creditsLink.href = creditsUrl;

type LaunchState = "idle" | "warming" | "revealing" | "active";
// The underlying frame has already passed the GPU fence. Keep a short
// crossfade so the scene is visible before the first countdown beat.
const REVEAL_DURATION_MS = 120;
const REVEAL_BUFFER_MS = 96;
const STARTUP_TIMEOUT_MS = 120_000;

let loadingHandle: LoadingScreenHandle | null = null;
let runtimeHandle: RuntimeHandle | null = null;
let launching: AbortController | null = null;
let launchState: LaunchState = "idle";

const autoStartResolution = parseAutoStartSelection(window.location.search);
const { runtimeLaunchSelection } = autoStartResolution;
const search = new URLSearchParams(location.search);
// Sample once per eligible page. No per-life traffic, storage or sampling ID.
const performanceReport = import.meta.env.PROD && canReportPlay(location.origin, search, navigator) && Math.random() < 0.05
  ? new PlayPerformance(isMobileDevice() ? "mobile" : "desktop") : undefined;
const autoMode = runtimeLaunchSelection?.mode ?? autoStartResolution.initialNameEntry?.mode;
let menuMode = autoMode ?? (search.get("mode") === "agent" ? "agent" : "human");
let speculationFailed = false;
let preparation: ReturnType<typeof prepareHuman> | null = null;
let previousCleanup: Promise<unknown> = Promise.resolve();

async function loadRuntime(mode: RuntimeLaunchSelection["mode"], player: Promise<string>, controller: AbortController) {
  const report = mode === "human" ? performanceReport : undefined;
  const startedAt = performance.now();
  // Include slow chunks, map and model downloads. Time spent entering a name
  // after the scene is ready never counts against this deadline.
  const timeout = window.setTimeout(() => {
    controller.abort(new LaunchError(STARTUP_TIMEOUT));
  }, STARTUP_TIMEOUT_MS);
  const stopTimeout = () => window.clearTimeout(timeout);
  try {
    const [{ bootstrapRuntime }] = await waitForStartup(
      Promise.all([import("./runtime/bootstrap"), previousCleanup]), controller.signal,
    );
    return await bootstrapRuntime({
      controlMode: mode, player, controller, performanceReport: report,
      onPrepared() {
        stopTimeout();
        report?.prepared(performance.now() - startedAt);
      },
      onGraphicsLost(selection) {
        report?.failure(new LaunchError(GRAPHICS_LOST));
        returnToLobby(selection);
      },
    });
  } finally {
    stopTimeout();
  }
}

function prepareHuman() {
  const controller = new AbortController();
  let commit!: (name: string) => void;
  const player = new Promise<string>(resolve => { commit = resolve; });
  const result = loadRuntime("human", player, controller);
  // Background failures must never lock the menu. Submission starts a
  // fresh attempt if preparation failed before the player confirmed.
  void result.catch(error => {
    if (preparation?.result !== result) return;
    preparation = null;
    speculationFailed = true;
    console.warn("[runtime] background preparation failed", error);
  });
  return { result, commit, controller };
}

function cancelPreparation() {
  if (!preparation) return;
  const pending = preparation;
  preparation = null;
  pending.controller.abort();
  previousCleanup = pending.result.then(handle => handle.teardown(), () => {});
}

function prepareIfUseful() {
  if (speculationFailed || menuMode !== "human" || runtimeLaunchSelection || launchState !== "idle"
    || search.has("qa") || search.has("qaProfile") || search.has("shot")
    || !shouldSpeculate(undefined, { desktop: !isMobileDevice() })) return;
  preparation ??= prepareHuman();
}

// Navigation can cancel image requests before pagehide. Stop the abandoned
// preparation first so its loaders can distinguish cancellation from failure.
window.addEventListener("beforeunload", cancelPreparation, { once: true });
window.addEventListener("pagehide", () => {
  performanceReport?.flush();
  cancelPreparation();
  launching?.abort();
}, { once: true });

function getOverlayElement(): HTMLElement | null {
  const overlay = document.querySelector<HTMLElement>("#overlay");
  return overlay;
}

function waitForRevealTransition(overlay: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      overlay.removeEventListener("transitionend", onTransitionEnd);
      resolve();
    };
    const onTransitionEnd = (event: Event) => {
      if (event.target !== overlay) return;
      finish();
    };
    const timeoutId = window.setTimeout(finish, REVEAL_DURATION_MS + REVEAL_BUFFER_MS);
    overlay.addEventListener("transitionend", onTransitionEnd);
  });
}

async function revealRuntime(handle: RuntimeHandle, fromLobby: boolean): Promise<void> {
  const overlay = getOverlayElement();
  const runtimeRoot = handle.getRootElement();

  launchState = "revealing";
  loadingHandle?.setTransitioning(true);
  handle.beginReveal();

  if (!overlay) {
    handle.activate(fromLobby);
    loadingHandle?.teardown();
    loadingHandle = null;
    launchState = "active";
    return;
  }

  overlay.style.pointerEvents = "none";
  // Fade only the foreground so the black page never shows between layers.
  const animate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (animate) overlay.style.transition = `opacity ${REVEAL_DURATION_MS}ms ease`;

  runtimeRoot.style.opacity = "1";
  overlay.style.opacity = "0";
  // Mark the runtime active before waiting on paint/transition callbacks. GPU
  // uploads can delay both callbacks on heavy scenes, but readiness and agent
  // control must remain bounded and observable.
  handle.activate(fromLobby);
  if (animate) await waitForRevealTransition(overlay);
  // A lost context during the fade has already returned control to the menu.
  if (runtimeHandle !== handle) return;

  overlay.style.display = "none";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.opacity = "";
  overlay.style.transition = "";
  overlay.style.pointerEvents = "";

  loadingHandle?.teardown();
  loadingHandle = null;
  launchState = "active";
}

async function transitionToGame(selection: RuntimeLaunchSelection, fromLobby: boolean): Promise<void> {
  if (launchState !== "idle") return;
  const submittedAt = performance.now();
  const report = selection.mode === "human" ? performanceReport : undefined;
  launchState = "warming";
  loadingHandle?.setTransitioning(true);
  if (selection.mode === "agent") cancelPreparation();
  const pending = preparation;
  preparation = null;
  const controller = pending?.controller ?? new AbortController();
  launching = controller;
  try {
    pending?.commit(selection.playerName);
    runtimeHandle = await (pending?.result ?? loadRuntime(selection.mode, Promise.resolve(selection.playerName), controller));
    console.info("[runtime:boot] bootstrap resolved; beginning reveal");
    await revealRuntime(runtimeHandle, fromLobby);
    if (runtimeHandle) report?.revealed(performance.now() - submittedAt);
  } catch (error) {
    if (!controller.signal.aborted || error instanceof LaunchError) report?.failure(error);
    if (selection.mode === "agent" && search.get("driver") === "1") {
      const sdk = window as Window & { agentStop?(reason: string): Promise<void> };
      void sdk.agentStop?.("Game startup failed. Check the game and try a new session.").catch(() => {});
    }
    console.error("[runtime] launch failed", error);
    const message = error instanceof LaunchError ? error.banner : "Could not start game. Submit your name to retry.";
    if (runtimeHandle) returnToLobby(selection, message);
    else {
      launchState = "idle";
      loadingHandle?.setTransitioning(false);
      loadingHandle?.showBanner(message);
    }
  } finally {
    if (launching === controller) launching = null;
  }
}

function returnToLobby(selection: RuntimeLaunchSelection, message = GRAPHICS_LOST) {
  runtimeHandle?.teardown();
  runtimeHandle = null;
  loadingHandle?.teardown();
  const overlay = getOverlayElement();
  if (overlay) {
    overlay.style.display = "";
    overlay.style.opacity = "";
    overlay.style.pointerEvents = "";
    overlay.style.transition = "";
    overlay.removeAttribute("aria-hidden");
  }
  launchState = "idle";
  // Keep the name and require a deliberate retry. An autostart URL must never
  // loop on a driver failure or open a second scored run on its own.
  loadingHandle = mountLobby(selection);
  loadingHandle.showBanner(message);
}

function mountLobby(retry?: RuntimeLaunchSelection) {
  return bootstrapLoadingScreen({
    initialNameEntry: retry ?? autoStartResolution.initialNameEntry ?? runtimeLaunchSelection,
    handoff: {
      onPreviewMode: mode => {
        menuMode = mode;
        if (mode === "agent") cancelPreparation();
        else if (!retry) prepareIfUseful();
      },
      transitionToGame: selection => transitionToGame(selection, true),
    },
  });
}

// The HTML already requested the engine. Start preparing the selected game
// while the lobby mounts, before its art, score read or any player gesture.
prepareIfUseful();
loadingHandle = mountLobby();
if (runtimeLaunchSelection) {
  void transitionToGame(runtimeLaunchSelection, false);
}
