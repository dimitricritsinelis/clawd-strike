import { expect, test, type Locator, type Page } from "@playwright/test";
import { createSharedChampion } from "../../shared/highScore";
import { getGameplayTuning } from "../src/runtime/tuning/gameplayTuning";
import {
  advanceRuntime,
  attachConsoleRecorder,
  getDocumentedAgentApiStatus,
  gotoAgentRuntime,
  gotoAgentRuntimeViaUi,
  readDocumentedAgentState,
  restartPublicAgentRun,
} from "../scripts/lib/runtimePlaywright.mjs";

const AGENT_GAMEPLAY_TUNING = getGameplayTuning("desktop-agent");
const AGENT_WAVE_ONE_PRESSURE = AGENT_GAMEPLAY_TUNING.waves.pressure.waveBands.find((band) => (
  band.minWave <= 1 && (band.maxWaveInclusive === null || band.maxWaveInclusive >= 1)
));
if (!AGENT_WAVE_ONE_PRESSURE) throw new Error("Missing desktop-agent wave-one pressure tuning");
const RETRY_STEP_MS = 500;
const REQUIRED_RETRY_DEATHS = 2;
const RETRY_COMBAT_WINDOW_S = Math.ceil(AGENT_WAVE_ONE_PRESSURE.fullPressureS + 30);
const MAX_RETRY_STEPS = Math.ceil(
  (REQUIRED_RETRY_DEATHS * RETRY_COMBAT_WINDOW_S * 1_000) / RETRY_STEP_MS,
);

function expectFeedbackShape(feedback: unknown) {
  if (feedback === null || feedback === undefined) return;

  expect(typeof feedback).toBe("object");
  const payload = feedback as Record<string, unknown>;
  expect(Object.keys(payload).every((key) => key === "episodeId" || key === "recentEvents")).toBe(true);

  if ("episodeId" in payload && payload.episodeId !== undefined) {
    expect(typeof payload.episodeId === "string" || typeof payload.episodeId === "number").toBe(true);
  }

  if (!("recentEvents" in payload) || payload.recentEvents === undefined) {
    return;
  }

  expect(Array.isArray(payload.recentEvents)).toBe(true);
  const recentEvents = payload.recentEvents as Array<Record<string, unknown>>;
  expect(recentEvents.length).toBeLessThanOrEqual(24);

  for (const event of recentEvents) {
    expect(typeof event.id).toBe("number");
    expect(Number.isInteger(event.id)).toBe(true);
    expect([
      "damage-taken",
      "enemy-hit",
      "kill",
      "wave-complete",
      "backup-started",
      "backup-interrupted",
      "backup-completed",
      "reload-start",
      "reload-end",
    ]).toContain(event.type);
    expect(Object.keys(event).every((key) => key === "id" || key === "type" || key === "amount" || key === "direction")).toBe(true);
    if ("direction" in event) {
      expect(event.type).toBe("damage-taken");
      expect(["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"]).toContain(event.direction);
    }
    if (event.type === "damage-taken" && "amount" in event && event.amount !== undefined) {
      expect(typeof event.amount).toBe("number");
    } else {
      expect("amount" in event && event.amount !== undefined).toBe(false);
    }
  }
}

async function readSelectionState(page: Page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    return {
      type: selection?.type ?? "None",
      text: selection?.toString() ?? "",
      rangeCount: selection?.rangeCount ?? 0,
    };
  });
}

function isEffectivelyEmptySelection(selection: Awaited<ReturnType<typeof readSelectionState>>) {
  return selection.text === ""
    && selection.rangeCount <= 1
    && (selection.type === "None" || selection.type === "Caret");
}

async function expectNoSelection(page: Page) {
  // Chromium may preserve an empty caret after drag/click without leaving selected text behind.
  await expect
    .poll(async () => isEffectivelyEmptySelection(await readSelectionState(page)))
    .toBe(true);
}

async function readPublicState(page: Page) {
  return page.evaluate(() => {
    const raw = window.agent_observe?.() ?? window.render_game_to_text?.() ?? null;
    if (typeof raw !== "string") {
      return null;
    }

    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });
}

async function expectLoadingScreenMode(page: Page) {
  await expect.poll(async () => {
    const state = await readPublicState(page);
    return state?.mode ?? null;
  }).toBe("loading-screen");
}

async function readInputColor(locator: Locator) {
  return locator.evaluate((element) => window.getComputedStyle(element).color);
}

async function readPlaceholderColor(locator: Locator) {
  return locator.evaluate((element) => window.getComputedStyle(element, "::placeholder").color);
}

async function dragAcrossSelector(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) {
    throw new Error(`Unable to drag across missing selector: ${selector}`);
  }

  await page.mouse.move(box.x + 24, box.y + 24);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 24, box.y + box.height - 24, { steps: 18 });
  await page.mouse.up();
}

async function clearBrowserCache(page: Page) {
  try {
    const client = await page.context().newCDPSession(page);
    await client.send("Network.enable");
    await client.send("Network.clearBrowserCache");
    await client.detach();
  } catch {
    // Chromium-only cache clearing; ignore when unavailable.
  }
}

async function readLoadingScreenRevealState(page: Page) {
  return page.evaluate(() => {
    const start = document.querySelector<HTMLElement>("#start");
    const overlay = document.querySelector<HTMLElement>("#loading-screen-overlay");
    const banner = document.querySelector<HTMLElement>("#mode-banner");
    const nameplate = document.querySelector<HTMLImageElement>(".name-entry img");
    const infoScreenArt = document.querySelector<HTMLImageElement>(".info-screen-art-img");
    const overlayStyle = overlay ? window.getComputedStyle(overlay) : null;
    const images = Array.from(document.querySelectorAll<HTMLImageElement>("#loading-screen-overlay img")).map((image) => ({
      currentSrc: image.currentSrc,
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    }));

    return {
      backgroundReady: start?.dataset.backgroundReady ?? null,
      assetsReady: start?.dataset.assetsReady ?? null,
      nameEntryReady: start?.dataset.nameEntryReady ?? null,
      nameEntryVisible: start?.dataset.nameEntryVisible ?? null,
      infoReady: start?.dataset.infoReady ?? null,
      infoVisible: start?.dataset.infoVisible ?? null,
      overlayOpacity: overlayStyle?.opacity ?? null,
      overlayVisibility: overlayStyle?.visibility ?? null,
      nameplateImage: nameplate?.currentSrc ?? null,
      nameplateLoaded: !!nameplate?.complete && nameplate.naturalWidth > 0,
      infoScreenImageSrc: infoScreenArt?.currentSrc ?? "",
      bannerVisible: banner?.classList.contains("show") ?? false,
      bannerText: banner?.textContent?.trim() ?? "",
      images,
    };
  });
}

test("exposes the public agent contract before runtime boot", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  await page.route("**/api/high-score*", (route) => route.fulfill({ json: { champion: null } }));

  await page.goto(new URL("/", testInfo.project.use.baseURL as string).toString(), {
    waitUntil: "domcontentloaded",
  });

  const state = await page.evaluate(() => {
    if (typeof window.agent_observe !== "function") {
      throw new Error("agent_observe is unavailable on the loading screen");
    }
    return JSON.parse(window.agent_observe());
  });

  expect(state.contract).toBe("public-agent-v1");
  expect(state.mode).toBe("loading-screen");
  expect(state.runtimeReady).toBe(false);
  expect(state.score?.scope).toBe("browser-session");
  expect(state.sharedChampion).toBeNull();
  expect(state.health).toBeNull();
  expect(state.ammo).toBeNull();
  expect("feedback" in state).toBe(true);
  expect(state.feedback ?? null).toBeNull();
  expect(state.perception).toEqual({ visibleTargets: [], movementBlocked: false });
  expect(recorder.counts().errorCount).toBe(0);
});

test("reveals the loading-screen overlay only after the first-paint art is fully ready", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;
  let delayedButtonRequestCount = 0;
  let releaseButtons!: () => void;
  const buttonsReady = new Promise<void>(resolve => { releaseButtons = resolve; });

  await page.route("**/loading-screen/assets/*", async (route) => {
    const url = route.request().url();
    if (/\/loading-button-(human|agent|skill-md|enter-agent-mode)-(desktop|mobile)\.(avif|webp)$/.test(url)) {
      delayedButtonRequestCount += 1;
      await buttonsReady;
    }
    await route.continue();
  });
  await clearBrowserCache(page);

  await page.goto(new URL("/", baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });

  try {
    await expect.poll(() => delayedButtonRequestCount).toBeGreaterThan(0);
    await page.waitForSelector("#start[data-background-ready=\"true\"]");

    await expect.poll(async () => readLoadingScreenRevealState(page)).toMatchObject({
      backgroundReady: "true",
      assetsReady: "false",
      overlayOpacity: "0",
      overlayVisibility: "hidden",
    });

    const stalledOverlayState = await readLoadingScreenRevealState(page);
    expect(
      stalledOverlayState.images.some((image) => image.currentSrc.length === 0 || image.complete === false || image.naturalWidth === 0),
    ).toBe(true);
  } finally {
    releaseButtons();
  }

  await page.waitForSelector("#start[data-assets-ready=\"true\"]", { timeout: 20_000 });

  const readyOverlayState = await readLoadingScreenRevealState(page);
  expect(readyOverlayState.backgroundReady).toBe("true");
  expect(readyOverlayState.assetsReady).toBe("true");
  expect(Number(readyOverlayState.overlayOpacity)).toBeGreaterThan(0.99);
  expect(readyOverlayState.overlayVisibility).toBe("visible");
  expect(readyOverlayState.images.length).toBeGreaterThan(0);
  expect(
    readyOverlayState.images.every((image) =>
      image.currentSrc.length > 0
      && image.complete
      && image.naturalWidth > 0
      && image.naturalHeight > 0),
  ).toBe(true);
  expect(readyOverlayState.images.every((image) => /\.(avif|webp)$/.test(image.currentSrc))).toBe(true);

  await page.waitForTimeout(250);
  // Hidden name-entry/info art may finish preloading after the first-paint
  // overlay is ready. Assert the visible overlay stays ready, not that those
  // independent background requests stop progressing.
  expect(await readLoadingScreenRevealState(page)).toMatchObject({
    backgroundReady: "true",
    assetsReady: "true",
    overlayOpacity: readyOverlayState.overlayOpacity,
    overlayVisibility: "visible",
    images: readyOverlayState.images,
    nameEntryVisible: "false",
    infoVisible: "false",
    bannerVisible: readyOverlayState.bannerVisible,
    bannerText: readyOverlayState.bannerText,
  });
  expect(recorder.counts().errorCount).toBe(0);
});

test("keeps name-entry hidden until the nameplate art is ready for both human and agent flows", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;
  let delayNameplate = false;
  let delayedNameplateRequestCount = 0;
  let releaseNameplateRequest: (() => void) | null = null;

  await page.route("**/loading-screen/assets/*", async (route) => {
    const url = route.request().url();
    if (delayNameplate && /\/loading-nameplate-callsign-(desktop|mobile)\.webp$/.test(url)) {
      delayedNameplateRequestCount += 1;
      await new Promise<void>((resolve) => {
        releaseNameplateRequest = resolve;
      });
    }
    await route.continue();
  });

  async function runNameEntryDelayScenario(openNameEntry: () => Promise<void>) {
    delayNameplate = true;
    releaseNameplateRequest = null;
    const baselineRequestCount = delayedNameplateRequestCount;

    await clearBrowserCache(page);
    await page.goto(new URL("/", baseUrl).toString(), {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector("#start[data-assets-ready=\"true\"]");

    await openNameEntry();
    await expect.poll(() => delayedNameplateRequestCount).toBeGreaterThan(baselineRequestCount);
    await expect.poll(async () => readLoadingScreenRevealState(page)).toMatchObject({
      nameEntryReady: "false",
      nameEntryVisible: "false",
    });

    // Assigned inside the route handler, which control-flow analysis cannot see.
    const pendingRelease = releaseNameplateRequest as (() => void) | null;
    if (!pendingRelease) {
      throw new Error("Expected the delayed nameplate request to be pending");
    }
    pendingRelease();
    delayNameplate = false;

    await page.waitForSelector("#start[data-name-entry-ready=\"true\"][data-name-entry-visible=\"true\"]");
    const readyState = await readLoadingScreenRevealState(page);
    expect(readyState.nameplateLoaded).toBe(true);
    expect(readyState.nameplateImage).toContain("loading-nameplate-callsign");
    expect(readyState.nameplateImage).toContain(".webp");
  }

  await runNameEntryDelayScenario(async () => {
    await page.click("#single-player-btn");
  });

  await expect(page.getByTestId("agent-name")).toBeVisible();
  await page.getByTestId("agent-name").press("Escape");
  await expect(page.getByTestId("agent-name")).not.toBeVisible();

  await runNameEntryDelayScenario(async () => {
    await page.getByTestId("agent-mode").click();
    await page.locator("#info-btn").click();
    await page.getByTestId("play").click();
  });

  await expect(page.getByTestId("agent-name")).toBeVisible();
  expect(recorder.counts().errorCount).toBe(0);
});

test("suppresses native loading-screen selection while preserving name-entry flow", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;

  await page.goto(new URL("/", baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#start[data-assets-ready=\"true\"]");

  await dragAcrossSelector(page, ".logo-img");
  await expectNoSelection(page);

  await dragAcrossSelector(page, ".option-img");
  await expectNoSelection(page);

  await page.click("#info-btn");
  await expect(page.locator(".info-screen-art-img")).toBeVisible();
  await expect
    .poll(async () => readLoadingScreenRevealState(page))
    .toMatchObject({ infoScreenImageSrc: expect.stringMatching(/\.webp$/) });
  await dragAcrossSelector(page, ".info-screen-art-img");
  await expectNoSelection(page);

  await page.click("#info-btn");
  await page.getByTestId("agent-mode").click();
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();

  const agentNameInput = page.getByTestId("agent-name");
  await expect(agentNameInput).toBeVisible();
  await expect(agentNameInput).toBeFocused();
  await agentNameInput.fill("SelectGuard");
  await expect(agentNameInput).toHaveValue("SelectGuard");
  await agentNameInput.press("Escape");

  await expect(agentNameInput).not.toBeVisible();
  await expect(page.locator("#single-player-btn")).toBeFocused();

  await page.getByTestId("agent-mode").click();
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();
  await expect(agentNameInput).toBeFocused();
  await agentNameInput.fill("SelectGuard");
  await agentNameInput.press("Enter");

  await page.waitForFunction(() => {
    const read = () => {
      if (typeof window.agent_observe === "function") {
        return window.agent_observe();
      }
      if (typeof window.render_game_to_text === "function") {
        return window.render_game_to_text();
      }
      return null;
    };

    const raw = read();
    if (typeof raw !== "string") return false;

    try {
      const state = JSON.parse(raw);
      return state.mode === "runtime" && state.runtimeReady === true;
    } catch {
      return false;
    }
  }, { timeout: 20_000 });

  expect(recorder.counts().errorCount).toBe(0);
});

test("requires a valid agent name before start and marks invalid input in red", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;

  await page.goto(new URL("/", baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#start[data-assets-ready=\"true\"]");

  await page.getByTestId("agent-mode").click();
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();

  const agentNameInput = page.getByTestId("agent-name");
  await expect(agentNameInput).toBeVisible();
  await expect(agentNameInput).toHaveAttribute("aria-invalid", "true");
  expect(await readPlaceholderColor(agentNameInput)).toBe("rgba(47, 26, 11, 0.8)");

  await agentNameInput.press("Enter");
  await expectLoadingScreenMode(page);

  await agentNameInput.fill("Bad<Name");
  await expect(agentNameInput).toHaveAttribute("aria-invalid", "true");
  expect(await readInputColor(agentNameInput)).toBe("rgb(156, 51, 43)");
  await agentNameInput.press("Enter");
  await expectLoadingScreenMode(page);

  await agentNameInput.fill("Sh1thead");
  await expect(agentNameInput).toHaveAttribute("aria-invalid", "true");
  await agentNameInput.press("Enter");
  await expectLoadingScreenMode(page);

  await agentNameInput.fill("SelectGuard");
  await expect(agentNameInput).toHaveAttribute("aria-invalid", "false");
  await agentNameInput.press("Enter");

  await page.waitForFunction(() => {
    const raw = window.agent_observe?.() ?? window.render_game_to_text?.() ?? null;
    if (typeof raw !== "string") return false;

    try {
      const state = JSON.parse(raw);
      return state.mode === "runtime" && state.runtimeReady === true;
    } catch {
      return false;
    }
  }, { timeout: 20_000 });

  expect(recorder.counts().errorCount).toBe(0);
});

test("requires a valid human name before start", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;

  await page.goto(new URL("/", baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#start[data-assets-ready=\"true\"]");

  await page.click("#single-player-btn");

  const nameInput = page.getByTestId("agent-name");
  await expect(nameInput).toBeVisible();
  await expect(nameInput).toHaveAttribute("aria-invalid", "true");
  expect(await readPlaceholderColor(nameInput)).toBe("rgba(47, 26, 11, 0.8)");

  await nameInput.fill("...");
  await expect(nameInput).toHaveAttribute("aria-invalid", "true");
  await nameInput.press("Enter");
  await expectLoadingScreenMode(page);

  await nameInput.fill("Human-Probe");
  await expect(nameInput).toHaveAttribute("aria-invalid", "false");
  await nameInput.press("Enter");

  await page.waitForFunction(() => {
    const raw = window.agent_observe?.() ?? window.render_game_to_text?.() ?? null;
    if (typeof raw !== "string") return false;

    try {
      const state = JSON.parse(raw);
      return state.mode === "runtime" && state.runtimeReady === true;
    } catch {
      return false;
    }
  }, { timeout: 20_000 });

  expect(recorder.counts().errorCount).toBe(0);
});

test("blocks invalid autostart names and returns to focused name entry", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;

  await page.goto(new URL("/?autostart=agent", baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });

  const missingNameInput = page.getByTestId("agent-name");
  await expect(missingNameInput).toBeVisible();
  await expect(missingNameInput).toBeFocused();
  await expect(missingNameInput).toHaveAttribute("aria-invalid", "true");
  expect(await readPlaceholderColor(missingNameInput)).toBe("rgba(47, 26, 11, 0.8)");
  await expectLoadingScreenMode(page);

  await page.goto(new URL("/?autostart=agent&name=Bad%3CName", baseUrl).toString(), {
    waitUntil: "domcontentloaded",
  });

  const invalidNameInput = page.getByTestId("agent-name");
  await expect(invalidNameInput).toBeVisible();
  await expect(invalidNameInput).toBeFocused();
  await expect(invalidNameInput).toHaveValue("Bad<Name");
  await expect(invalidNameInput).toHaveAttribute("aria-invalid", "true");
  expect(await readInputColor(invalidNameInput)).toBe("rgb(156, 51, 43)");
  await expectLoadingScreenMode(page);

  expect(recorder.counts().errorCount).toBe(0);
});

test("keeps the public agent payload fair and minimal in runtime", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  const champion = createSharedChampion({
    holderName: "AutoRecord",
    score: 2_000,
    controlMode: "agent",
    updatedAt: "2026-03-07T12:05:00.000Z",
    identity: AGENT_GAMEPLAY_TUNING.identity,
  });
  await page.route("**/api/high-score*", (route) => {
    const profileId = new URL(route.request().url()).searchParams.get("profileId");
    return route.fulfill({ json: { champion: profileId === champion.profileId ? champion : null } });
  });
  await gotoAgentRuntime(page, {
    baseUrl: testInfo.project.use.baseURL as string,
    agentName: "PublicProbe",
    extraSearchParams: {
      floors: "blockout",
      walls: "blockout",
      ao: 0,
    },
  });

  const state = await page.evaluate(() => {
    if (typeof window.agent_observe !== "function") {
      throw new Error("agent_observe is unavailable in runtime");
    }
    return JSON.parse(window.agent_observe());
  });

  expect(state.contract).toBe("public-agent-v1");
  expect(state.mode).toBe("runtime");
  expect(state.runtimeReady).toBe(true);
  expect(state.gameplay?.alive).toBe(true);
  expect(state.health).toBeGreaterThan(0);
  expect(state.assault).toEqual({
    remainingS: expect.any(Number), stage: 1, enemiesAlive: 10, callRemainingS: 0,
  });
  expect(state.activeBuffs).toEqual([]);
  expect(state.kit).toEqual({
    weapon: expect.stringMatching(/^(ak47|m4|smg)$/),
    squad: expect.stringMatching(/^(raiders|british|brazilian)$/),
    bodyDamage: expect.any(Number), headDamage: 100, reloadS: expect.any(Number), rpm: expect.any(Number),
  });
  expect(state.assault.remainingS).toBeGreaterThan(115);
  expect(state.assault.remainingS).toBeLessThanOrEqual(120);
  expect(state.ammo).toEqual({
    mag: expect.any(Number),
    reserve: expect.any(Number),
    reloading: expect.any(Boolean),
  });
  expect(state.score).toEqual({
    current: expect.any(Number),
    best: expect.any(Number),
    lastRun: null,
    scope: "browser-session",
  });
  await expect.poll(async () => (await readDocumentedAgentState(page)).sharedChampion).toEqual(champion);
  expect(state.lastRunSummary).toBeNull();
  expectFeedbackShape(state.feedback ?? null);

  for (const forbiddenKey of [
    "agent",
    "anchorsDebug",
    "assets",
    "bots",
    "landmarks",
    "map",
    "perf",
    "player",
    "props",
    "render",
    "shot",
    "view",
    "weapon",
  ]) {
    expect(forbiddenKey in state).toBe(false);
  }

  expect(recorder.counts().errorCount).toBe(0);
});

test("keeps public feedback bounded, whitelisted, and episode-scoped", async ({ page }, testInfo) => {
  const recorder = attachConsoleRecorder(page);
  await gotoAgentRuntime(page, {
    baseUrl: testInfo.project.use.baseURL as string,
    agentName: "FeedbackProbe",
  });

  const initialState = await readDocumentedAgentState(page);
  expectFeedbackShape(initialState.feedback ?? null);
  const initialEpisodeId = Number(initialState.feedback?.episodeId ?? 0);

  await page.evaluate(() => {
    window.agent_apply_action?.({ fire: true });
  });
  await advanceRuntime(page, 150);
  await page.evaluate(() => {
    window.agent_apply_action?.({ reload: true });
  });

  await expect.poll(async () => {
    const state = await readDocumentedAgentState(page);
    return state.feedback?.recentEvents?.map((event: { type: string }) => event.type) ?? [];
  }).toContain("reload-start");

  await expect.poll(async () => {
    const state = await readDocumentedAgentState(page);
    return state.feedback?.recentEvents?.map((event: { type: string }) => event.type) ?? [];
  }).toContain("reload-end");

  const feedbackState = await readDocumentedAgentState(page);
  expectFeedbackShape(feedbackState.feedback ?? null);
  expect(Number(feedbackState.feedback?.episodeId ?? 0)).toBe(initialEpisodeId);

  const feedbackJson = JSON.stringify(feedbackState.feedback ?? null).toLowerCase();
  for (const forbiddenSnippet of [
    "enemyid",
    "position",
    "coordinates",
    "zone",
    "route",
    "seed",
    "los",
    "landmark",
  ]) {
    expect(feedbackJson).not.toContain(forbiddenSnippet);
  }
  expect(recorder.counts().errorCount).toBe(0);
});

test("supports the documented no-context death and retry loop", async ({ page }, testInfo) => {
  test.slow();
  const recorder = attachConsoleRecorder(page);
  const baseUrl = testInfo.project.use.baseURL as string;

  await page.goto(new URL("/skills.md", baseUrl).toString(), { waitUntil: "domcontentloaded" });
  const skillsText = (await page.textContent("body")) ?? "";
  for (const requiredSnippet of [
    "[data-testid=\"agent-mode\"]",
    "#info-btn",
    "[data-testid=\"play\"]",
    "[data-testid=\"agent-name\"]",
    "[data-testid=\"play-again\"]",
    "Contract mismatch",
    "render_game_to_text",
    "agent_observe",
  ]) {
    expect(skillsText).toContain(requiredSnippet);
  }

  await gotoAgentRuntimeViaUi(page, {
    baseUrl,
    agentName: "RetryProbe",
  });

  const apiStatus = await getDocumentedAgentApiStatus(page);
  expect(apiStatus.agentApplyAction).toBe(true);
  expect(apiStatus.advanceTime).toBe(true);
  expect(apiStatus.agentObserve || apiStatus.renderGameToText).toBe(true);

  let deaths = 0;
  let respawns = 0;
  let previousAlive = true;

  for (let step = 0; step < MAX_RETRY_STEPS && deaths < REQUIRED_RETRY_DEATHS; step += 1) {
    const state = await readDocumentedAgentState(page);
    const alive = state.gameplay?.alive === true;
    const gameOverVisible = state.gameplay?.gameOverVisible === true;

    if (!alive || gameOverVisible) {
      const deathLastRun = state.score?.lastRun ?? null;
      const deathLastRunSummary = state.lastRunSummary ?? null;
      expect(state.perception).toEqual({ visibleTargets: [], movementBlocked: false });
      if (previousAlive) {
        deaths += 1;
        expect(deathLastRun).not.toBeNull();
        expect(deathLastRunSummary).not.toBeNull();
      }

      const restartedState = await restartPublicAgentRun(page);
      expect(restartedState.perception.movementBlocked).toBe(false);
      expect(Array.isArray(restartedState.perception.visibleTargets)).toBe(true);
      expect(restartedState.health).toBe(100);
      expect(restartedState.score?.current).toBe(0);
      expect(restartedState.score?.lastRun ?? null).toBe(deathLastRun);
      expect(restartedState.lastRunSummary?.finalScore ?? null).toBe(deathLastRunSummary?.finalScore ?? null);
      expectFeedbackShape(restartedState.feedback ?? null);
      expect(Number(restartedState.feedback?.episodeId ?? 0)).toBeGreaterThan(Number(state.feedback?.episodeId ?? 0));
      expect((restartedState.feedback?.recentEvents ?? []).length).toBeLessThanOrEqual(24);

      respawns += 1;
      previousAlive = true;
      continue;
    }

    previousAlive = true;
    await page.evaluate(({ stepIndex }) => {
      const fire = stepIndex % 10 === 0;
      const moveX = stepIndex % 60 < 30 ? 0.25 : -0.2;
      const lookYawDelta = stepIndex % 2 === 0 ? 1.35 : -0.7;
      window.agent_apply_action?.({
        moveX,
        moveZ: 1,
        lookYawDelta,
        fire,
      });
    }, { stepIndex: step });
    await advanceRuntime(page, RETRY_STEP_MS);
  }

  expect(deaths).toBeGreaterThanOrEqual(REQUIRED_RETRY_DEATHS);
  expect(respawns).toBeGreaterThanOrEqual(REQUIRED_RETRY_DEATHS);
  expect(recorder.counts().errorCount).toBe(0);
});
