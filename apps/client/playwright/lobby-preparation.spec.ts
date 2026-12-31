import { expect, test } from "@playwright/test";
import { readDocumentedAgentState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

test("lobby prepares a single inert scene and accepts the final name only at launch", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => requests.push(new URL(request.url()).pathname));
  const ready = page.waitForEvent("console", {
    predicate: line => line.text().includes("[runtime:boot] runtime marked ready"),
    timeout: 90_000,
  });
  await page.goto("/?bootGate=1&floorRes=1k", { waitUntil: "domcontentloaded" });
  await expect.poll(() => requests.some(path => path.endsWith("/ak47.glb"))).toBe(true);
  await expect(page.locator("#runtime-root")).toBeAttached({ timeout: 90_000 });
  await page.getByRole("button", { name: "Human", exact: true }).click();
  const name = page.locator("#player-name-input");
  await name.fill("First");
  await ready;
  const runtime = page.locator("#runtime-root");
  await expect(runtime).toHaveCount(1);
  await expect(runtime).toHaveAttribute("inert", "");
  await expect(runtime).toBeHidden();
  const scene = await runtime.elementHandle();
  expect((await readDocumentedAgentState(page)).mode).toBe("loading-screen");
  expect(requests.some(path => path.includes("/api/run/start"))).toBe(false);
  await expect(page.locator("#start")).toHaveAttribute("data-transitioning", "false");
  await name.fill("LastChoice");
  await name.press("Enter");
  const state = await waitForRuntimeReady(page);
  expect(state.player.name).toBe("LastChoice");
  expect(state.bots.waveNumber).toBe(1);
  expect(state.bots.aliveCount).toBe(10);
  expect(await scene!.evaluate(element => element === document.getElementById("runtime-root"))).toBe(true);
  await expect(runtime).not.toHaveAttribute("inert", "");
  await expect(page.locator("#overlay")).toBeHidden();
  for (const suffix of ["/props/models.json", "/facades/models.json", "/raider.glb", "/ak47.glb"]) {
    expect(requests.filter(path => path.endsWith(suffix)), suffix).toHaveLength(1);
  }
});

test("a slow desktop starts preparing without waiting for menu art or input", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", {
    value: { effectiveType: "3g", saveData: false },
  }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/loading-screen/assets/loading-logo-*", async route => {
    await gate;
    await route.continue();
  });
  const rifle = page.waitForRequest("**/ak47.glb");
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await rifle;
    await expect(page.locator("#start")).toHaveAttribute("data-assets-ready", "false");
    expect((await readDocumentedAgentState(page)).mode).toBe("loading-screen");
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Human", exact: true })).toBeVisible();
});

test("switching to agent cancels a parked human scene and keeps the lobby API", async ({ page }) => {
  const ready = page.waitForEvent("console", {
    predicate: line => line.text().includes("[runtime:boot] runtime marked ready"),
    timeout: 90_000,
  });
  await page.goto("/?floors=blockout&walls=blockout&ao=0", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Human", exact: true }).click();
  await ready;
  await page.locator("#player-name-input").press("Escape");
  await page.getByTestId("agent-mode").click();
  await expect(page.locator("#runtime-root")).toHaveCount(0);
  expect((await readDocumentedAgentState(page)).mode).toBe("loading-screen");
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();
  await page.locator("#player-name-input").fill("AgentProbe");
  await page.locator("#player-name-input").press("Enter");
  const state = await waitForRuntimeReady(page);
  expect(state.profile.profileId).toBe("desktop-agent");
  await expect(page.locator("#runtime-root")).toHaveCount(1);
});

test("desktop Auto follows display density changes without a CSS resize", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 450 });
  const ready = page.waitForEvent("console", {
    predicate: line => line.text().includes("[runtime:boot] runtime marked ready"),
    timeout: 90_000,
  });
  await page.goto("/?floors=blockout&walls=blockout&ao=0", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Human", exact: true }).click();
  const name = page.locator("#player-name-input");
  await name.fill("DisplayProbe");
  await ready;
  const canvas = page.getByTestId("game-canvas");
  await expect(canvas).toHaveJSProperty("width", 800);
  const moveDisplay = (ratio: number) => page.evaluate(ratio => {
    Object.defineProperty(window, "devicePixelRatio", { value: ratio, configurable: true });
  }, ratio);
  await moveDisplay(2);
  await name.press("Enter");
  await expect(page.locator("#overlay")).toBeHidden({ timeout: 90_000 });
  await expect(canvas).toHaveJSProperty("width", 1600);
  await moveDisplay(1);
  await expect(canvas).toHaveJSProperty("width", 800);
  expect(await page.evaluate(() => window.innerWidth)).toBe(800);
});

test("save-data defers heavy assets and a slow start shows feedback only after submission", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const models: string[] = [];
  page.on("request", req => { if (req.url().endsWith(".glb")) models.push(req.url()); });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/assets/models/weapons/ak47-next/ak47.glb", async route => {
    await gate;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Human", exact: true }).click();
  await page.locator("#player-name-input").fill("SlowProbe");
  expect(models).toHaveLength(0);
  const enter = page.locator("#enter-game-btn");
  await expect(page.locator("#launch-status")).toBeHidden();
  await enter.click({ trial: true });
  const original = await enter.boundingBox();
  try {
    const weapon = page.waitForRequest("**/ak47.glb");
    await enter.click();
    await weapon;
    // Keep the form locked in place under the loading indicator.
    await page.waitForTimeout(600);
    await expect(page.locator("#overlay")).toBeVisible();
    await expect(page.locator("#player-name-input")).toHaveValue("SlowProbe");
    await expect(enter).toHaveText("Enter game");
    await expect(enter).toBeDisabled();
    expect(await enter.boundingBox()).toEqual(original);
    await expect(page.locator("#launch-status")).toBeVisible();
    await expect(page.locator("#launch-status")).toHaveText("Loading Bazaar…");
    await expect(page.locator("#lobby-record")).toBeVisible();
    await expect(page.locator("[data-launch-feedback], #start progress")).toHaveCount(0);
    await expect(page.locator("#start")).toHaveCSS("cursor", "default");
    await expect(page.locator("#mode-banner")).not.toHaveClass(/show/);
  } finally {
    release();
  }
  await waitForRuntimeReady(page);
  await expect(page.locator("#overlay")).toBeHidden();
});
