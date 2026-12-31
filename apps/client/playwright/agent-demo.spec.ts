import { expect, test } from "@playwright/test";

test("the scripted demo plays on demand without starting a run or spending a ticket", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const media: string[] = [];
  const runs: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/agent-demo.")) media.push(path);
    if (path === "/api/agent/course" || (path === "/api/agent" && request.method() === "POST")) runs.push(path);
  });
  await page.goto("/?mode=agent&qa=1&audio=0", { waitUntil: "domcontentloaded" });
  const watch = page.getByRole("button", { name: "Watch demo" });
  await expect(watch).toBeVisible();
  expect(media).toEqual([]);
  await watch.click();
  const demo = page.getByRole("dialog", { name: "Agent demo" });
  await expect(demo.locator(".demo-toolbar")).toHaveText("Back Start live training");
  const video = demo.locator("video");
  await expect(video).toHaveJSProperty("muted", true);
  await expect(video).toHaveJSProperty("controls", true);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await expect(video).toHaveJSProperty("videoWidth", 1920);
  await expect(video).toHaveJSProperty("videoHeight", 1080);
  const source = await video.getAttribute("src");
  expect(["/agent-demo.mp4", "/agent-demo.av1.mp4"]).toContain(source);
  expect([...new Set(media.filter(path => path.endsWith(".mp4")))]).toEqual([source]);
  await video.evaluate((v: HTMLVideoElement) => { v.textTracks[0]!.mode = "showing"; });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.textTracks[0]?.cues?.length ?? 0)).toBeGreaterThan(0);
  for (const width of [1440, 640, 320]) {
    await page.setViewportSize({ width, height: width === 640 ? 400 : 900 });
    await expect(video).toBeInViewport({ ratio: 1 });
    await expect(demo.getByRole("button", { name: "Start live training" })).toBeInViewport({ ratio: 1 });
    await expect(demo.getByRole("button", { name: "Back" })).toBeInViewport({ ratio: 1 });
  }
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - .2; });
  await expect(video).toHaveJSProperty("ended", true);
  await page.keyboard.press("Escape");
  await expect(watch).toBeFocused();
  await expect(page.locator("#agent-demo video")).not.toHaveAttribute("src");
  await expect(page.locator("#agent-demo video")).toHaveJSProperty("paused", true);
  expect(runs).toEqual([]);
});

test("a missing demo leaves Back and live training available and respects the lobby sound setting", async ({ page }) => {
  await page.route("**/agent-demo*.mp4", route => route.abort());
  await page.goto("/?mode=agent&qa=1&audio=1", { waitUntil: "domcontentloaded" });
  const watch = page.getByRole("button", { name: "Watch demo" });
  const demo = page.getByRole("dialog", { name: "Agent demo" });
  for (const muted of [false, true]) {
    await watch.click();
    await expect(demo.getByRole("status")).toContainText("Demo unavailable");
    await expect(demo.locator("video")).toHaveJSProperty("muted", muted);
    await expect(demo.getByRole("button", { name: "Start live training" })).toBeEnabled();
    await demo.getByRole("button", { name: "Back" }).click();
    await expect(watch).toBeFocused();
    if (!muted) await page.locator("#mute-toggle-btn").click();
  }
});

test("a failed AV1 load retries with the full HD H.264 copy", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaCapabilities", { value: {
      decodingInfo: async () => ({ supported: true, smooth: true }),
    } });
  });
  const requests: string[] = [];
  await page.route("**/agent-demo*.mp4", route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    return path.endsWith(".av1.mp4") ? route.abort() : route.continue();
  });
  await page.goto("/?mode=agent&qa=1&audio=0", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Watch demo" }).click();
  const video = page.locator("#agent-demo video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await expect(video).toHaveJSProperty("videoHeight", 1080);
  expect([...new Set(requests)]).toEqual(["/agent-demo.av1.mp4", "/agent-demo.mp4"]);
});

test("a high-density player selects one smooth 1440p stream and rechecks size on reopen", async ({ browser }) => {
  const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaCapabilities", { value: {
        decodingInfo: async () => ({ supported: true, smooth: true }),
      } });
      Object.defineProperty(navigator, "connection", { value: { effectiveType: "4g", downlink: 1.5 } });
    });
    const movies = new Set<string>();
    page.on("request", req => {
      const path = new URL(req.url()).pathname;
      if (path.endsWith(".mp4")) movies.add(path);
    });
    await page.goto("/?mode=agent&qa=1&audio=0", { waitUntil: "domcontentloaded" });
    const watch = page.getByRole("button", { name: "Watch demo" });
    const video = page.locator("#agent-demo video");
    await expect(watch).toBeVisible();
    expect(movies.size).toBe(0);
    await watch.click();
    await expect(video).toHaveJSProperty("videoHeight", 1440);
    await expect(video).toHaveJSProperty("videoWidth", 2560);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
    await page.setViewportSize({ width: 1440, height: 570 });
    await video.evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - .25; });
    await expect(video).toHaveJSProperty("ended", true);
    expect([...movies]).toEqual(["/agent-demo.1440.av1.mp4"]);
    await page.keyboard.press("Escape");
    await watch.click();
    await expect(video).toHaveJSProperty("videoHeight", 1080);
    expect([...movies]).toEqual(["/agent-demo.1440.av1.mp4", "/agent-demo.av1.mp4"]);
  } finally {
    await context.close();
  }
});

test("1440p H.264 plays on a large display without AV1 and falls back to 1080p if unavailable", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaCapabilities", { value: {
      decodingInfo: async ({ video }: MediaDecodingConfiguration) =>
        ({ supported: true, smooth: video?.contentType.includes("avc1") }),
    } });
    Object.defineProperty(navigator, "connection", { value: {} });
  });
  const watch = page.getByRole("button", { name: "Watch demo" });
  const video = page.locator("#agent-demo video");
  await page.goto("/?mode=agent&qa=1&audio=0", { waitUntil: "domcontentloaded" });
  await watch.click();
  await expect(video).toHaveAttribute("src", "/agent-demo.1440.mp4");
  await expect(video).toHaveJSProperty("videoHeight", 1440);
  await page.keyboard.press("Escape");
  let rejected = false;
  await page.route("**/agent-demo.1440.mp4", route => { rejected = true; return route.abort(); });
  await watch.click();
  await expect(video).toHaveJSProperty("videoHeight", 1080);
  await expect(video).toHaveAttribute("src", "/agent-demo.mp4");
  expect(rejected).toBe(true);
});

test("a large player stays at 1080p on slow connections, data saver or slow decoders", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const movies = new Set<string>();
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".mp4")) movies.add(path);
  });
  await page.addInitScript(() => {
    const test = location.hash;
    Object.defineProperty(navigator, "connection", { value: {
      effectiveType: test === "#slow" ? "3g" : "4g", saveData: test === "#save",
    } });
    Object.defineProperty(navigator, "mediaCapabilities", { value: {
      decodingInfo: async ({ video }: MediaDecodingConfiguration) => ({
        supported: true, smooth: test !== "#decode" || video?.height === 1080,
      }),
    } });
  });
  for (const hint of ["slow", "save", "decode"]) {
    await page.goto("/?qa=1&mode=agent&case=" + hint + "#" + hint, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Watch demo" }).click();
    await expect(page.locator("#agent-demo video")).toHaveJSProperty("videoHeight", 1080);
  }
  expect([...movies]).toEqual(["/agent-demo.av1.mp4"]);
});
