import { expect, test, type Page } from "@playwright/test";
import { readDocumentedAgentState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

const human = "/?autostart=human&name=GraphicsProbe&audio=0&floors=blockout&walls=blockout&ao=0";

async function expectRetry(page: Page, message: RegExp) {
  await expect(page.locator("#mode-banner.show")).toHaveText(message, { timeout: 90_000 });
  await expect(page.locator("#runtime-root")).toHaveCount(0);
  await expect(page.locator("#overlay")).toBeVisible();
  await expect(page.locator("#player-name-input")).toHaveValue("GraphicsProbe");
  await expect(page.locator("#player-name-input")).toBeEditable();
  await expect(page.locator("#loading-screen-overlay")).not.toHaveAttribute("inert", "");
  await expect(page.locator("#enter-game-btn")).toBeEnabled();
  expect(await readDocumentedAgentState(page)).toMatchObject({ mode: "loading-screen", runtimeReady: false });
}

for (const failure of ["no WebGL 2", "renderer setup exception"] as const) {
  test(`${failure} keeps the human lobby usable without starting a match or downloading assets`, { tag: "@smoke" }, async ({ page }) => {
    const requests: string[] = [];
    page.on("request", req => {
      const path = new URL(req.url()).pathname;
      if (/^\/(assets|maps|api\/run)\//.test(path)) requests.push(path);
    });
    const phases: string[] = [];
    page.on("console", msg => { if (msg.text().startsWith("[runtime:boot]")) phases.push(msg.text()); });
    await page.addInitScript(failure => {
      const original = HTMLCanvasElement.prototype.getContext;
      const calls: string[] = [];
      Object.assign(window, { contextRequests: calls });
      Object.assign(HTMLCanvasElement.prototype, {
        getContext(this: HTMLCanvasElement, type: string, options?: WebGLContextAttributes) {
          if (type.includes("webgl")) calls.push(type);
          if (type === "webgl2" && failure === "no WebGL 2") return null;
          return Reflect.apply(original, this, [type, options]);
        },
      });
      if (failure === "renderer setup exception") {
        WebGL2RenderingContext.prototype.getShaderPrecisionFormat = () => { throw new Error("Three setup failed"); };
      }
    }, failure);
    await page.goto(human, { waitUntil: "domcontentloaded" });
    await expectRetry(page, /WebGL 2 unavailable/);
    const calls = await page.evaluate(() => (window as Window & { contextRequests?: string[] }).contextRequests);
    expect(calls?.every(type => type === "webgl2")).toBe(true);
    if (failure === "no WebGL 2") expect(calls).toHaveLength(2);
    expect(phases).toEqual([]);
    expect(requests).toEqual([]);
  });
}

test("retry uses a fresh WebGL 2 canvas and loss during play returns to a working lobby", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", req => { if (req.url().includes("/api/run/")) requests.push(req.url()); });
  await page.addInitScript(() => {
    // Exercise a real player's competitive lifecycle against the local test server.
    Object.defineProperty(navigator, "webdriver", { value: false });
    const original = HTMLCanvasElement.prototype.getContext;
    const attempts = new Set<HTMLCanvasElement>();
    Object.assign(HTMLCanvasElement.prototype, {
      getContext(this: HTMLCanvasElement, type: string, attributes?: WebGLContextAttributes) {
        if (type === "webgl2" && !attempts.has(this)) {
          attempts.add(this);
          if (attempts.size === 1) return null;
          if (attempts.size === 2) {
            this.dataset.retry = String(!attributes?.antialias && !attributes?.desynchronized && !attributes?.powerPreference);
          }
        }
        return Reflect.apply(original, this, [type, attributes]);
      },
    });
  });
  await page.goto(human + "&practice=0", { waitUntil: "domcontentloaded" });
  const state = await waitForRuntimeReady(page, { timeoutMs: 90_000 });
  expect(state.boot.hiddenWarmupRenderDone).toBe(true);
  await expect(page.locator("#overlay")).toBeHidden();
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(window.render_game_to_text!());
    return state.perf.visible === false && state.perf.drawCalls > 0
      && state.perf.fps > 0 && state.perf.msPerFrame > 0;
  }), { timeout: 60_000 }).toBe(true);
  const canvas = page.getByTestId("game-canvas");
  await expect(canvas).toHaveAttribute("data-retry", "true");
  await expect.poll(() => requests.length).toBe(1);
  await canvas.evaluate(element => {
    const gl = (element as HTMLCanvasElement).getContext("webgl2")!;
    gl.getExtension("WEBGL_lose_context")!.loseContext();
  });
  await expectRetry(page, /Graphics connection lost/);
  expect(requests).toHaveLength(1);
  await page.locator("#enter-game-btn").click();
  const next = await waitForRuntimeReady(page, { timeoutMs: 90_000 });
  expect(next.player.name).toBe("GraphicsProbe");
  expect(next.boot.hiddenWarmupRenderDone).toBe(true);
  await expect(canvas).toHaveCount(1);
  await expect(page.locator("#overlay")).toBeHidden();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests.every(url => url.endsWith("/api/run/start"))).toBe(true);
});

test("a context lost while submitting the first draw cannot reach the countdown", async ({ page }) => {
  const phases: string[] = [];
  page.on("console", msg => { if (msg.text().includes("runtime marked ready")) phases.push(msg.text()); });
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.fenceSync;
    WebGL2RenderingContext.prototype.fenceSync = function(condition, flags) {
      if ((this.canvas as HTMLCanvasElement).dataset.testid === "game-canvas") {
        this.getExtension("WEBGL_lose_context")!.loseContext();
      }
      return original.call(this, condition, flags);
    };
  });
  await page.goto(human, { waitUntil: "domcontentloaded" });
  await expectRetry(page, /Graphics connection lost|Could not draw/);
  expect(phases).toEqual([]);
});

test("an incomplete HDR target falls back to a playable direct canvas", async ({ page }) => {
  const quality: string[] = [];
  page.on("console", msg => {
    if (msg.text().startsWith("[renderer:quality] ")) quality.push(msg.text().slice("[renderer:quality] ".length));
  });
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.checkFramebufferStatus;
    WebGL2RenderingContext.prototype.checkFramebufferStatus = function(target) {
      if (this.getParameter(this.FRAMEBUFFER_BINDING)) {
        (this.canvas as HTMLCanvasElement).dataset.failedHdr = "true";
        return this.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
      }
      return original.call(this, target);
    };
  });
  await page.goto(human.replace("ao=0", "ao=1"), { waitUntil: "domcontentloaded" });
  const state = await waitForRuntimeReady(page, { timeoutMs: 90_000 });
  expect(state.boot.hiddenWarmupRenderDone).toBe(true);
  await expect(page.getByTestId("game-canvas")).toHaveAttribute("data-failed-hdr", "true");
  await expect(page.locator("#overlay")).toBeHidden();
  expect(JSON.parse(quality[0]!)).toMatchObject({ aoPixelRatio: 0, composerSamples: 0, post: false });
});
