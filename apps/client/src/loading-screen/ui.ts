import type { LoadingScreenInitialNameEntry, LoadingScreenMode, RuntimeLaunchSelection } from "./types";
import { prepareNameplate } from "./assets";
import { createAgentPrompt } from "./agentPrompt";
import { createDemoVideo } from "./demoVideo";
import { isMobileDevice } from "../runtime/input/MobileDetect";
import {
  clampPlayerNameInput,
  validatePlayerName,
  type PlayerNameValidationReason,
} from "../../../shared/playerName";

type LoadingScreenUICallbacks = {
  onPauseAudio: () => void;
  onWarmupAudio: () => void;
  onMuteToggle: () => void;
  onPreviewMode: (mode: LoadingScreenMode, ranked?: boolean) => void;
  onSelectMode: (mode: LoadingScreenMode, playerName: string) => void;
};

type BannerOptions = {
  persist?: boolean;
};

export type LoadingScreenUI = {
  show: () => void;
  dispose: () => void;
  primeNameEntry: (state: LoadingScreenInitialNameEntry | RuntimeLaunchSelection) => void;
  setBackgroundReady: (ready: boolean) => void;
  setAssetReady: (ready: boolean) => void;
  setTransitioning: (active: boolean) => void;
  prepareMainMenuSurface: () => Promise<boolean>;
  prepareNameEntrySurface: () => Promise<boolean>;
  setMuteState: (muted: boolean) => void;
  flashMuteToggle: () => void;
  showBanner: (message: string, options?: BannerOptions) => void;
  getState: () => {
    startVisible: boolean;
    bannerVisible: boolean;
    backgroundReady: boolean;
    assetsReady: boolean;
    nameEntryReady: boolean;
    infoReady: boolean;
    transitioning: boolean;
  };
};

const AGENT_NAME_STORAGE_KEY = "clawd-strike:last-agent-name";
const NAME_INPUT_DEFAULT_PLACEHOLDER = "Enter your name";
const MENU_ART_FAILURE_BANNER = "Menu art unavailable";

function getRequiredEl<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing required loading screen element: ${selector}`);
  return el;
}

function readPersistedAgentName(): string {
  try {
    const stored = window.localStorage.getItem(AGENT_NAME_STORAGE_KEY);
    if (!stored) return "";
    return clampPlayerNameInput(stored);
  } catch {
    return "";
  }
}

function writePersistedAgentName(value: string): void {
  try {
    window.localStorage.setItem(AGENT_NAME_STORAGE_KEY, value);
  } catch {
    // Ignore storage errors in constrained browser contexts.
  }
}

function targetIsWithinInput(target: EventTarget | null, input: HTMLInputElement): boolean {
  return target instanceof Node && input.contains(target);
}

function clearDocumentSelection(): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  selection.removeAllRanges();
}

function getPreferredPictureSource(image: HTMLImageElement): string | null {
  const picture = image.closest("picture");
  if (!(picture instanceof HTMLPictureElement)) return null;

  const sourceEls = Array.from(picture.querySelectorAll<HTMLSourceElement>("source[data-srcset]"));
  for (const sourceEl of sourceEls) {
    const deferredSrcset = sourceEl.dataset.srcset?.trim();
    if (!deferredSrcset) continue;
    if (sourceEl.media && !window.matchMedia(sourceEl.media).matches) continue;
    return deferredSrcset.split(",")[0]?.trim().split(/\s+/)[0] ?? null;
  }

  return null;
}

function bindFallbackImage(image: HTMLImageElement, fallbackSrc: string | undefined): void {
  if (!fallbackSrc || image.dataset.fallbackBound === "true") return;

  image.dataset.fallbackBound = "true";
  image.addEventListener(
    "error",
    () => {
      if (image.getAttribute("src") === fallbackSrc) return;
      image.src = fallbackSrc;
    },
    { once: true },
  );
}

function hydrateDeferredSources(root: ParentNode): HTMLImageElement[] {
  root.querySelectorAll<HTMLSourceElement>("source[data-srcset]").forEach((sourceEl) => {
    const deferredSrcset = sourceEl.dataset.srcset;
    if (!deferredSrcset || sourceEl.srcset === deferredSrcset) return;
    sourceEl.srcset = deferredSrcset;
  });

  const images = Array.from(root.querySelectorAll<HTMLImageElement>("img[data-src]"));
  for (const imageEl of images) {
    const fallbackSrc = imageEl.dataset.src;
    bindFallbackImage(imageEl, fallbackSrc);
    const preferredSrc = getPreferredPictureSource(imageEl) ?? fallbackSrc;
    if (!preferredSrc || imageEl.getAttribute("src") === preferredSrc) continue;
    imageEl.src = preferredSrc;
  }

  return images;
}

function isImageReady(image: HTMLImageElement): boolean {
  return image.currentSrc.length > 0 && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
}

function hasImageFailed(image: HTMLImageElement): boolean {
  return image.complete && (image.currentSrc.length === 0 || image.naturalWidth === 0 || image.naturalHeight === 0);
}

function waitForHydratedImages(images: HTMLImageElement[]): Promise<boolean> {
  if (images.length === 0) return Promise.resolve(true);

  return new Promise((resolve) => {
    const tick = () => {
      if (images.every((image) => isImageReady(image))) {
        resolve(true);
        return;
      }

      if (images.some((image) => hasImageFailed(image))) {
        resolve(false);
        return;
      }

      window.requestAnimationFrame(tick);
    };

    tick();
  });
}

export function createLoadingScreenUI(callbacks: LoadingScreenUICallbacks): LoadingScreenUI {
  const start = getRequiredEl<HTMLDivElement>("#start");
  start.dataset.touchLayout = String(isMobileDevice());
  const loadingScreenOverlay = getRequiredEl<HTMLDivElement>("#loading-screen-overlay");
  const muteToggleBtn = getRequiredEl<HTMLButtonElement>("#mute-toggle-btn");
  const singlePlayerBtn = getRequiredEl<HTMLButtonElement>("#single-player-btn");
  const multiPlayerBtn = getRequiredEl<HTMLButtonElement>("#multi-player-btn");
  const infoBtn = getRequiredEl<HTMLButtonElement>("#info-btn");
  const watchDemo = getRequiredEl<HTMLButtonElement>("#watch-starter");
  const demo = getRequiredEl<HTMLDialogElement>("#agent-demo");
  const video = getRequiredEl<HTMLVideoElement>("#agent-demo video");
  const demoStatus = getRequiredEl<HTMLElement>("#agent-demo [role=status]");
  const demoVideo = createDemoVideo();
  const train = getRequiredEl<HTMLButtonElement>("#start-live-training");
  const copyAgentPromptBtn = getRequiredEl<HTMLButtonElement>("#copy-agent-prompt");
  const agentHelp = getRequiredEl<HTMLElement>("#agent-help");
  const defaultAgentHelp = agentHelp.textContent;
  const promptDialog = getRequiredEl<HTMLDialogElement>("#agent-prompt-dialog");
  const promptField = getRequiredEl<HTMLTextAreaElement>("#agent-prompt-dialog textarea");
  const enterAgentModeBtn = getRequiredEl<HTMLButtonElement>("#enter-agent-mode-btn");
  const infoScreen = getRequiredEl<HTMLDivElement>("#info-screen");
  const infoClose = getRequiredEl<HTMLButtonElement>("#info-close");
  const back = getRequiredEl<HTMLButtonElement>("#lobby-back");
  const nameError = getRequiredEl<HTMLElement>("#name-error");
  const launchAnnouncement = getRequiredEl<HTMLElement>("#launch-announcement");
  const modeBanner = getRequiredEl<HTMLDivElement>("#mode-banner");
  const playerNameInput = getRequiredEl<HTMLInputElement>("#player-name-input");
  const nameEntry = getRequiredEl<HTMLDivElement>(".name-entry");
  const enterGameBtn = getRequiredEl<HTMLButtonElement>("#enter-game-btn");
  const agentModeSupported = !isMobileDevice();

  let disposed = false;
  let bannerTimer: number | null = null;
  let pendingMode: LoadingScreenMode | null = null;
  let mainMenuSurfacePromise: Promise<boolean> | null = null;
  let nameEntrySurfacePromise: Promise<boolean> | null = null;
  let nameplate = nameEntry.querySelector("img");
  let infoOpener: HTMLElement = singlePlayerBtn;
  let surfaceRequestToken = 0;
  let agentName = readPersistedAgentName();
  let humanName = "";
  start.dataset.agentSubmenu = "false";
  start.dataset.nameEntryVisible = "false";
  start.dataset.nameEntryReady = "false";
  start.dataset.infoVisible = "false";
  start.dataset.infoReady = String(!!infoScreen.querySelector("img")?.naturalWidth);
  infoBtn.setAttribute("aria-expanded", "false");
  nameError.textContent = "";
  start.dataset.backgroundReady = "false";
  start.dataset.assetsReady = "false";
  // setTransitioning(false) must see a previous run's locked form so it
  // also restores keyboard, pointer and accessibility state on recovery.
  start.dataset.agentModeAvailable = agentModeSupported ? "true" : "false";
  loadingScreenOverlay.setAttribute("aria-hidden", "true");

  if (!agentModeSupported) {
    // This device never offers agent play, including on a graphics retry.
    multiPlayerBtn.parentElement?.querySelector("picture")?.remove();
    multiPlayerBtn.hidden = true;
    multiPlayerBtn.disabled = true;
    multiPlayerBtn.setAttribute("aria-hidden", "true");
    enterAgentModeBtn.hidden = true;
    enterAgentModeBtn.disabled = true;
    enterAgentModeBtn.setAttribute("aria-hidden", "true");
  }

  function setNameInputValidationState(reason: PlayerNameValidationReason, submitted = false): void {
    nameError.textContent = reason === "blocked" ? "Choose another name."
      : reason === "invalid-chars" ? "Use letters or numbers. Spaces and . _ ' - are allowed."
      : reason === "required" && submitted ? "Enter a name to play." : "";
    const invalid = reason !== "valid";
    playerNameInput.setAttribute("aria-invalid", invalid ? "true" : "false");
    if (invalid) {
      playerNameInput.dataset.validationReason = reason;
      return;
    }

    delete playerNameInput.dataset.validationReason;
  }

  function syncNameInputValidationState(submitted = false) {
    const result = validatePlayerName(playerNameInput.value);
    setNameInputValidationState(result.reason, submitted);
    return result;
  }

  function clearBannerTimer() {
    if (bannerTimer === null) return;
    window.clearTimeout(bannerTimer);
    bannerTimer = null;
  }

  function showBanner(message: string, options: BannerOptions = {}) {
    modeBanner.textContent = message;
    modeBanner.classList.add("show");

    clearBannerTimer();
    if (options.persist) return;

    bannerTimer = window.setTimeout(() => {
      modeBanner.classList.remove("show");
      bannerTimer = null;
    }, 2200);
  }

  function hideBanner() {
    clearBannerTimer();
    modeBanner.classList.remove("show");
    modeBanner.textContent = "";
  }

  function cancelPendingSurfaceReveal() {
    surfaceRequestToken += 1;
  }

  function prepareMainMenuSurface(): Promise<boolean> {
    if (mainMenuSurfacePromise) return mainMenuSurfacePromise;

    const overlayImages = hydrateDeferredSources(loadingScreenOverlay);
    mainMenuSurfacePromise = waitForHydratedImages(overlayImages);
    return mainMenuSurfacePromise;
  }

  function prepareNameEntrySurface(): Promise<boolean> {
    if (nameEntrySurfacePromise) return nameEntrySurfacePromise;

    if (nameplate) {
      start.dataset.nameEntryReady = "true";
      return Promise.resolve(true);
    }
    nameEntrySurfacePromise = prepareNameplate().then((image) => {
      nameplate = image;
      // Reuse the decoded nameplate as enamel grain on both menus.
      if (image) start.style.setProperty("--lobby-grain", `url("${image.src}")`);
      const ready = image !== null;
      start.dataset.nameEntryReady = ready ? "true" : "false";
      if (!ready) {
        nameEntrySurfacePromise = null;
      }
      return ready;
    });
    return nameEntrySurfacePromise;
  }

  function prepareInfoSurface() {
    const template = infoScreen.querySelector("template");
    if (!template) return;
    const img = template.content.querySelector("img")!;
    img.onload = () => {
      // Use the selected source for the nine-slice frame across rotations.
      img.parentElement!.style.borderImageSource = `url("${img.currentSrc}")`;
      start.dataset.infoReady = "true";
    };
    template.replaceWith(template.content);
  }

  function onWarmupAudio() {
    if (disposed || demo.open) return;
    callbacks.onWarmupAudio();
  }

  function onMuteToggleClick() {
    if (disposed) return;
    callbacks.onMuteToggle();
  }

  function allowNativeSelection(target: EventTarget | null): boolean {
    return target === promptField || targetIsWithinInput(target, playerNameInput);
  }

  function onStartPointerDown(event: PointerEvent) {
    if (disposed) return;
    if (!allowNativeSelection(event.target)) {
      clearDocumentSelection();
    }
    onWarmupAudio();
  }

  function onStartSelectStart(event: Event) {
    if (disposed || allowNativeSelection(event.target)) return;
    clearDocumentSelection();
    event.preventDefault();
  }

  function onStartDragStart(event: DragEvent) {
    if (disposed || allowNativeSelection(event.target)) return;
    clearDocumentSelection();
    event.preventDefault();
  }

  function onStartPointerUp(event: PointerEvent) {
    if (disposed || allowNativeSelection(event.target)) return;
    clearDocumentSelection();
  }

  function resetToPrimaryButtons() {
    cancelPendingSurfaceReveal();
    pendingMode = null;
    callbacks.onPreviewMode("human");
    playerNameInput.placeholder = NAME_INPUT_DEFAULT_PLACEHOLDER;
    setNameInputValidationState("valid");
    start.dataset.nameEntryVisible = "false";
    start.dataset.agentSubmenu = "false";
    start.dataset.infoVisible = "false";
    infoScreen.setAttribute("aria-hidden", "true");
  }

  function revealNameEntry(
    mode: LoadingScreenMode,
    options: {
      prefillValue?: string;
      shouldFocus?: boolean;
    } = {},
  ) {
    // Display the exact decoded element, including with the browser cache disabled.
    if (nameplate && !nameplate.isConnected) {
      nameEntry.prepend(nameplate);
    }
    pendingMode = mode;
    callbacks.onPreviewMode(mode);
    playerNameInput.placeholder = mode === "agent" ? "Enter agent name" : NAME_INPUT_DEFAULT_PLACEHOLDER;
    playerNameInput.setAttribute("aria-label", playerNameInput.placeholder);
    if (typeof options.prefillValue === "string") {
      playerNameInput.value = clampPlayerNameInput(options.prefillValue);
      if (mode === "agent") agentName = playerNameInput.value;
      else humanName = playerNameInput.value;
    } else {
      playerNameInput.value = mode === "agent" ? agentName : humanName;
    }
    syncNameInputValidationState();
    start.dataset.agentSubmenu = "false";
    start.dataset.nameEntryVisible = "true";
    if (options.shouldFocus !== false) {
      const focusInput = () => {
        if (disposed || !pendingMode || start.dataset.infoVisible === "true") return;
        if (start.dataset.assetsReady !== "true") {
          window.requestAnimationFrame(focusInput);
          return;
        }
        playerNameInput.focus();
        const caretPos = playerNameInput.value.length;
        playerNameInput.setSelectionRange(caretPos, caretPos);
      };
      window.requestAnimationFrame(focusInput);
    }
  }

  async function revealNameEntryWhenReady(
    mode: LoadingScreenMode,
    options: {
      prefillValue?: string;
      shouldFocus?: boolean;
    } = {},
  ): Promise<boolean> {
    const requestToken = ++surfaceRequestToken;
    const ready = await prepareNameEntrySurface();
    if (disposed || requestToken !== surfaceRequestToken) {
      return false;
    }
    if (!ready) {
      showBanner(MENU_ART_FAILURE_BANNER);
      return false;
    }

    revealNameEntry(mode, options);
    return true;
  }

  function hideNameEntry() {
    resetToPrimaryButtons();
    window.requestAnimationFrame(() => {
      singlePlayerBtn.focus();
    });
  }

  function toggleInfoScreen() {
    if (disposed || start.dataset.transitioning === "true") return;
    cancelPendingSurfaceReveal();
    const open = start.dataset.infoVisible !== "true";
    if (open) {
      infoScreen.dataset.assault = String(pendingMode === "agent" || start.dataset.agentSubmenu === "true");
      infoOpener = pendingMode ? playerNameInput
        : start.dataset.agentSubmenu === "true" ? copyAgentPromptBtn : singlePlayerBtn;
      prepareInfoSurface();
    }
    start.dataset.infoVisible = String(open);
    infoBtn.setAttribute("aria-expanded", String(open));
    infoScreen.setAttribute("aria-hidden", String(!open));
    (open ? infoClose : infoOpener).focus({ preventScroll: true });
  }

  function onBack() {
    if (pendingMode === "agent") {
      onSelectAgent();
    } else {
      const cameFromAgent = start.dataset.agentSubmenu === "true";
      resetToPrimaryButtons();
      (cameFromAgent ? multiPlayerBtn : singlePlayerBtn).focus();
    }
  }

  function submitPendingModeSelection() {
    if (disposed || !pendingMode || start.dataset.transitioning === "true") return;
    const validation = syncNameInputValidationState(true);
    if (!validation.ok) {
      playerNameInput.focus();
      return;
    }

    playerNameInput.value = validation.normalized;
    if (pendingMode === "agent") {
      agentName = validation.normalized;
      writePersistedAgentName(validation.normalized);
    }
    // Dismiss the iOS keyboard before the runtime measures its viewport.
    if (isMobileDevice()) playerNameInput.blur();
    callbacks.onSelectMode(pendingMode, validation.normalized);
  }

  function onSelectHuman() {
    if (disposed || start.dataset.transitioning === "true") return;
    callbacks.onPreviewMode("human");
    void revealNameEntryWhenReady("human");
  }

  function onSelectAgent() {
    if (disposed) return;
    if (!agentModeSupported) {
      showBanner("Agent mode is available on desktop only");
      return;
    }
    callbacks.onPreviewMode("agent", true);
    demoVideo.prepare();
    agentHelp.textContent = defaultAgentHelp;
    cancelPendingSurfaceReveal();
    pendingMode = null;
    playerNameInput.placeholder = NAME_INPUT_DEFAULT_PLACEHOLDER;
    setNameInputValidationState("valid");
    start.dataset.nameEntryVisible = "false";
    start.dataset.agentSubmenu = "true";
    copyAgentPromptBtn.focus({ preventScroll: true });
  }

  function onNameInputKeyDown(event: KeyboardEvent) {
    if (disposed || start.dataset.transitioning === "true") return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hideNameEntry();
      return;
    }
    if (event.key !== "Enter" || !pendingMode) return;
    event.preventDefault();
    submitPendingModeSelection();
  }

  function onNameInput(event: Event) {
    if (disposed) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (pendingMode === "human") humanName = playerNameInput.value;
    if (pendingMode === "agent") agentName = playerNameInput.value;
    syncNameInputValidationState();
  }

  async function onCopyAgentPrompt() {
    if (disposed) return;
    const prompt = createAgentPrompt();
    const token = surfaceRequestToken;
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      // Clipboard access may be denied or unavailable on ordinary HTTP hosts.
      if (disposed || token !== surfaceRequestToken) return;
      agentHelp.textContent = defaultAgentHelp;
      promptField.value = prompt;
      promptDialog.showModal();
      promptField.select();
      promptField.scrollTop = 0;
      return;
    }
    if (disposed || token !== surfaceRequestToken) return;
    agentHelp.textContent = "Prompt copied. Paste it into your coding agent to get started.";
  }

  function onWatchDemo() {
    if (disposed || !agentModeSupported || start.dataset.transitioning === "true") return;
    cancelPendingSurfaceReveal();
    callbacks.onPauseAudio();
    demo.showModal();
    demoStatus.textContent = "Loading demo…";
    video.muted = muteToggleBtn.ariaPressed === "true";
    // Leave the movie off the lobby's loading path, even on repeat visits.
    const captions = document.createElement("track");
    captions.kind = "captions";
    captions.srclang = "en";
    captions.label = "English";
    captions.src = "/agent-demo.vtt";
    video.replaceChildren(captions);
    playDemo(demoVideo.choose(video));
  }

  function playDemo(source: string) {
    video.src = source;
    void video.play().catch(error => {
      if (demo.open && error.name === "NotAllowedError") demoStatus.textContent = "Press play to watch.";
    });
  }

  function onDemoPlaying() {
    demoStatus.textContent = "";
  }

  function onDemoError() {
    if (!demo.open) return;
    const fallback = demoVideo.retry(video);
    if (fallback) return playDemo(fallback);
    demoStatus.textContent = "Demo unavailable. You can still start live training.";
  }

  function releaseDemo() {
    video.pause();
    video.removeAttribute("src");
    video.replaceChildren();
    video.load();
  }

  function onDemoClose() {
    if (disposed || demo.open) return;
    releaseDemo();
    watchDemo.focus({ preventScroll: true });
    onWarmupAudio();
  }

  function onStartTraining() {
    if (disposed || !agentModeSupported || start.dataset.transitioning === "true") return;
    video.pause();
    let name = "";
    try { name = localStorage.getItem("clawd-strike:starter-name") ?? ""; } catch { /* Optional */ }
    if (!/^Rook[0-9]{4}$/.test(name)) {
      name = "Rook" + (1000 + Math.floor(Math.random() * 9000));
      try { localStorage.setItem("clawd-strike:starter-name", name); } catch { /* Per visit */ }
    }
    // A canonical URL prevents diagnostic flags from carrying into a ranked life.
    const query = new URLSearchParams({ autostart: "agent", name, pilot: "1" });
    location.assign("/?" + query);
  }

  function onEnterAgentMode() {
    if (disposed) return;
    if (!agentModeSupported) {
      showBanner("Agent mode is available on desktop only");
      return;
    }
    toggleInfoScreen();
    callbacks.onPreviewMode("agent");
    void revealNameEntryWhenReady("agent");
  }

  function onGlobalKeyDown(event: KeyboardEvent) {
    if (disposed || promptDialog.open || demo.open || start.dataset.transitioning === "true" || event.key !== "Escape") return;
    event.preventDefault();
    if (start.dataset.infoVisible === "true") toggleInfoScreen();
    else if (start.dataset.agentSubmenu === "true") onBack();
    else hideNameEntry();
  }

  start.addEventListener("pointerdown", onStartPointerDown, { passive: true });
  start.addEventListener("pointerup", onStartPointerUp, { passive: true });
  start.addEventListener("selectstart", onStartSelectStart);
  start.addEventListener("dragstart", onStartDragStart);
  window.addEventListener("keydown", onWarmupAudio);
  window.addEventListener("keydown", onGlobalKeyDown);
  muteToggleBtn.addEventListener("click", onMuteToggleClick);
  infoBtn.addEventListener("click", toggleInfoScreen);
  infoClose.addEventListener("click", toggleInfoScreen);
  back.addEventListener("click", onBack);
  singlePlayerBtn.addEventListener("click", onSelectHuman);
  multiPlayerBtn.addEventListener("click", onSelectAgent);
  copyAgentPromptBtn.addEventListener("click", onCopyAgentPrompt);
  watchDemo.addEventListener("click", onWatchDemo);
  demo.addEventListener("close", onDemoClose);
  video.addEventListener("playing", onDemoPlaying);
  video.addEventListener("error", onDemoError);
  train.addEventListener("click", onStartTraining);
  enterAgentModeBtn.addEventListener("click", onEnterAgentMode);
  playerNameInput.addEventListener("input", onNameInput);
  playerNameInput.addEventListener("keydown", onNameInputKeyDown);
  enterGameBtn.addEventListener("click", submitPendingModeSelection);

  return {
    show() {
      start.style.display = "grid";
      if (agentModeSupported && new URLSearchParams(location.search).get("mode") === "agent") onSelectAgent();
    },
    primeNameEntry(state) {
      if (state.mode === "agent" && !agentModeSupported) {
        showBanner("Agent mode is available on desktop only", { persist: true });
        return;
      }
      void revealNameEntryWhenReady(state.mode, {
        prefillValue: state.playerName,
        shouldFocus: "validationReason" in state,
      }).then((revealed) => {
        if (!revealed || disposed || pendingMode !== state.mode) return;
        if ("validationReason" in state) setNameInputValidationState(state.validationReason, true);
      });
    },
    setBackgroundReady(ready) {
      const nextValue = ready ? "true" : "false";
      if (start.dataset.backgroundReady === nextValue) return;
      start.dataset.backgroundReady = nextValue;
    },
    setAssetReady(ready) {
      const nextValue = ready ? "true" : "false";
      if (start.dataset.assetsReady === nextValue) return;
      start.dataset.assetsReady = nextValue;
      loadingScreenOverlay.setAttribute("aria-hidden", ready ? "false" : "true");
    },
    setTransitioning(active) {
      const nextValue = active ? "true" : "false";
      if (start.dataset.transitioning === nextValue) return;
      start.dataset.transitioning = nextValue;
      start.setAttribute("aria-busy", nextValue);
      enterGameBtn.disabled = active;
      playerNameInput.readOnly = active;
      loadingScreenOverlay.inert = active;
      // The visual indicator is inside the locked form and therefore inert.
      launchAnnouncement.textContent = active ? "Loading Bazaar…" : "";
      hideBanner();
    },
    prepareMainMenuSurface() {
      return prepareMainMenuSurface();
    },
    prepareNameEntrySurface() {
      return prepareNameEntrySurface();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      promptDialog.close();
      clearBannerTimer();

      start.removeEventListener("pointerdown", onStartPointerDown);
      start.removeEventListener("pointerup", onStartPointerUp);
      start.removeEventListener("selectstart", onStartSelectStart);
      start.removeEventListener("dragstart", onStartDragStart);
      window.removeEventListener("keydown", onWarmupAudio);
      window.removeEventListener("keydown", onGlobalKeyDown);
      muteToggleBtn.removeEventListener("click", onMuteToggleClick);
      infoBtn.removeEventListener("click", toggleInfoScreen);
      infoClose.removeEventListener("click", toggleInfoScreen);
      back.removeEventListener("click", onBack);
      singlePlayerBtn.removeEventListener("click", onSelectHuman);
      multiPlayerBtn.removeEventListener("click", onSelectAgent);
      copyAgentPromptBtn.removeEventListener("click", onCopyAgentPrompt);
      watchDemo.removeEventListener("click", onWatchDemo);
      demo.removeEventListener("close", onDemoClose);
      video.removeEventListener("playing", onDemoPlaying);
      video.removeEventListener("error", onDemoError);
      train.removeEventListener("click", onStartTraining);
      if (demo.open) {
        demo.close();
        releaseDemo();
      }
      enterAgentModeBtn.removeEventListener("click", onEnterAgentMode);
      enterGameBtn.removeEventListener("click", submitPendingModeSelection);
      playerNameInput.removeEventListener("input", onNameInput);
      playerNameInput.removeEventListener("keydown", onNameInputKeyDown);
    },
    setMuteState(muted) {
      muteToggleBtn.classList.toggle("is-muted", muted);
      muteToggleBtn.classList.toggle("is-unmuted", !muted);
      muteToggleBtn.setAttribute("aria-pressed", muted ? "true" : "false");
      const subject = agentModeSupported ? "lobby and Human sound" : "lobby ambience";
      muteToggleBtn.setAttribute("aria-label", (muted ? "Unmute " : "Mute ") + subject);
    },
    flashMuteToggle() {
      muteToggleBtn.classList.remove("flash");
      void muteToggleBtn.offsetWidth;
      muteToggleBtn.classList.add("flash");
    },
    showBanner(message, options) {
      showBanner(message, options);
    },
    getState() {
      return {
        startVisible: start.style.display !== "none",
        bannerVisible: modeBanner.classList.contains("show"),
        backgroundReady: start.dataset.backgroundReady === "true",
        assetsReady: start.dataset.assetsReady === "true",
        nameEntryReady: start.dataset.nameEntryReady === "true",
        infoReady: start.dataset.infoReady === "true",
        transitioning: start.dataset.transitioning === "true",
      };
    },
  };
}
