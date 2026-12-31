import { expect, test, type Page } from "@playwright/test";
import { AGENT_COURSE_ENDPOINT, AGENT_PROFILE, AGENT_SEASON } from "../../shared/agentRanked";
import type { PublicAgentObserveState } from "../src/runtime/bootstrap/runtimeState";
import type { ControllerView } from "../src/agent/observation";

async function observe(page: Page): Promise<ControllerView> {
  return page.evaluate(() => JSON.parse(window.agent_observe!()));
}

async function ready(page: Page) {
  await page.waitForFunction(() => JSON.parse(window.agent_observe?.() ?? "null")?.runtimeReady,
    undefined, { polling: 100, timeout: 110_000 });
}

test("an expensive first draw cannot make an immediate SDK shot time out", async ({ page }) => {
  await page.addInitScript(() => {
    const samples: number[] = [];
    let cold = true;
    const gl = WebGL2RenderingContext.prototype;
    const clear = gl.clear;
    gl.clear = function(bits) {
      if (cold && samples.length && this.canvas instanceof HTMLCanvasElement &&
          this.canvas.dataset.testid === "game-canvas") {
        // Model a single synchronous shader compilation longer than the
        // controller deadline. No game timer or observation is mocked.
        cold = false;
        const start = performance.now();
        while (performance.now() - start < 75) { /* busy first draw */ }
      }
      return clear.call(this, bits);
    };
    Object.assign(window, {
      agentSetup: async () => ({
        version: 3, playerKey: null, limit: 1, headless: false, coach: false, deadlineMs: Date.now() + 180_000,
      }),
      agentBegin: async () => ({ custom: true, tactic: "First shot" }),
      agentDecide: async (obs: PublicAgentObserveState, _baseline: unknown, { tick }: { tick: number }) => {
        samples.push(obs.ammo!.mag);
        return { fire: tick === 0 };
      },
      agentSave: async () => ({ more: false }),
      agentCoach: async () => {},
      agentStop: async () => {},
      firstShotEvidence: () => ({ samples, cold }),
    });
  });
  await page.goto("/?autostart=agent&driver=1&name=FirstShot", { waitUntil: "domcontentloaded" });
  await ready(page);
  await expect.poll(() => page.evaluate(() => {
    const reader = window as typeof window & { firstShotEvidence(): { samples: number[]; cold: boolean } };
    const { samples, cold } = reader.firstShotEvidence();
    return { magazine: samples.slice(0, 2), cold };
  }), { timeout: 15_000 }).toEqual({ magazine: [30, 29], cold: false });
  await page.getByRole("button", { name: "Stop", exact: true }).click();
});

test("windowless SDK training keeps the unlabelled view and firing clock without a GPU, rifle model or ticket", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") || path.endsWith("/ak47.glb")) requests.push(path);
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(season => {
    const samples: number[] = [];
    const context = HTMLCanvasElement.prototype.getContext;
    let attempts = 0;
    let setups = 0;
    let active = false;
    let frozen = false;
    let decisions = 0;
    const browserWindow: Window = window;
    const frame = browserWindow.requestAnimationFrame.bind(browserWindow);
    const interval = browserWindow.setInterval.bind(browserWindow);
    browserWindow.requestAnimationFrame = callback => frame(now => { if (!frozen) callback(now); });
    browserWindow.setInterval = (callback: TimerHandler, ms?: number, ...args: unknown[]) =>
      ms === 50 && typeof callback === "function"
        ? interval(() => { if (!frozen) callback(...args); }, ms)
        : interval(callback, ms, ...args);
    Object.assign(HTMLCanvasElement.prototype, {
      getContext(this: HTMLCanvasElement, type: string, attrs?: unknown) {
        if (type.includes("webgl")) attempts++;
        return Reflect.apply(context, this, [type, attrs]);
      },
    });
    Object.assign(window, {
      agentSetup: async () => {
        setups++;
        return { version: 3, limit: 1, headless: true, coach: false, deadlineMs: Date.now() + 180_000 };
      },
      agentCourse: async () => ({ day: new Date().toISOString().slice(0, 10), season, seed: 738 }),
      agentBegin: async () => ({ custom: true, tactic: "Clock" }),
      agentStarted: async () => { active = true; },
      agentDecide: async (obs: PublicAgentObserveState, _baseline: unknown, { tick }: { tick: number }) => {
        decisions++;
        if (samples.length < 2) samples.push(obs.ammo!.mag);
        return { fire: tick === 0 };
      },
      agentSave: async () => ({ more: false }),
      agentCoach: async () => {},
      agentStop: async () => {},
      headlessCheck: () => ({ samples, setups, attempts, active }),
      suspendFrames: (value: boolean) => { frozen = value; return decisions; },
    });
  }, AGENT_SEASON);
  await page.goto("/?autostart=agent&driver=1&name=NoWindow", { waitUntil: "domcontentloaded" });
  await ready(page);
  await expect.poll(() => page.evaluate(() =>
    (window as typeof window & { headlessCheck(): object }).headlessCheck(),
  )).toEqual({ samples: [30, 29], attempts: 0, setups: 1, active: true });
  const image = (await observe(page)).perception;
  expect(image.view).toHaveLength(45);
  expect(image.view.every(row => row.length === 81)).toBe(true);
  expect(Object.keys(image).sort()).toEqual(["movementBlocked", "nearWall", "view"]);
  // A minimized browser can throttle both animation and the fallback timer.
  // A repeated launcher hint recovers only ticks already earned on the wall clock.
  const wake = await page.evaluate(async () => {
    const testWindow = window as typeof window & { suspendFrames(on: boolean): number };
    const before = testWindow.suspendFrames(true);
    await new Promise(resolve => setTimeout(resolve, 400));
    const stalled = testWindow.suspendFrames(true);
    window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail: true }));
    await new Promise(resolve => setTimeout(resolve, 5));
    return { before, stalled, after: testWindow.suspendFrames(false) };
  });
  expect(wake.stalled).toEqual(wake.before);
  expect(wake.after).toBeGreaterThan(wake.stalled);
  expect(requests).toEqual([]);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
});

test("@smoke a personalized browser-only link launches the ordinary first-person FPS with a narrow control surface", async ({ page }) => {
  // On software GL the first paint can block polling for several seconds.
  // Observe activation in the same task, before the pilot's first frame or timer.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const root = document.getElementById("runtime-root");
      if (!root || root.inert || !window.agent_observe) return;
      observer.disconnect();
      Object.assign(window, { launchObservation: window.agent_observe() });
    });
    observer.observe(document, { subtree: true, attributeFilter: ["inert"] });
  });
  await page.goto("/?autostart=agent&pilot=1&name=Arc7&precision=.85&ranked=1", { waitUntil: "domcontentloaded" });
  await ready(page);
  const state: ControllerView = await page.evaluate(() =>
    JSON.parse((window as typeof window & { launchObservation: string }).launchObservation));
  expect(state.runtimeReady).toBe(true);
  await expect(page.getByTestId("agent-hunt")).toContainText(/Caravan Court|Covered Dyers Souk/);
  const caption = page.getByTestId("agent-progress");
  await expect(page.getByTestId("game-canvas")).toBeVisible();
  await expect(caption).toContainText("Steady fire");
  await expect(caption).toContainText("Ranked");
  expect(new URL(page.url()).searchParams.has("ranked")).toBe(false);
  await expect(caption).not.toContainText(/PB|World/);
  await expect(page.getByTestId("agent-best")).toHaveText("None yet");
  await expect(page.getByTestId("agent-world")).toBeVisible();
  await expect(page.getByTestId("agent-pace")).toHaveText("–");
  await expect(page.getByRole("button", { name: "Agent sound" })).toHaveAttribute("aria-pressed", "false");
  expect(state.profile).toEqual(AGENT_PROFILE);
  expect(state.kit).toMatchObject({ weapon: "ak47", squad: "raiders" });
  expect(state.assault?.remainingS).toBe(120);
  expect(state.assault).toMatchObject({ overtime: 0, overtimeTarget: 2500, hunt: { goal: 3, reward: 200 } });
  expect(state.navigation?.zone).toBe("SPICE_STREET");
  expect(state.perception.view).toHaveLength(45);
  expect(state.perception.view.every(row => row.length === state.perception.view[0]!.length && /^[ .:=+*#%@-]+$/.test(row))).toBe(true);
  expect(new Set(state.perception.view.join("")).size).toBeGreaterThan(2);
  expect(JSON.stringify(state)).not.toMatch(/yawOffsetDeg|pitchOffsetDeg|hitY|headOnly|visibleTargets|visibleOrbs|pitchDeg|verticalFovDeg/);
  expect(state.navigation?.exits.some(e => e.to === "FOUNTAIN_COURT")).toBe(true);
  expect(state.perception.nearWall).toEqual({ left: expect.any(Boolean), front: expect.any(Boolean), right: expect.any(Boolean) });
  expect(Object.keys(state.perception).sort()).toEqual(["movementBlocked", "nearWall", "view"]);
  expect(await page.evaluate(() => [
    window.agent_apply_action, window.__qa_route_state, window.__debug_eliminate_all_bots, window.advanceTime,
    window.__qa_render_frame, window.__debug_set_buff_orbs, document.pointerLockElement,
  ].every(val => val == null))).toBe(true);
  const reader = await page.evaluate(() => JSON.parse(window.render_game_to_text!()));
  expect(reader.contract).toBe("public-agent-v1");
  expect(Object.keys(reader.perception).sort()).toEqual(["movementBlocked", "nearWall", "view"]);
  expect(JSON.stringify(reader)).not.toMatch(/"seed"|"playerKey"|"token"|"world"|"colliders"|"bots"/);
  expect(await page.evaluate(() => !document.cookie.includes("clawd-agent"))).toBe(true);
  // The spectator starts muted. Hearing still works, with no source, range,
  // aim point or actor identifier attached to the transient sector.
  // Validate the same transient events that satisfied the poll.
  const readSounds = async () => (await observe(page)).feedback?.recentEvents?.filter(event =>
    event.type === "footstep" || event.type === "gunshot") ?? [];
  let sounds = await readSounds();
  if (!sounds.length) {
    await expect.poll(async () => {
      sounds = await readSounds();
      return sounds.length;
    }, { timeout: 20_000 }).toBeGreaterThan(0);
  }
  expect(sounds.length).toBeGreaterThan(0);
  for (const sound of sounds) {
    expect(Object.keys(sound).sort()).toEqual(["direction", "id", "type"]);
    expect(sound).toMatchObject({ direction: expect.stringMatching(/^(front|back)(-left|-right)?$|^(left|right)$/) });
  }
  const cookies = await page.context().cookies();
  // Check flags without attaching the identity to failure diagnostics.
  expect(cookies.some(c => c.name === "__Host-clawd-agent" && c.httpOnly && c.secure && c.sameSite === "Strict")).toBe(true);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("#watch-starter")).toBeVisible();
});

test("a live FPS session handles coaching, minimized scoring, personal best, challenge and retry", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const requests: string[][] = [];
  const models: string[] = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/agent") && request.method() === "POST") {
      requests.push(Object.keys(request.postDataJSON()).sort());
      if (request.postDataJSON().op === "start") models.push(request.postDataJSON().model);
    }
  });
  await page.addInitScript(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (s: string) => { text = s; }, readText: async () => text,
    } });
  });
  await page.goto("/?autostart=agent&pilot=1&name=Rook1234&ranked=1", { waitUntil: "domcontentloaded" });
  await ready(page);
  await page.getByRole("button", { name: "Change tactics" }).click();
  await expect(page.getByTestId("coach-next")).toHaveAttribute("aria-pressed", "true");
  const initial = await observe(page);
  const setter = (hidden: boolean) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail }));
  }, hidden);
  await setter(true);
  await expect.poll(async () => (await observe(page)).assault?.remainingS, { timeout: 10_000 })
    .toBeLessThan(initial.assault!.remainingS - 1);
  const resume = page.getByRole("button", { name: "Resume", exact: true });
  await expect(resume).toBeVisible({ timeout: 170_000 });
  await setter(false);
  const state = await observe(page);
  expect(state.lastRunSummary?.kills).toBeGreaterThan(0);
  expect(state.lastRunSummary?.shotsFired).toBeGreaterThan(0);
  await expect(page.getByTestId("score-submission")).toHaveAttribute("data-outcome", /record|submitted/);
  await expect(page.locator(".agent-result")).toContainText("First verified run");
  await expect(page.locator(".agent-result")).toContainText("World record");
  const panel = page.getByRole("dialog", { name: "Run summary" });
  expect(await panel.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect(resume).toBeInViewport({ ratio: 1 });
  const proofs = state.lastRunSummary?.overtime ? 2 : 1;
  expect(models).toEqual(["Built-in"]);
  expect(requests).toEqual([["key", "model", "name", "op", "season"],
    ...Array.from({ length: proofs }, () => ["op", "season", "tape", "token"])]);
  await page.getByRole("button", { name: "Copy challenge" }).click();
  const share = await page.evaluate(() => navigator.clipboard.readText());
  expect(share).toContain(state.score.lastRun!.toLocaleString("en-US"));
  expect(share).toContain("/?mode=agent");
  expect(share).not.toMatch(/[a-f0-9]{64}/);
  await page.getByLabel("Next strategy").selectOption({ label: "Hunt pickups" });
  await page.getByRole("button", { name: "Rank next run" }).click();
  const progress = page.getByTestId("agent-progress");
  await expect(progress).toContainText("Hunt pickups");
  await expect(progress).toContainText("Ranked");
  await expect(progress).not.toContainText(/PB|World/);
  await expect(page.getByTestId("agent-best")).toHaveText(state.score.lastRun!.toLocaleString("en-US"));
  await expect(page.getByTestId("agent-world")).toHaveText(/^[\d,]+$/);
  await expect(page.getByTestId("agent-pace")).toBeVisible();
  expect((await observe(page)).feedback?.episodeId).not.toEqual(initial.feedback?.episodeId);
  await page.getByRole("button", {name:"Stop", exact:true}).click();
  await expect(page.locator("#watch-starter")).toBeVisible();
  const saved = page.locator("#agent-board tbody tr").filter({ hasText: "Rook1234" });
  await expect(saved.locator("td").nth(2)).toHaveText("Built-in");
  await expect(saved.locator("td").last()).toHaveText(state.score.lastRun!.toLocaleString("en-US"));
  expect(requests).toHaveLength(proofs + 2);
  expect(errors).toEqual([]);
});

test("starting live training from the demo reuses a daily course and carries local pace into the next life", async ({ page }) => {
  test.setTimeout(310_000);
  const requests: string[] = [];
  let lookups = 0;
  await page.route("**/api/agent", route => {
    expect(route.request().method()).toBe("GET");
    lookups++;
    return route.fulfill({ json: { day: new Date().toISOString().slice(0, 10), top: [],
      record: { name: "Pilot", tag: "test", score: 9175 } } });
  });
  await page.goto("/?mode=agent", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Watch demo" })).toBeVisible();
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(request.method() + " " + path);
  });
  await page.getByRole("button", { name: "Watch demo" }).click();
  await page.getByRole("button", { name: "Start live training" }).click();
  await ready(page);
  await expect(page.getByTestId("agent-progress")).toContainText("Local training");
  await expect(page.getByTestId("agent-records")).toContainText("Training best");
  await expect(page.getByTestId("agent-world")).toHaveText("9,175");
  await expect(page.getByTestId("agent-world-gap")).toContainText("to beat");
  await page.getByRole("button", { name: "Change tactics" }).click();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail: true })));
  const resume = page.getByRole("button", { name: "Resume", exact: true });
  await expect(resume).toBeVisible({ timeout: 210_000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("clawd:agent-minimized", { detail: false })));
  const score = (await observe(page)).lastRunSummary!.finalScore;
  await expect(page.getByTestId("score-submission")).toHaveAttribute("data-outcome", "training");
  await expect(page.locator(".agent-result")).toContainText("Today’s training best · " + score.toLocaleString("en-US"));
  await expect(page.getByRole("button", { name: "Rank next run" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy challenge" })).toHaveCount(0);
  await resume.click();
  await expect(page.getByTestId("agent-progress")).toContainText("Run 2");
  await expect(page.getByTestId("agent-best")).toHaveText(score.toLocaleString("en-US"));
  await expect(page.getByTestId("agent-pace")).toHaveText(/Even|[+−]/);
  expect(requests).toEqual(["GET " + AGENT_COURSE_ENDPOINT]);
  expect(lookups).toBe(1);
  expect((await page.context().cookies()).some(c => c.name === "__Host-clawd-agent")).toBe(false);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("#watch-starter")).toBeVisible();
});

test("a rejected ranked launch shows the full training status and reset on a compact screen", async ({ page }) => {
  let attempts = 0;
  await page.setViewportSize({ width: 640, height: 400 });
  await page.route("**/api/agent", async route => {
    attempts++;
    await route.fulfill({ status: 429, json: { code: "daily_limit" } });
  });
  await page.goto("/?autostart=agent&pilot=1&ranked=1&name=TrainingPilot77", { waitUntil: "domcontentloaded" });
  await ready(page);
  const details = page.locator(".agent-progress-details");
  await expect(details).toContainText("Local training");
  await expect(page.locator(".agent-ranked-notice")).toContainText("00:00 UTC");
  for (const label of [details, page.locator(".agent-ranked-notice")]) {
    await expect(label).toBeInViewport({ ratio: 1 });
    expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(attempts).toBe(1);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
});

async function sessionPage(page: Page, query = "") {
  await page.route("**/session-test*", route => route.fulfill({ contentType: "text/html", body:
    '<div id="controls"><button class="hud-agent-sound"></button><button data-testid="coach-next"></button></div>' +
    '<section id="review"><footer><button data-testid="play-again"></button></footer></section>' }));
  await page.goto("/session-test" + query);
}

test("a prepared controller replaces only the first local warmup, without a save, second setup or ticket", async ({ page }) => {
  await sessionPage(page, "?driver=1");
  const requests: string[] = [];
  await page.route("**/api/**", route => {
    requests.push(route.request().method());
    return route.abort();
  });
  const outcome = await page.evaluate(async season => {
    const path = "/src/agent/session.ts";
    const { AgentSession } = await import(path);
    const log: string[] = [];
    let probes = 0;
    let opened = false;
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, headless: true, ranked: false, coach: false, limit: 2 }),
      agentBegin: async (attempt: number) => {
        log.push("begin " + attempt);
        const custom = opened;
        opened = true;
        return { custom, warmup: !custom, tactic: custom ? "Second plan" : "Demo" };
      },
      agentStarted: async () => log.push("started"),
      agentCourse: async () => ({ season, seed: 738, day: new Date().toISOString().slice(0, 10) }),
      agentReady: async (attempt: number) => { log.push("probe " + attempt); return ++probes === 2; },
      agentDecide: async () => ({ moveX: 1 }),
      agentSave: async () => { log.push("save"); return { more: false }; },
      agentCoach: async () => {},
      agentStop: async () => {},
    });
    const session = await AgentSession.open("Scout", true, document.querySelector("#controls"), document.querySelector("#review"));
    session.show();
    session.controller.tape.push([0, 0, 0, 0, 0]);
    const restart = () => { log.push("restart"); session.show(); };
    for (const time of [0, 19.9, 20, 20, 20.1, 39.9, 40, 40, 60, 80, 100, 120]) {
      session.waitingForHandoff(time, restart);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    session.dispose();
    return { log, controls: session.controller.tape.length, attempt: session.attempt, best: session.trainingBest ?? null };
  }, AGENT_SEASON);
  expect(outcome).toEqual({ log: ["begin 1", "started", "probe 1", "probe 1", "begin 1", "restart"],
    controls: 0, attempt: 1, best: null });
  expect(requests).toEqual([]);
});

test("the local recap replays a real canvas event, shows the exact shortfall and can pause for chat", async ({ page }) => {
  await sessionPage(page, "?driver=1");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const methods: string[] = [];
  await page.route("**/api/**", async route => {
    methods.push(route.request().method());
    await route.fulfill({ json: { day: new Date().toISOString().slice(0, 10), record: null, top: [] } });
  });
  await page.evaluate(async season => {
    const path = "/src/agent/session.ts";
    const ui = "/src/runtime/ui/";
    await import(ui + "combatHud.css");
    await import(ui + "pauseMenu.css");
    const { AgentSession } = await import(path);
    const { AgentProgressHud } = await import(ui + "AgentProgressHud.ts");
    const { DeathScreen } = await import(ui + "DeathScreen.ts");
    const root = document.createElement("div");
    root.id = "runtime-root";
    root.style.cssText = "--hud-font: Arial,sans-serif;position:absolute;inset:0";
    const sound = document.createElement("button");
    sound.className = "hud-agent-sound";
    root.append(sound);
    document.body.replaceChildren(root);
    const progress = new AgentProgressHud(root);
    const screen = new DeathScreen(root, { autoRespawnS: null, restartOnBackdropClick: false });
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, headless: false, ranked: false, coach: false, limit: 2 }),
      agentBegin: async () => ({ custom: true, tactic: "Check the exits" }),
      agentCourse: async () => ({ season, seed: 738, day: new Date().toISOString().slice(0, 10) }),
      agentDecide: async () => undefined,
      agentSave: async () => ({ more: true, coach: false }),
      agentCoach: async () => new Promise<void>(resume => {
        root.dataset.coaching = "yes";
        window.addEventListener("test-resume", () => resume(), { once: true });
      }),
      agentStop: async () => {},
    });
    const session = await AgentSession.open("Scout", true, root, screen.root);
    progress.start();
    session.show();
    const source = document.createElement("canvas");
    const ctx = source.getContext("2d")!;
    for (let i = 0; i < 35; i++) {
      ctx.fillStyle = i < 22 ? "#cd4a33" : "#458172";
      ctx.fillRect(0, 0, source.width, source.height);
      const kills = i < 22 ? 8 : 11;
      session.highlights.capture(source, i / 12, kills, 0, 95, kills * 10);
    }
    progress.stop();
    const summary = { finalScore: 2491, sprintScore: 2491, hunts: 3, accuracy: 67.4,
      survivalTimeS: 120, endReason: "time-up", kills: 110, headshots: 50 };
    const submission = session.verify(summary);
    screen.show({ ...summary, playerName: "Scout", activeTimeS: 120, stage: 5, survived: true, submission });
    session.review(summary, submission, () => {
      screen.hide();
      progress.start();
      session.show();
    });
  }, AGENT_SEASON);
  await expect(page.locator(".agent-replay figcaption")).toContainText("3 kills");
  await expect(page.locator(".agent-reason")).toHaveText("9 short of overtime");
  await expect(page.getByTestId("play-again")).toBeEnabled();
  await page.getByRole("button", { name: "Coach next run", exact: true }).click();
  await expect(page.getByTestId("play-again")).toHaveText("Waiting for your advice in chat");
  await expect(page.locator("#runtime-root")).toHaveAttribute("data-coaching", "yes");
  const panel = page.getByRole("dialog", { name: "Run summary" });
  for (const [width, height] of [[1440, 900], [1280, 720], [1024, 600]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".agent-replay")).toBeInViewport({ ratio: 1 });
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(page.getByRole("button", { name: "End session" })).toBeInViewport({ ratio: 1 });
  }
  await page.evaluate(() => window.dispatchEvent(new Event("test-resume")));
  await expect(page.getByTestId("agent-progress")).toContainText("Run 2");
  await expect(page.locator(".agent-replay")).toHaveCount(0);
  expect(methods).toEqual(["GET"]);
});

test("a queued retry skips the countdown but waits for the original ranked receipt and uses no new ticket", async ({ page }) => {
  await sessionPage(page, "?driver=1");
  const result = await page.evaluate(async season => {
    const path = "/src/agent/session.ts";
    const { AgentSession } = await import(path);
    const day = new Date().toISOString().slice(0, 10);
    const events: string[] = [];
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, headless: true, ranked: true, coach: false, limit: 2 }),
      agentBegin: async (attempt: number) => { events.push("begin " + attempt); return { custom: true }; },
      agentTicket: async () => {
        events.push("ticket");
        return { token: "test", seed: 738, day, standing: { day, record: null, personalBest: 775 } };
      },
      agentCourse: async () => ({ season, seed: 738, day }),
      agentSave: async () => { events.push("saved"); return { more: true }; },
      agentDecide: async () => undefined,
      agentCoach: async () => {},
      agentStop: async () => {},
    });
    const session = await AgentSession.open("Scout", true, document.querySelector("#controls"), document.querySelector("#review"));
    session.show();
    let release!: () => void;
    const receipt = new Promise<string>(resolve => { release = () => resolve("submitted"); });
    const button = document.querySelector<HTMLButtonElement>('[data-testid="play-again"]')!;
    const retry = new Promise<void>(resolve => session.review({ finalScore: 800 }, receipt, resolve));
    const before = button.textContent;
    button.click();
    button.click();
    await Promise.resolve();
    const held = { before, queued: button.textContent, events: [...events], ranked: session.ranked };
    release();
    const prompt = await Promise.race([retry.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 950))]);
    session.dispose();
    return { prompt, held, events, ranked: session.ranked };
  }, AGENT_SEASON);
  expect(result).toEqual({ prompt: true, ranked: false, events: ["begin 1", "ticket", "saved", "begin 2"],
    held: { before: "Train after check", queued: "Training queued", events: ["begin 1", "ticket"], ranked: true } });
});

test("a controller that fails to load spends no ranked start", async ({ page }) => {
  await sessionPage(page, "?driver=1");
  const requests: string[] = [];
  await page.route("**/api/**", route => {
    requests.push(route.request().method());
    return route.fulfill({ status: 503 });
  });
  const failure = await page.evaluate(async () => {
    const entry = "/src/agent/session.ts";
    const { AgentSession } = await import(entry);
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, ranked: true, playerKey: null, limit: 1, deadlineMs: Date.now() + 60_000 }),
      agentBegin: async () => { throw Error("Policy unavailable"); },
      agentDecide: async () => undefined,
      agentSave: async () => ({ more: false }),
      agentCoach: async () => {},
      agentStop: async () => {},
    });
    const attempt = () => AgentSession.open("Scout", true, document.getElementById("controls"), document.getElementById("review"))
      .then(() => "started", (e: Error) => e.message);
    const broken = await attempt();
    Object.assign(window, { agentBegin: async () => ({ custom: false, style: { precision: 1 } }) });
    return { broken, style: await attempt() };
  });
  expect(failure).toEqual({ broken: "Policy unavailable", style: "A ranked SDK run requires a decide function." });
  expect(requests).toEqual([]);
});

test("reopening a ranked browser link after the daily cap reuses the refusal only until reset", async ({ page }) => {
  let attempts = 0;
  let now = Date.parse("2026-12-30T23:59:40Z");
  await page.route("**/api/agent", async route => {
    attempts++;
    return route.fulfill({ status: 429, headers: { "retry-after": "60" },
      json: { code: attempts === 1 ? "limited" : "daily_limit" } });
  });
  await page.route("**/api/agent/course", route => route.fulfill({
    json: { season: AGENT_SEASON, day: new Date(now).toISOString().slice(0, 10), seed: 738 },
  }));
  const open = async () => {
    await sessionPage(page, "?pilot=1&ranked=1");
    return page.evaluate(async clock => {
      Date.now = () => clock;
      const path = "/src/agent/session.ts";
      const { AgentSession } = await import(path);
      const session = await AgentSession.open("Scout", false, document.querySelector("#controls"), document.querySelector("#review"));
      const progress = new Promise<string>(resolve => window.addEventListener("clawd:agent-progress", event =>
        resolve((event as CustomEvent).detail.rankedUnavailable), { once: true }));
      session.show();
      session.dispose();
      return progress;
    }, now);
  };
  expect(await open()).toBe("unavailable");
  expect(await open()).toBe("daily_limit");
  expect(await open()).toBe("daily_limit");
  expect(attempts).toBe(2);
  now += 20_000;
  expect(await open()).toBe("daily_limit");
  expect(attempts).toBe(3);
  now += 60_000;
  expect(await open()).toBe("daily_limit");
  expect(attempts).toBe(4);
});

test("a full ranked day falls back once, then training and tactic changes continue across midnight", async ({ page }) => {
  await sessionPage(page, "?pilot=1&ranked=1");
  const calls: string[] = [];
  let standings = 0;
  await page.route("**/api/agent**", async route => {
    const request = route.request();
    if (request.method() === "POST") {
      calls.push(request.postDataJSON().op);
      return route.fulfill({ status: 429, json: { code: "daily_limit", error: "Full" } });
    }
    if (new URL(request.url()).pathname === "/api/agent") {
      expect(request.method()).toBe("GET");
      standings++;
      return route.fulfill({ json: { day: "2026-12-30", record: null, top: [] } });
    }
    const day = calls.length === 1 ? "2026-12-30" : "2026-12-31";
    calls.push(day);
    return route.fulfill({ json: { day, seed: calls.length * 100, season: AGENT_SEASON } });
  });
  const evidence = await page.evaluate(async () => {
    const path = "/src/agent/session.ts";
    const { AgentSession } = await import(path);
    let now = Date.parse("2026-12-30T00:00:00Z");
    Date.now = () => now;
    const tactics: string[] = [];
    let notice = "";
    window.addEventListener("clawd:agent-progress", event => {
      const data = (event as CustomEvent).detail;
      if (data.rankedUnavailable) notice = data.rankedUnavailable;
      tactics.push(data.tactic);
    });
    const session = await AgentSession.open("Test", false, document.querySelector("#controls"), document.querySelector("#review"));
    const best: (number | null)[] = [];
    const outcomes: string[] = [];
    let exhausted = false;
    // Exercise the browser's full UTC day of two-minute review/retry cycles.
    // Gameplay itself is covered by the live FPS test above.
    for (let i = 0; i < 720; i++) {
      session.show();
      const summary = { finalScore: 1000 - i, sprintScore: 1000 - i, hunts: 1, accuracy: 70 };
      const submitted = session.verify(summary);
      const next = new Promise<void>(resolve => session.review(summary, submitted, resolve));
      outcomes.push(await submitted);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!i) exhausted = document.querySelector(".agent-result")!.textContent!.includes("00:00 UTC")
        && !document.querySelector(".agent-result button");
      now += 120_000;
      document.querySelector<HTMLButtonElement>('[data-testid="play-again"]')!.click();
      await next;
      best.push(session.trainingBest?.score ?? null);
    }
    session.dispose();
    return { best, exhausted, notice, outcomes, tactics, attempt: session.attempt, seed: session.seed };
  });
  expect(evidence).toMatchObject({ exhausted: true, notice: "daily_limit", attempt: 721, seed: 300 });
  expect(evidence.best).toEqual([...Array(719).fill(1000), null]);
  expect(evidence.outcomes).toEqual(Array(720).fill("training"));
  expect(new Set(evidence.tactics).size).toBeGreaterThan(1);
  expect(calls).toEqual(["start", "2026-12-30", "2026-12-31"]);
  expect(standings).toBeLessThanOrEqual(2);
});

test("one successful ranked request returns to training without spending another ticket or reusing the official PB", async ({ page }) => {
  await sessionPage(page, "?pilot=1&ranked=1&model=Gemini%203%20Pro");
  const calls: string[] = [];
  const day = "2026-12-30";
  await page.route("**/api/agent**", async route => {
    const req = route.request();
    const op = req.method() === "POST" ? req.postDataJSON().op : "course";
    if (op === "start") expect(req.postDataJSON().model).toBe("Gemini 3 Pro");
    calls.push(op);
    const standing = { day, top: [], record: null, rank: 2, personalBest: 700, dailyBest: 700 };
    if (op === "course") return route.fulfill({ json: { day, season: AGENT_SEASON, seed: 123 } });
    if (op === "start") return route.fulfill({ json: { token: "test", day, seed: 123, standing } });
    return route.fulfill({ json: { result: { score: 100 }, standing } });
  });
  const result = await page.evaluate(async () => {
    Date.now = () => Date.parse("2026-12-30T12:00:00Z");
    const path = "/src/agent/session.ts";
    const { AgentSession } = await import(path);
    const session = await AgentSession.open("Test", false, document.querySelector("#controls"), document.querySelector("#review"));
    const summary = { finalScore: 100 };
    const submitted = session.verify(summary);
    const next = new Promise<void>(resolve => session.review(summary, submitted, resolve));
    const first = await submitted;
    await new Promise(resolve => setTimeout(resolve, 0));
    document.querySelector<HTMLButtonElement>('[data-testid="play-again"]')!.click();
    await next;
    const second = await session.verify(summary);
    session.dispose();
    return { first, second, ranked: session.ranked, board: session.standing, best: session.trainingBest ?? null };
  });
  expect(result).toEqual({ first: "submitted", second: "training", ranked: false, board: null, best: null });
  expect(calls).toEqual(["start", "finish", "course"]);
});

test("an offline SDK training life never inherits the online daily best or submits a score", async ({ page }) => {
  await sessionPage(page);
  const calls: string[] = [];
  await page.route("**/api/**", async route => {
    calls.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  const result = await page.evaluate(async () => {
    const path = "/src/agent/session.ts";
    const { AgentSession } = await import(path);
    const day = new Date().toISOString().slice(0, 10);
    let saved;
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, continuous: true, limit: 1, deadlineMs: 0,
        previous: { day, score: 777, tactic: "Old plan", style: {} } }),
      agentBegin: async () => ({ custom: false }),
      agentDecide: async () => undefined,
      agentCoach: async () => {},
      agentSave: async (run: object) => { saved = run; return { more: true }; },
      agentStop: async () => {},
    });
    const session = await AgentSession.open("Test", true, document.querySelector("#controls"), document.querySelector("#review"));
    const summary = { finalScore: 100 };
    const submitted = session.verify(summary);
    const next = new Promise<void>(resolve => session.review(summary, submitted, resolve));
    await new Promise(resolve => setTimeout(resolve, 0));
    document.querySelector<HTMLButtonElement>('[data-testid="play-again"]')!.click();
    await next;
    session.dispose();
    return { saved, attempt: session.attempt, best: session.trainingBest?.score };
  });
  expect(result).toMatchObject({ attempt: 2, best: 100, saved: { training: true, offline: true, verified: false, standing: null } });
  expect(calls).toEqual([AGENT_COURSE_ENDPOINT]);
});

test("an interrupted verifier can recover after throttling without spending another start", async ({ page }) => {
  await sessionPage(page, "?driver=1");
  const submitted: string[] = [];
  const markers: (string | null)[] = [];
  await page.route("**/api/agent", async route => {
    markers.push(await route.request().headerValue("x-clawd-finish"));
    submitted.push(route.request().postData()!);
    if (submitted.length === 1) return route.fulfill({ status: 429, headers: { "retry-after": "1" }, json: {} });
    if (submitted.length === 2) return route.fulfill({
      status: 425, headers: { "retry-after": "6", "x-clawd-reclaim-after": "2" }, json: {},
    });
    return route.fulfill({ json: {
      result: { score: 25, kills: 5, headshots: 0, shotsFired: 5, shotsHit: 5, endReason: "death" },
      standing: { record: null, personalBest: 25 },
    } });
  });
  const result = await page.evaluate(async () => {
    const entry = "/src/agent/session.ts";
    const { AgentSession } = await import(entry);
    let tickets = 0;
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, ranked: true, playerKey: null, limit: 1, deadlineMs: Date.now() + 60_000 }),
      agentBegin: async () => ({ custom: true }),
      agentTicket: async () => {
        tickets++;
        return { token: "local", day: "2026-12-30", seed: 738, standing: { record: null } };
      },
      agentDecide: async () => undefined,
      agentCoach: async () => {},
      agentSave: async () => ({ more: false }),
      agentStop: async () => {},
    });
    const session = await AgentSession.open("Retry", true, document.querySelector("#controls"), document.querySelector("#review"));
    session.controller.tape.push([0, 0, 0, 0, 1]);
    const start = performance.now();
    const outcome = await session.verify({ finalScore: 25, kills: 5, headshots: 0, shotsFired: 5, shotsHit: 5, endReason: "death" });
    session.dispose();
    return { outcome, tickets, ms: performance.now() - start };
  });
  expect(result).toMatchObject({ outcome: "submitted", tickets: 1 });
  expect(result.ms).toBeGreaterThanOrEqual(3000);
  expect(markers).toEqual(["1", "1", "1"]);
  expect(new Set(submitted).size).toBe(1);
});

test("ranked verification waits out a brief outage without a second ticket", async ({ page, context }) => {
  await sessionPage(page, "?pilot=1&ranked=1");
  const posted: string[] = [];
  let starts = 0;
  await page.route("**/api/agent", async route => {
    if (route.request().postDataJSON().op === "start") {
      starts++;
      return route.fulfill({ json: {
        token: "local", day: "2026-12-30", seed: 738, standing: { record: null },
      } });
    }
    posted.push(route.request().postData()!);
    if (posted.length === 1) {
      await context.setOffline(true);
      return route.abort();
    }
    return route.fulfill({ json: {
      result: { score: 5, kills: 1, headshots: 0, shotsFired: 1, shotsHit: 1, endReason: "death" },
      standing: { record: null, personalBest: 5 },
    } });
  });
  const verification = page.evaluate(async () => {
    const entry = "/src/agent/session.ts";
    const { AgentSession } = await import(entry);
    const session = await AgentSession.open("Outage", false, document.querySelector("#controls"), document.querySelector("#review"));
    session.controller.tape.push([0, 0, 0, 0, 1]);
    const outcome = await session.verify({ finalScore: 5, kills: 1, headshots: 0, shotsFired: 1, shotsHit: 1, endReason: "death" });
    session.dispose();
    return outcome;
  });
  try {
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    // Both default retry delays would have elapsed by now without an online signal.
    await page.waitForTimeout(2000);
    expect(posted).toHaveLength(1);
  } finally {
    await context.setOffline(false);
  }
  expect(await verification).toBe("submitted");
  expect(starts).toBe(1);
  expect(posted).toHaveLength(2);
  expect(posted[0]).toBe(posted[1]);
});

test("a lost checkpoint reply resends the original prefix and retains the verified sprint after rejected overtime", async ({ page }) => {
  await sessionPage(page);
  const submissions: number[][][] = [];
  let tries = 0;
  const blank = { day: "2026-12-30", personalBest: null, record: null, top: [], rank: null, dailyBest: null };
  await page.route("**/api/agent", async route => {
    const body = route.request().postDataJSON();
    // Launcher protocol 2 performs admission in Node. Only recordings reach the browser route.
    expect(body.op).not.toBe("start");
    expect(body).not.toHaveProperty("key");
    expect(body).not.toHaveProperty("model");
    submissions.push(body.tape);
    if (body.op === "overtime") return route.fulfill({ status: 422, json: {} });
    if (++tries <= 3) return route.abort();
    return route.fulfill({ json: {
      result: { qualified: true, score: 2750 }, standing: { ...blank, personalBest: 2750, sprintBest: 2750 },
    } });
  });
  const state = await page.evaluate(async () => {
    const entry = "/src/agent/session.ts";
    const { AgentSession } = await import(entry);
    const checkpoints: { score: number; applied: number }[] = [];
    let saved = false;
    Object.assign(window, {
      agentSetup: async () => ({ version: 3, model: "Claude Opus 4.6", ranked: true, playerKey: null, limit: 1, deadlineMs: Date.now() + 60_000 }),
      agentBegin: async () => ({ custom: true }),
      agentTicket: async () => ({ token: "local", day: "2026-12-30", seed: 738, standing: { record: null } }),
      agentDecide: async () => undefined,
      agentCoach: async () => {},
      agentSprint: async ({ score, applied }: { score: number; applied: number }) => checkpoints.push({ score, applied }),
      agentSave: async () => { saved = true; return { more: false }; },
      agentStop: async () => {},
    });
    const controls = document.getElementById("controls");
    const review = document.getElementById("review");
    const session = await AgentSession.open("Test", true, controls, review);
    const summary = { finalScore: 3010, sprintScore: 2750, overtime: 1 };
    for (let i = 0; i < 1440; i++) session.controller.tape.push([0, i, 0, 0, 0]);
    session.controller.applied = 1100;
    session.bankSprint(2750);
    session.controller.applied = 1300;
    for (let i = 0; i < 240; i++) session.controller.tape.push([1, i, 0, 0, 0]);
    const result = session.verify(summary);
    session.review(summary, result, () => {});
    const outcome = await result;
    await new Promise(resolve => setTimeout(resolve, 0));
    session.dispose();
    return { outcome, checkpoints, saved, sprint: session.standing?.sprintBest };
  });
  expect(state).toEqual({ outcome: "unconfirmed", checkpoints: [{ score: 2750, applied: 1100 }], saved: true, sprint: 2750 });
  expect(submissions.map(tape => tape.length)).toEqual([1440, 1440, 1440, 1440, 1680]);
  for (const prefix of submissions.slice(0, 4)) expect(prefix).toEqual(submissions[4]!.slice(0, 1440));
  await expect(page.locator(".agent-result")).toHaveText("Sprint saved · 2,750 pts. Overtime unconfirmed.");
  await expect(page.locator("footer")).toBeHidden();
});

test("an active agent keeps control and its clock across a spectator graphics interruption", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => {
    if (msg.text().startsWith("[runtime:loop]")) errors.push(msg.text());
  });
  let courses = 0;
  await page.route("**" + AGENT_COURSE_ENDPOINT, route => {
    courses++;
    return route.fulfill({ json: { day: new Date().toISOString().slice(0, 10), season: AGENT_SEASON, seed: 738 } });
  });
  await page.goto("/?autostart=agent&pilot=1&name=ViewTest", { waitUntil: "domcontentloaded" });
  await ready(page);
  const canvas = page.getByTestId("game-canvas");
  const extension = await canvas.evaluateHandle(el => {
    const gl = (el as HTMLCanvasElement).getContext("webgl2")!;
    const loss = gl.getExtension("WEBGL_lose_context");
    if (!loss) throw Error("Expected WebGL context loss support");
    el.addEventListener("webglcontextrestored", () => {
      const clear = gl.clear;
      gl.clear = function(bits) {
        clear.call(this, bits);
        if (!this.isContextLost()) el.setAttribute("data-redrawn", "true");
      };
    }, { once: true });
    return loss;
  });
  const start = await observe(page);
  await extension.evaluate(ext => ext.loseContext());
  const notice = page.getByTestId("agent-progress").getByText(/Video interrupted/);
  await expect(notice).toBeVisible();
  await expect(canvas).toBeHidden();
  await expect.poll(async () => (await observe(page)).assault!.remainingS).toBeLessThan(start.assault!.remainingS - .5);
  await extension.evaluate(ext => ext.restoreContext());
  await expect(notice).toBeHidden();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-redrawn", "true", { timeout: 25_000 });
  expect((await observe(page)).feedback?.episodeId).toEqual(start.feedback?.episodeId);
  expect(courses).toBe(1);
  await extension.evaluate(ext => ext.loseContext());
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("#watch-starter")).toBeVisible();
  expect(errors).toEqual([]);
});
