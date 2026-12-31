import { expect, test, type Page } from "@playwright/test";
import { advanceRuntime, gotoAgentRuntime, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

const tactic = "Back away during reloads";
const trial = { attempt: 2, role: "trial", tactic, uses: 0, best: 416 };

test("ranked score, hunt and overtime stay readable and reset together", async ({ page }) => {
  await page.route("**/agent-hud-test", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><div id="runtime-root" style="--hud-font:Arial,sans-serif"></div>',
  }));
  await page.goto("/agent-hud-test");
  const states = await page.evaluate(async () => {
    const ui = "/src/runtime/ui/";
    await import(ui + "combatHud.css");
    const { ScoreHud } = await import(ui + "ScoreHud.ts");
    const { TimerHud } = await import(ui + "TimerHud.ts");
    const { KillFeed } = await import(ui + "KillFeed.ts");
    const root = document.getElementById("runtime-root")!;
    const hud = new ScoreHud(root, false);
    const clock = new TimerHud(root);
    const feed = new KillFeed(hud.root);
    const read = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const records = () => ["score", "agent-best", "agent-world", "agent-pace"].map(id => read(id).textContent);
    const hunt = { label: "Tea Terrace", bearingDeg: -40, remainingS: 9.1, kills: 0, goal: 3, reward: 200, inside: false };
    const base = { score: 277, personalBest: 2219, worldRecord: 3176, paceDelta: 42, overtime: 0, overtimeTarget: 2500, hunt };
    hud.enableAssault(true, () => {});
    hud.setAgentStatus({ ...base, ranked: false });
    const offline = records();
    hud.setAgentStatus({ ...base, ranked: false, trainingBest: 1595 });
    const training = [read("agent-best").parentElement!.textContent, read("agent-pace").parentElement!.textContent,
      read("agent-world").parentElement!.hidden];
    hud.setAgentStatus(base);
    const ahead = records();
    const toLead = read("agent-world-gap").textContent;
    const official = [read("agent-best").parentElement!.textContent, read("agent-world").parentElement!.hidden];
    const direction = read("agent-hunt").querySelector("i")!.getAttribute("aria-label");
    const target = read("agent-hunt").innerText;
    hud.setAgentStatus({ ...base, paceDelta: -35, hunt: { ...hunt, inside: true, kills: 2 } });
    const behind = records();
    const inside = read("agent-hunt").innerText;
    hud.showKill({ score: 2375, kills: 111, headshots: 89 }, true);
    const complete = { ...base, score: 2575, paceDelta: 0, hunt: { ...hunt, inside: true, kills: 3 } };
    hud.setAgentStatus(complete);
    const reward = [read("score").textContent, read("agent-pace").textContent, read("agent-goal").textContent];
    const won = read("agent-hunt").innerText;
    hud.update(2);
    hud.setAgentStatus({ ...complete, hunt: { ...complete.hunt, inside: false } });
    const expired = read("agent-hunt").hidden;
    hud.setAgentStatus({ ...complete, hunt: { ...complete.hunt, next: { label: "Rug Gate", bearingDeg: 10 } } });
    const preview = read("agent-hunt").innerText;
    clock.countdown(20);
    clock.countdown(20, 1);
    const overtime = clock.root.innerText;
    clock.reset();
    clock.countdown(120);
    hud.reset();
    const reset = [read("score").textContent, clock.root.textContent, read("agent-records").hidden];
    const pursuit = { state: "active", remainingS: 4, remainingM: 8, leftZone: false };
    const cache = { label: "Garden Arch", zone: "GARDEN_ARCH", remainingS: 7.7, shootS: 3, walkS: 6 };
    hud.setAgentStatus({ ...complete, pursuit, cache });
    const offer = read("agent-cache").innerText;
    const move = read("agent-hunt").innerText;
    hud.setAgentStatus({ ...complete, pursuit: { ...pursuit, leftZone: true, remainingM: 0 } });
    const seek = read("agent-hunt").innerText;
    const consumed = read("agent-cache").hidden;
    hud.setAgentStatus({ ...complete, pursuit: { ...pursuit, state: "won" } });
    const earned = read("agent-hunt").innerText;
    hud.reset();
    hud.setAgentStatus({ ...complete, pursuit: { ...pursuit, state: "lost" } });
    const missed = read("agent-hunt").innerText;
    hud.reset();
    const next = { ...base, score: 3300, overtime: 2, overtimeGoal: 14, overtimeKills: 8, paceDelta: null, sprintScore: 2765 };
    hud.setAgentStatus({ ...next, score: 3176, paceDelta: 17 });
    const tied = [read("agent-world-gap").textContent, read("agent-pace").parentElement!.textContent];
    hud.setAgentStatus(next);
    const pending = read("agent-pace").parentElement!.textContent;
    hud.setAgentStatus({ ...next, sprintVerified: true });
    const banked = read("agent-pace").parentElement!.textContent;
    clock.countdown(16, 2);
    for (let i = 0; i < 4; i++) feed.addKill("Ace", false, "ak47");
    root.style.setProperty("--buff-count", "11");
    const buffs = document.createElement("div");
    buffs.className = "hud-buff-captions";
    for (let i = 0; i < 11; i++) buffs.append(document.createElement("div"));
    root.append(buffs);
    return { offline, training, official, ahead, behind, direction, target, inside, won, reward, expired, preview,
      overtime, reset, pending, banked, toLead, tied, offer, consumed, move, seek, earned, missed };
  });
  expect(states.offline).toEqual(["277", "Unavailable", "Unavailable", "–"]);
  expect(states.training).toEqual(["Training best1,595", "Training pace+42", false]);
  expect(states.toLead).toBe("2,900 to lead");
  expect(states.tied).toEqual(["1 to lead", "PB pace+17"]);
  expect(states.offer).toMatch(/Garden Arch.*8s.*One Tap.*Shoot 3s.*Walk 6s/is);
  expect(states.consumed).toBe(true);
  expect(states.move).toMatch(/Pursuit.*Leave zone.*4.0s.*8m left/is);
  expect(states.seek).toMatch(/Kill now/i);
  expect(states.earned).toMatch(/Pursuit won.*\+300/is);
  expect(states.missed).toMatch(/Pursuit missed.*\+100/is);
  expect(states.official).toEqual(["Personal best2,219", false]);
  expect(states.ahead).toEqual(["277", "2,219", "3,176", "+42"]);
  expect(states.behind).toEqual(["277", "2,219", "3,176", "−35"]);
  expect(states.direction).toBe("40 degrees left");
  expect(states.target).toMatch(/Tea Terrace.*10s.*Enter zone.*0\/3 kills/is);
  expect(states.inside).toMatch(/In zone.*2\/3 kills/i);
  expect(states.won).toMatch(/Hunt complete\s*\+200 pts & buff/i);
  expect(states.reward).toEqual(["2,575", "Even", "Survive for overtime"]);
  expect(states.expired).toBe(true);
  expect(states.preview).toMatch(/Next.*Rug Gate.*10s.*Get in position/is);
  expect(states.overtime).toMatch(/OT 1\s*00:20/);
  expect(states.pending).toBe("PB gap+1,081");
  expect(states.banked).toBe(states.pending);
  expect(states.reset).toEqual(["0", "02:00", true]);
  await expect(page.getByTestId("agent-goal")).toHaveText("Next · 8/14 kills · 6 left");
  await expect(page.getByTestId("agent-world-gap")).toHaveText("+124 ahead");
  await expect(page.locator(".hud-timer")).toHaveText(/OT 2\s*00:16/);
  for (const viewport of [{ width: 1280, height: 720 }, { width: 640, height: 400 }]) {
    await page.setViewportSize(viewport);
    const rightEdges = await Promise.all(["score", "agent-best", "agent-world", "agent-pace"].map(async id => {
      const { x, width } = (await page.getByTestId(id).boundingBox())!;
      return x + width;
    }));
    expect(Math.max(...rightEdges) - Math.min(...rightEdges)).toBeLessThan(1);
    const feed = (await page.locator(".hud-kill-feed").boundingBox())!;
    const buffs = (await page.locator(".hud-buff-captions").boundingBox())!;
    expect(feed.y + feed.height).toBeLessThanOrEqual(buffs.y);
    await expect(page.getByTestId("agent-hunt")).toBeInViewport({ ratio: 1 });
  }
});

async function report(page: Page, detail: unknown) {
  await page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent("clawd:agent-progress", { detail }));
  }, detail);
}

test("agent progress is opt-in, informational and clears on retry", async ({ page }, testInfo) => {
  await gotoAgentRuntime(page, {
    baseUrl: testInfo.project.use.baseURL as string, agentName: "Scout7",
    extraSearchParams: { qa: 1, floors: "blockout", walls: "blockout", ao: 0 },
  });
  const caption = page.getByTestId("agent-progress");
  const coach = page.getByTestId("coach-next");
  await expect(caption).toBeHidden();
  for (const invalid of [null, {}, { ...trial, uses: -1 }, { ...trial, role: "other" }, { ...trial, attempt: 0 }]) {
    await report(page, invalid);
    await expect(caption).toBeHidden();
  }
  const before = await page.evaluate(() => window.agent_observe!());
  await report(page, { ...trial, attempt: 1, role: "baseline", uses: null, best: null, tactic: "<img> Scan for targets" });
  await expect(caption).toContainText("Run 1 · Baseline");
  await expect(caption).not.toContainText(/uses|Best/);
  await expect(caption).toContainText("<img> Scan for targets");
  await expect(caption.locator("img")).toHaveCount(0);
  await report(page, trial);
  await expect(caption).toContainText("Run 2 · Trial");
  await expect(caption).toContainText("0 uses");
  await expect(caption).toContainText(tactic);
  await expect(coach).toHaveAccessibleName("Coach next run");
  await expect(coach).toHaveAttribute("aria-pressed", "false");
  await coach.click();
  await expect(coach).toHaveAttribute("aria-pressed", "true");
  await expect(caption).toContainText("Finish this run, then give your agent feedback in chat.");
  await coach.press("Space");
  await expect(coach).toHaveAttribute("aria-pressed", "false");
  await coach.press("Enter");
  await report(page, { ...trial, uses: 4 });
  await expect(caption).toContainText("4 uses");
  await expect(coach).toHaveText("Coaching queued");
  expect(await page.evaluate(() => window.agent_observe!())).toBe(before);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 640, height: 400 }]) {
    await page.setViewportSize(viewport);
    await expect(coach).toBeInViewport({ ratio: 1 });
    await expect(caption.locator(".agent-progress-details span").last()).toBeVisible({ visible: viewport.width > 900 });
    const bounds = (await caption.boundingBox())!;
    const hp = (await page.locator(".hud-health").boundingBox())!;
    const ammo = (await page.locator(".hud-ammo").boundingBox())!;
    expect(bounds.y).toBeGreaterThan(viewport.height * .72);
    expect(bounds.x).toBeGreaterThan(hp.x + hp.width);
    expect(bounds.x + bounds.width).toBeLessThan(ammo.x);
  }

  await page.evaluate(() => window.agent_apply_action!({ moveZ: 1 }));
  for (let i = 0; i < 30 && !await page.getByTestId("game-over").isVisible(); i++) {
    await advanceRuntime(page, 2000);
  }
  await expect(page.getByTestId("game-over")).toBeVisible();
  await report(page, trial);
  await expect(caption).toBeHidden();
  await expect(coach).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("play-again").click();
  // QA mode advances only on explicit steps, including the respawn fade.
  await advanceRuntime(page, 500);
  expect(await page.evaluate(() => JSON.parse(window.agent_observe!()).gameplay)).toMatchObject({
    alive: true, gameOverVisible: false,
  });
  await expect(caption).toBeHidden();
  await expect(coach).toHaveAttribute("aria-pressed", "false");
  await report(page, { ...trial, attempt: 3, role: "champion" });
  await expect(caption).toContainText("Run 3 · Saved");
});

test("human gameplay ignores the spectator event", async ({ page }) => {
  await page.goto("/?autostart=human&name=Scout7&qa=1&floors=blockout&walls=blockout&ao=0");
  await waitForRuntimeReady(page);
  await report(page, trial);
  await expect(page.getByTestId("agent-progress")).toHaveCount(0);
  await expect(page.getByTestId("coach-next")).toHaveCount(0);
});

test("the spectator reads live Vampire healing and only actual Berserker extensions", async ({ page }) => {
  await page.route("**/buff-readout-test", route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><div id="runtime-root"></div>',
  }));
  await page.goto("/buff-readout-test");
  const labels = await page.evaluate(async () => {
    const runtime = "/src/runtime/";
    const { BuffTextHud } = await import(runtime + "ui/BuffTextHud.ts");
    const { getGameplayTuning } = await import(runtime + "tuning/gameplayTuning.ts");
    const root = document.getElementById("runtime-root")!;
    const hud = new BuffTextHud(root, getGameplayTuning("desktop-agent"));
    const buffs = ["vampire", "berserker"].map(type => ({ type, remainingS: 8, durationS: 12, persistent: false }));
    const state = { rpm: 600, rushS: 0, steady: 0, berserkerKills: 2 };
    return [16, 8, 4, 0, 30].map(vampireHeal => {
      hud.update(buffs, 0, 1 / 60, .5, { ...state, vampireHeal, fixedBerserker: vampireHeal !== 30 });
      const detail = (name: string) => root.querySelector('[data-buff-name="' + name + '"] small')!.textContent;
      return [detail("Vampire"), detail("Berserker"), root.querySelector(".hud-buff-extension")?.textContent ?? null];
    });
  });
  expect(labels).toEqual([
    ...[16, 8, 4].map(heal => [`+${heal} HP/kill · 150 max`, "Other buffs +0.5s/kill · Orb 2/3", null]),
    ["Preserves bonus HP", "Other buffs +0.5s/kill · Orb 2/3", null],
    ["+30 HP/kill · 150 max", "+0.5s/kill · Orb 2/3", "+0.5s"],
  ]);
});

test("an immediate last-run receipt fully reveals the result even if there are no more game ticks", async ({ page }) => {
  await page.route("**/instant-receipt", route => route.fulfill({ contentType: "text/html", body: "<div></div>" }));
  await page.goto("/instant-receipt");
  const state = await page.evaluate(async () => {
    const entry = "/src/runtime/ui/DeathScreen.ts";
    const { DeathScreen } = await import(entry);
    const screen = new DeathScreen(document.body, { autoRespawnS: null, restartOnBackdropClick: false });
    screen.show({
      playerName: "Test", stage: 5, survived: true, overtime: 2, kills: 120, headshots: 79,
      finalScore: 4200, activeTimeS: 160, accuracy: 85, submission: Promise.resolve("submitted"),
    });
    await Promise.resolve();
    return { visible: screen.isVisible(), settled: screen.isSettled(), opacity: getComputedStyle(screen.root).opacity };
  });
  expect(state).toEqual({ visible: true, settled: true, opacity: "1" });
});
