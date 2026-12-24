import creditsUrl from "../../../THIRD_PARTY_NOTICES.md?url";
import "./styles.css";
import type { LoadingScreenHandle } from "./loading-screen/bootstrap";
import { bootstrapLoadingScreen } from "./loading-screen/bootstrap";
import type {
  RuntimeLaunchSelection,
} from "./loading-screen/types";
import type { RuntimeWarmupAssets } from "./runtime/warmup";
import type { RuntimeHandle } from "./runtime/bootstrap";
import { shouldSpeculate } from "./runtime/bootstrap/speculation";
import { parseAutoStartSelection } from "./runtime/utils/UrlParams";

const creditsLink = document.querySelector<HTMLAnchorElement>("#credits-link");
if (creditsLink) creditsLink.href = creditsUrl;

// Vercel serves analytics on deployments; local dev and preview have no endpoint.
if (!["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) {
  const analytics = document.createElement("script");
  analytics.defer = true;
  analytics.src = "/_vercel/insights/script.js";
  document.head.appendChild(analytics);
}

type LaunchState = "idle" | "warming" | "revealing" | "active";
const REVEAL_DURATION_MS = 280;
const REVEAL_BUFFER_MS = 96;

let loadingHandle: LoadingScreenHandle | null = null;
let runtimeHandle: RuntimeHandle | null = null;
let runtimeBootPromise: Promise<void> | null = null;
let warmupPromise: Promise<RuntimeWarmupAssets | null> | null = null;
let launchState: LaunchState = "idle";

function startWarmup(requested: boolean): Promise<RuntimeWarmupAssets | null> {
  return warmupPromise ??= import("./runtime/warmup")
    .then(module => module.warmupRuntimeAssets({ requested }))
    .catch((error: unknown) => {
      console.warn("[runtime] visible-asset warmup failed", error);
      return null;
    });
}

const autoStartResolution = parseAutoStartSelection(window.location.search);
const { runtimeLaunchSelection } = autoStartResolution;
const search = new URLSearchParams(location.search);
const autoMode = runtimeLaunchSelection?.mode ?? autoStartResolution.initialNameEntry?.mode;
let menuMode = autoMode ?? (search.get("mode") === "agent" ? "agent" : "human");
let preparation: ReturnType<typeof prepareHuman> | null = null;
let previousCleanup: Promise<unknown> = Promise.resolve();

async function loadRuntime(mode: RuntimeLaunchSelection["mode"], player: Promise<string>, signal?: AbortSignal) {
  const [{ bootstrapRuntime }, assets] = await Promise.all([
    import("./runtime/bootstrap"),
    startWarmup(true),
    previousCleanup,
  ]);
  // An abandoned preparation that never claimed the assets leaves them
  // available to the next mode. Only one renderer may own them at a time.
  signal?.throwIfAborted();
  warmupPromise = null;
  return bootstrapRuntime({
    controlMode: mode,
    player,
    ...(signal ? { signal } : {}),
    warmup: assets,
  });
}

function prepareHuman() {
  const controller = new AbortController();
  let commit!: (name: string) => void;
  const player = new Promise<string>(resolve => { commit = resolve; });
  const result = loadRuntime("human", player, controller.signal);
  // Background failures must never lock the menu. Submission starts a
  // fresh attempt if preparation failed before the player confirmed.
  void result.catch(error => {
    if (controller.signal.aborted || preparation?.result !== result) return;
    preparation = null;
    console.warn("[runtime] background preparation failed", error);
  });
  return { result, commit, controller };
}

function cancelPreparation() {
  if (!preparation) return;
  const pending = preparation;
  preparation = null;
  pending.controller.abort();
  pending.commit("");
  previousCleanup = pending.result.then(handle => handle.teardown(), () => {});
}

function prepareIfUseful() {
  if (menuMode !== "human" || runtimeLaunchSelection || launchState !== "idle"
    || search.has("qa") || search.has("qaProfile") || search.has("shot") || !shouldSpeculate()) return;
  preparation ??= prepareHuman();
}

window.addEventListener("pagehide", () => {
  cancelPreparation();
  const unclaimed = warmupPromise;
  warmupPromise = null;
  if (unclaimed) void unclaimed.then(async assets => {
    if (assets) (await import("./runtime/warmup")).disposeWarmupAssets(assets);
  });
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

async function revealRuntime(handle: RuntimeHandle): Promise<void> {
  const overlay = getOverlayElement();
  const runtimeRoot = handle.getRootElement();

  launchState = "revealing";
  loadingHandle?.setTransitioning(true);
  handle.beginReveal();

  if (!overlay) {
    handle.activate();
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
  handle.activate();
  if (animate) await waitForRevealTransition(overlay);

  overlay.style.display = "none";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.opacity = "";
  overlay.style.transition = "";
  overlay.style.pointerEvents = "";

  loadingHandle?.teardown();
  loadingHandle = null;
  launchState = "active";
}

async function transitionToGame(selection: RuntimeLaunchSelection): Promise<void> {
  if (runtimeHandle) return;
  if (runtimeBootPromise) return runtimeBootPromise;

  launchState = "warming";
  loadingHandle?.setTransitioning(true);

  runtimeBootPromise = (async () => {
    if (selection.mode === "agent") cancelPreparation();
    const pending = preparation;
    preparation = null;
    if (pending) {
      pending.commit(selection.playerName);
      runtimeHandle = await pending.result;
    } else {
      runtimeHandle = await loadRuntime(selection.mode, Promise.resolve(selection.playerName));
    }
    console.info("[runtime:boot] bootstrap resolved; beginning reveal");
    await revealRuntime(runtimeHandle);
  })().catch((error: unknown) => {
    if (launchState !== "active") {
      console.error("[runtime] launch failed", error);
      runtimeHandle?.teardown();
      runtimeHandle = null;
      const overlay = getOverlayElement();
      if (overlay) {
        overlay.style.opacity = "";
        overlay.style.pointerEvents = "";
        overlay.style.transition = "";
      }
      launchState = "idle";
      loadingHandle?.setTransitioning(false);
      loadingHandle?.showBanner("Could not start game. Submit your name to retry.");
    }
  }).finally(() => {
    runtimeBootPromise = null;
  });

  return runtimeBootPromise ?? Promise.resolve();
}

loadingHandle = bootstrapLoadingScreen({
  initialNameEntry: autoStartResolution.initialNameEntry ?? runtimeLaunchSelection,
  handoff: {
    onLoadingReady: () => {
      // An invalid agent link is a correction prompt. Avoid starting model
      // decodes that will be interrupted when the caller fixes the URL.
      if (autoStartResolution.initialNameEntry?.mode === "agent") return;
      if (shouldSpeculate() || runtimeLaunchSelection) void startWarmup(!!runtimeLaunchSelection);
    },
    onMenuReady: () => {
      // Let the lobby paint before starting graphics work on desktop and touch.
      requestAnimationFrame(() => requestAnimationFrame(prepareIfUseful));
    },
    onPreviewMode: mode => {
      menuMode = mode;
      if (mode === "agent") cancelPreparation();
      else prepareIfUseful();
    },
    transitionToGame,
  },
});

if (runtimeLaunchSelection) {
  void transitionToGame(runtimeLaunchSelection);
}
