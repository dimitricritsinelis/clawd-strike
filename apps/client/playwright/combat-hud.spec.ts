import { expect, test } from "@playwright/test";
import { BUFF_TYPES } from "../src/runtime/buffs/BuffTypes";
import { advanceRuntime, buildRuntimeUrl, gotoAgentRuntime, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

test("mouse sensitivity affects camera travel and the crosshair settles with the rifle", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException("Denied"));
  });
  await page.goto("/?qa=1&autostart=human&name=Sight&floors=blockout&walls=blockout&ao=0");
  await waitForRuntimeReady(page);
  const look = async () => {
    await page.getByTestId("game-canvas").click({ button: "right" });
    await advanceRuntime(page, 40);
    const yaw = () => page.evaluate(() => JSON.parse(window.render_game_to_text!()).view.camera.yawDeg as number);
    const from = await yaw();
    await page.evaluate(() => document.dispatchEvent(new MouseEvent("mousemove", { movementX: 40 })));
    await advanceRuntime(page, 40);
    return Math.abs(((await yaw()) - from + 540) % 360 - 180);
  };
  const controls = async () => {
    await page.keyboard.press("Escape");
    await advanceRuntime(page, 17);
    await page.getByRole("button", { name: "Controls" }).click();
  };
  const normal = await look();
  expect(normal).toBeGreaterThan(4);
  await controls();
  const slider = page.getByRole("slider", { name: "Mouse sensitivity" });
  await expect(slider).toHaveValue("100");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "25%");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  expect(await look()).toBeCloseTo(normal / 4, 2);
  const crosshair = page.locator(".hud-crosshair");
  await expect(crosshair).toHaveClass(/precise/);
  await page.mouse.click(500, 240);
  await advanceRuntime(page, 50);
  await expect(crosshair).not.toHaveClass(/precise/);
  await advanceRuntime(page, 320);
  await expect(crosshair).toHaveClass(/precise/);
  await controls();
  await expect(slider).toHaveValue("25");
  await page.getByRole("button", { name: "Reset mouse sensitivity" }).click();
  await expect(slider).toHaveValue("100");
});

test("kill feed shows only names and distinct kill symbols while the total tracks wave scoring", async ({ page }, testInfo) => {
  const icons: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/assets/ui/buffs/")) icons.push(request.url());
  });
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human", agentName: "FeedTest", extraSearchParams: { debug: 1, god: 1 },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "combat-hud" });
  await advanceRuntime(page, 6000);
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "speed_boost" });
    for (let i = 1; i <= 11; i++) {
      window.__debug_emit_combat_feedback!({ enemyName: "Bot" + i, isHeadshot: i === 11, didKill: true });
    }
  });
  await advanceRuntime(page, 350);
  const feed = page.getByRole("log", { name: "Kill feed" });
  await expect(feed.locator(".hud-elimination")).toHaveText(["Bot11", "Bot10", "Bot9", "Bot8"]);
  await expect(feed.locator(".hud-elimination").first()).toHaveAttribute("aria-label", "Headshot, Bot11");
  await expect(page.getByTestId("score")).toHaveText("64");
  const masks = await feed.locator(".hud-elimination").evaluateAll(rows =>
    rows.map(row => getComputedStyle(row, "::before").maskImage));
  expect(masks).not.toContain("none");
  expect(masks[0]).not.toEqual(masks[1]);
  await expect(page.locator(".hud-buff-captions")).toHaveText(/Adrenaline Rush\s+\d+s\s*\+20% speed/);
  expect(icons).toEqual([]);
  const banner = page.locator(".hud-headshot");
  await expect(banner).toHaveCSS("opacity", "1");
  const pickup = page.locator(".hud-buff-notices");
  await expect.poll(async () => {
    const notice = (await pickup.boundingBox())!;
    return (await banner.boundingBox())!.y >= notice.y + notice.height;
  }).toBe(true);
  const bounds = (await banner.boundingBox())!;
  const clock = (await page.locator(".hud-timer").boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(clock.y + clock.height);
  expect(bounds.y + bounds.height).toBeLessThan(page.viewportSize()!.height / 3);
  await advanceRuntime(page, 3200);
  await expect(feed.locator(".hud-elimination")).toHaveCount(0);
  await expect(banner).toHaveCSS("opacity", "0");
});

test("only reloading shows a progress bar and the ammo numbers stay in place", async ({ page }, testInfo) => {
  await gotoAgentRuntime(page, {
    baseUrl: testInfo.project.use.baseURL as string, agentName: "ReloadHud",
  });
  const track = page.locator(".hud-ammo .hud-track");
  const ammo = page.locator(".hud-ammo .hud-readout");
  await expect(page.locator(".hud-health .hud-track")).toHaveCount(0);
  await expect(track).toBeHidden();
  await page.evaluate(() => window.agent_apply_action!({ fire: true }));
  await advanceRuntime(page, 150);
  await expect(track).toBeHidden();
  const restingY = (await ammo.boundingBox())!.y;
  await page.evaluate(() => window.agent_apply_action!({ reload: true }));
  await advanceRuntime(page, 350);
  await expect(track).toBeVisible();
  expect((await ammo.boundingBox())!.y).toBeCloseTo(restingY);
  const fill = await track.locator("div").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  expect(fill).toBeGreaterThan(0);
  expect(fill).toBeLessThan(1);
  await advanceRuntime(page, 3500);
  await expect(track).toBeHidden();
  expect((await ammo.boundingBox())!.y).toBeCloseTo(restingY);
});

test("buff pickups announce their color above the crosshair and restore the previous pulse on expiry", async ({ page }, testInfo) => {
  await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
    autostart: "human", agentName: "BuffTest", extraSearchParams: { debug: 1 },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "buff-hud" });
  await advanceRuntime(page, 5100);
  const notices = page.locator(".hud-buff-notices");
  const veins = page.locator(".hud-buff-veins");
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "health_boost" });
    window.__debug_set_buff_vignette!({ type: "god_mode", exclusive: false });
  });
  await advanceRuntime(page, 180);
  const latest = notices.getByText("God Mode Activated", { exact: true });
  await expect(latest).toHaveCSS("color", "rgb(96, 202, 255)");
  await expect(veins).toHaveCSS("color", "rgb(96, 202, 255)");
  await expect(notices.locator("div")).toHaveCount(2);
  const box = (await latest.boundingBox())!;
  const clock = (await page.locator(".hud-timer").boundingBox())!;
  expect((await notices.boundingBox())!.y).toBeGreaterThan(clock.y + clock.height);
  expect(box.y + box.height).toBeLessThan(page.viewportSize()!.height * .30);
  expect(box.x + box.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0);
  await advanceRuntime(page, 1900);
  await expect(notices).toBeEmpty();
  await expect(page.locator(".hud-buff-captions")).toContainText("Invincible");
  await advanceRuntime(page, 8100);
  await expect(veins).toHaveCSS("color", "rgb(69, 210, 127)");
  await expect(page.locator(".hud-buff-captions")).not.toContainText("Invincible");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const state = await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "one_tap" }));
  expect(state.visual.flashOpacity).toBe(0);
  await expect(notices).toHaveText("One Tap Activated");
  await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "rapid_fire" }));
  await advanceRuntime(page, 100);
  const bloodlust = page.locator(".hud-buff-captions > div");
  await expect(bloodlust).toHaveText(/Bloodlust\s+\d+s\s*\+25% RPM · \+35% reload/);
  expect((await bloodlust.boundingBox())!.width).toBeLessThan(180);
  await expect(veins).toHaveCSS("transform", "none");
});

test.describe("touch buff HUD", () => {
  test.use({ hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (iPhone) Mobile/15E148", viewport: { width: 844, height: 390 } });

  test("all twelve buff timers fit between the readouts and controls in both orientations", async ({ page }, testInfo) => {
    await page.goto(buildRuntimeUrl(testInfo.project.use.baseURL as string, {
      autostart: "human", agentName: "BuffStack", extraSearchParams: { debug: 1, god: 1 },
    }), { waitUntil: "domcontentloaded" });
    await waitForRuntimeReady(page, { routeId: "touch-buffs" });
    await advanceRuntime(page, 5100);
    await page.evaluate(types => {
      for (const type of types) window.__debug_set_buff_vignette!({ type, exclusive: false });
    }, BUFF_TYPES);
    await advanceRuntime(page, 100);
    const captions = page.locator(".hud-buff-captions");
    await expect(captions.locator("div")).toHaveCount(12);
    await expect(captions).toContainText("Auto headshots");
    await expect(page.locator(".hud-buff-notices")).toContainText("Berserker Activated");
    for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await page.evaluate(() => {
        window.__debug_set_buff_vignette!({ type: "chain_lightning", exclusive: false });
        window.__debug_set_buff_vignette!({ type: "explosive_rounds", exclusive: false });
        window.__debug_emit_combat_feedback!({ isHeadshot: true });
      });
      await advanceRuntime(page, 300);
      const notice = (await page.locator(".hud-buff-notices").boundingBox())!;
      expect(notice.y + notice.height).toBeLessThan(size.height * .30);
      expect(notice.x).toBeGreaterThan(0);
      expect(notice.x + notice.width).toBeLessThan(size.width);
      await expect.poll(async () => (await page.locator(".hud-headshot").boundingBox())!.y)
        .toBeGreaterThanOrEqual(notice.y + notice.height);
      const box = (await captions.boundingBox())!;
      const ammo = (await page.locator(".hud-touch.hud-ammo").boundingBox())!;
      const reload = (await page.getByText("R", { exact: true }).filter({ visible: true }).boundingBox())!;
      expect(ammo.y).toBeGreaterThan(0);
      expect(ammo.y + ammo.height).toBeLessThan(box.y);
      expect(box.y + box.height).toBeLessThan(reload.y);
      expect(await captions.locator("div").evaluateAll(rows => rows.every(row => {
        const r = row.getBoundingClientRect();
        return r.right < innerWidth / 2 - 9 || r.left > innerWidth / 2 + 9 || r.top > innerHeight / 2 + 9;
      }))).toBe(true);
    }
  });
});

for (const reduced of [false, true]) {
  test(`Vampire credits only restored health and batches fast kills (reduced motion ${reduced})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    await page.route("**/siphon-test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("/siphon-test");
    const result = await page.evaluate(async () => {
      const ui = "/src/runtime/ui/";
      const gameUrl = "/src/runtime/game/Game.ts";
      const tuningUrl = "/src/runtime/tuning/gameplayTuning.ts";
      const threeUrl = "/node_modules/.vite/deps/three.js";
      const { HealthHud } = await import(ui + "HealthHud.ts");
      const { VampireSiphon } = await import(ui + "VampireSiphon.ts");
      const { Game } = await import(gameUrl);
      const { getGameplayTuning } = await import(tuningUrl);
      const { PerspectiveCamera } = await import(threeUrl);
      const game = Object.assign(Object.create(Game.prototype), {
        playerHealth: 95, isDead: false, gameplayTuning: getGameplayTuning("desktop-human"),
      });
      const health = new HealthHud(document.body);
      const fx = new VampireSiphon(document.body, health);
      const camera = new PerspectiveCamera(70, 1.5, .1, 100);
      const source = [{ x: 0, y: 0, z: -5 }];
      const advance = (dt: number) => fx.update(dt, camera, true);
      const text = () => fx.gain.hidden ? "" : fx.gain.textContent;
      fx.collect(source, game.restorePlayerHealth(30), camera);
      advance(.15);
      const moving = !fx.canvas.hidden;
      advance(0);
      advance(.21);
      const capped = text();
      const cross = health.cross.style.transform;
      fx.clear();
      fx.collect(source, game.restorePlayerHealth(30), camera);
      advance(.4);
      const full = text();
      game.playerHealth = 20;
      fx.collect(source, game.restorePlayerHealth(30), camera);
      advance(.09);
      fx.collect(source, game.restorePlayerHealth(30), camera);
      advance(.27);
      const batch = text();
      advance(0);
      const paused = text();
      advance(1);
      const expired = text();
      fx.collect([{ x: 0, y: 0, z: 4 }], 5, camera);
      advance(.1);
      const behind = !fx.canvas.hidden;
      fx.clear();
      const cleared = fx.canvas.hidden && fx.gain.hidden;
      fx.dispose();
      health.dispose();
      return { moving, capped, cross, full, batch, paused, expired, behind, cleared, children: document.body.childElementCount };
    });
    expect(result).toMatchObject({
      moving: !reduced, capped: "+5 HP", full: "", batch: "+60 HP", paused: "+60 HP",
      expired: "", behind: false, cleared: true, children: 0,
    });
    expect(Boolean(result.cross)).toBe(!reduced);
  });
}

test("shield, invulnerability, time gains and movement effects report their actual state", async ({ page }) => {
  await page.route("**/buff-display-test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/buff-display-test");
  const result = await page.evaluate(async () => {
    const ui = "/src/runtime/ui/";
    const gameUrl = "/src/runtime/game/Game.ts";
    const tuningUrl = "/src/runtime/tuning/gameplayTuning.ts";
    const { Game } = await import(gameUrl);
    const { getGameplayTuning } = await import(tuningUrl);
    const { BuffTextHud } = await import(ui + "BuffTextHud.ts");
    const { BuffVignette } = await import(ui + "BuffVignette.ts");
    const { HealthHud } = await import(ui + "HealthHud.ts");
    const { AmmoHud } = await import(ui + "AmmoHud.ts");
    const health = new HealthHud(document.body);
    health.update({ health: 25, overshield: 30 }, 1);
    const hp = health.numericEl.textContent;
    const shield = health.shield.textContent;
    health.update({ health: 25 }, .016);
    const ammo = new AmmoHud(document.body, 30);
    const snapshot = { mag: 30, reserve: 120, reloading: false, reloadT01: 0 };
    ammo.update(snapshot, true);
    const gold = ammo.root.style.getPropertyValue("--ammo");
    ammo.update(snapshot, false);
    const normal = ammo.root.style.getPropertyValue("--ammo");
    const hits: string[] = [];
    let damage = 0;
    const game = Object.assign(Object.create(Game.prototype), {
      overshield: 30, enemyManager: { getPlayerHealthDelta: () => damage },
    });
    game.setPlayerHitCallback((_angle: number, kind: string) => hits.push(kind));
    for (damage of [20, 40, 60]) game.enemyManager.onPlayerHit(0, 20);
    game.invulnerable = true;
    game.enemyManager.onPlayerHit(0, 20);
    const hud = new BuffTextHud(document.body, getGameplayTuning("desktop-human"));
    const stack = [{type: "health_boost", persistent: true}, {type: "berserker", remainingS: 12}];
    hud.update(stack, 10, .01, 4);
    hud.update(stack, 10, 0);
    const gain = hud.gain.textContent;
    hud.update(stack, 10, 1);
    const fx = new BuffVignette(document.body);
    fx.activate("speed_boost");
    fx.update(.1, false);
    const still = fx.motion.hidden;
    fx.update(.1, true);
    const moving = !fx.motion.hidden && fx.veins.hidden;
    fx.activate("vampire");
    fx.update(.1);
    return {hp, shield, depleted: health.shield.hidden, hits, gold, normal, gain, expired: !hud.gain.isConnected,
      still, moving, vampire: !fx.veins.hidden};
  });
  expect(result).toEqual({ hp: "25", shield: "30", depleted: true, hits: ["shield", "break", "damage", "god"],
    gold: "var(--hud-gold)", normal: "currentColor", gain: "+4s", expired: true, still: true, moving: true, vampire: true });
});
