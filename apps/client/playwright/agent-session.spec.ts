import { expect, test, type Page } from "@playwright/test";
import { AGENT_PROFILE } from "../../shared/agentRanked";
import type { PublicAgentObserveState } from "../src/runtime/bootstrap/runtimeState";

async function observe(page: Page): Promise<PublicAgentObserveState> {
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
        version: 1, playerKey: null, limit: 1, headless: false, coach: false, deadlineMs: Date.now() + 180_000,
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

test("@smoke a personalized browser-only link launches the ordinary first-person FPS with a narrow control surface", async ({ page }) => {
  await page.goto("/?autostart=agent&pilot=1&name=Arc7&precision=.85", { waitUntil: "domcontentloaded" });
  await ready(page);
  const caption = page.getByTestId("agent-progress");
  await expect(page.getByTestId("game-canvas")).toBeVisible();
  await expect(caption).toContainText("Line up headshots");
  await expect(caption).toContainText(/Ranked|PB/);
  await expect(page.getByRole("button", { name: "Agent sound" })).toHaveAttribute("aria-pressed", "false");
  const state = await observe(page);
  expect(state.profile).toEqual(AGENT_PROFILE);
  expect(state.kit).toMatchObject({ weapon: "ak47", squad: "raiders" });
  expect(state.assault?.remainingS).toBeLessThanOrEqual(120);
  expect(state.perception.nearWall).toEqual({ left: expect.any(Boolean), front: expect.any(Boolean), right: expect.any(Boolean) });
  expect(Object.keys(state.perception).sort()).toEqual(["movementBlocked", "nearWall", "visibleOrbs", "visibleTargets"]);
  expect(await page.evaluate(() => [
    window.agent_apply_action, window.__qa_route_state, window.__debug_eliminate_all_bots, window.advanceTime,
    window.__qa_render_frame, window.__debug_set_buff_orbs, document.pointerLockElement,
  ].every(val => val == null))).toBe(true);
  const reader = await page.evaluate(() => JSON.parse(window.render_game_to_text!()));
  expect(reader.contract).toBe("public-agent-v1");
  expect(JSON.stringify(reader)).not.toMatch(/"seed"|"playerKey"|"token"|"world"|"colliders"|"bots"/);
  expect(await page.evaluate(() => !document.cookie.includes("clawd-agent"))).toBe(true);
  // The spectator starts muted. Hearing still works, with no source, range,
  // aim point or actor identifier attached to the transient sector.
  await expect.poll(async () => {
    const feedback = (await observe(page)).feedback;
    return feedback?.recentEvents?.some(event => event.type === "footstep" || event.type === "gunshot");
  }, { timeout: 20_000 }).toBe(true);
  const sounds = (await observe(page)).feedback?.recentEvents?.filter(event =>
    event.type === "footstep" || event.type === "gunshot") ?? [];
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
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const requests: string[][] = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/agent") && request.method() === "POST") {
      requests.push(Object.keys(request.postDataJSON()).sort());
    }
  });
  await page.addInitScript(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (s: string) => { text = s; }, readText: async () => text,
    } });
  });
  await page.goto("/?mode=agent", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Watch starter" }).click();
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
  expect(requests).toEqual([["key", "name", "op", "season"], ["op", "season", "tape", "token"]]);
  await page.getByRole("button", { name: "Copy challenge" }).click();
  const share = await page.evaluate(() => navigator.clipboard.readText());
  expect(share).toContain(state.score.lastRun!.toLocaleString("en-US"));
  expect(share).toContain("/?mode=agent");
  expect(share).not.toMatch(/[a-f0-9]{64}/);
  await page.getByLabel("Next strategy").selectOption({ label: "Hunt pickups" });
  await resume.click();
  const progress = page.getByTestId("agent-progress");
  await expect(progress).toContainText("Hunt pickups");
  await expect(progress).toContainText("PB " + state.score.lastRun!.toLocaleString("en-US"));
  await expect(progress).toContainText("World");
  expect((await observe(page)).feedback?.episodeId).not.toEqual(initial.feedback?.episodeId);
  await page.getByRole("button", {name:"Stop", exact:true}).click();
  await expect(page.locator("#watch-starter")).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(errors).toEqual([]);
});
