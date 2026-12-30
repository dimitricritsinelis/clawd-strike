import { expect, test } from "@playwright/test";
import { BUFF_TYPES } from "../src/runtime/buffs/BuffTypes";
import { advanceRuntime, buildRuntimeUrl, gotoAgentRuntime, renderRuntimeFrame, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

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
  expect(bounds.width).toBeLessThanOrEqual(157);
  const arms = page.locator(".hud-crosshair .hud-hit-arm");
  await expect(arms).toHaveCount(2);
  expect(await arms.first().evaluate(el => getComputedStyle(el).maskImage)).toContain("linear-gradient");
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
    autostart: "human", agentName: "BuffTest", extraSearchParams: { debug: 1, qa: 1, floorRes: "1k" },
  }), { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page, { routeId: "buff-hud" });
  // Advance the pickup clock exactly and present the resulting edge artwork.
  const tick = async (ms: number) => {
    await advanceRuntime(page, ms);
    await renderRuntimeFrame(page);
  };
  await tick(5100);
  const notices = page.locator(".hud-buff-notices");
  const veins = page.locator(".hud-buff-veins");
  await page.evaluate(() => {
    window.__debug_set_buff_vignette!({ type: "health_boost" });
    window.__debug_set_buff_vignette!({ type: "god_mode", exclusive: false });
  });
  await tick(180);
  const latest = notices.getByText("God Mode Activated", { exact: true });
  await expect(latest).toHaveCSS("color", "rgb(96, 202, 255)");
  await expect(veins).toHaveCSS("color", "rgb(96, 202, 255)");
  await expect(notices.locator("div")).toHaveCount(2);
  const box = (await latest.boundingBox())!;
  const clock = (await page.locator(".hud-timer").boundingBox())!;
  expect((await notices.boundingBox())!.y).toBeGreaterThan(clock.y + clock.height);
  expect(box.y + box.height).toBeLessThan(page.viewportSize()!.height * .30);
  expect(box.x + box.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0);
  await tick(1900);
  await expect(notices).toBeEmpty();
  await expect(page.locator(".hud-buff-captions")).toContainText("Invincible");
  const edges = veins.locator("canvas");
  await expect(edges).toHaveCount(2);
  const width = page.viewportSize()!.width;
  expect(await edges.evaluateAll((canvases, w) => canvases.every(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && (box.right <= .12 * w || box.left >= .88 * w)
      && Number(getComputedStyle(el.parentElement!).opacity) > .5;
  }), width)).toBe(true);
  await tick(10100);
  await expect(page.locator(".hud-buff-captions")).toContainText("Invincible");
  await tick(3000);
  await expect(veins).toHaveCSS("color", "rgb(69, 210, 127)");
  await expect(page.locator(".hud-buff-captions")).not.toContainText("Invincible");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const state = await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "one_tap" }));
  expect(state.visual.flashOpacity).toBe(0);
  await expect(notices).toHaveText("One Tap Activated");
  await page.evaluate(() => window.__debug_set_buff_vignette!({ type: "rapid_fire" }));
  await tick(100);
  const bloodlust = page.locator(".hud-buff-captions > div");
  await expect(bloodlust).toHaveText(/Bloodlust\s+\d+s\s*900 RPM · \+35% reload/);
  expect((await bloodlust.boundingBox())!.width).toBeLessThan(180);
  await expect(veins).toHaveCSS("transform", "none");
  const edge = veins.locator(":scope > div").first();
  const steady = await edge.evaluate(el => getComputedStyle(el).opacity);
  const still = await edges.first().evaluate(el => (el as HTMLCanvasElement).toDataURL());
  await tick(650);
  await expect(edge).toHaveCSS("opacity", steady);
  expect(await edges.first().evaluate(el => (el as HTMLCanvasElement).toDataURL())).toBe(still);
});

test("buff edges and charge track the simulation through pauses, refreshes and expiry", async ({ page }) => {
  await page.route("**/buff-charge-test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/buff-charge-test");
  const result = await page.evaluate(async () => {
    const ui = "/src/runtime/ui/";
    const tuning = "/src/runtime/tuning/gameplayTuning.ts";
    const { BuffTextHud } = await import(ui + "BuffTextHud.ts");
    const { BuffVignette } = await import(ui + "BuffVignette.ts");
    const { getGameplayTuning } = await import(tuning);
    const hud = new BuffTextHud(document.body, getGameplayTuning("desktop-human"));
    const fx = new BuffVignette(document.body);
    const fill = (row: Element) => new DOMMatrix(row.querySelector("i")!.style.transform).a;
    const edges = [...document.querySelectorAll(".hud-buff-veins canvas")];
    fx.activate("health_boost");
    fx.deactivate("health_boost");
    fx.update(.016);
    const consumed = fx.veins.hidden && fx.getDebugState().visibility === 0;
    const speed = { type: "speed_boost", durationS: 10, remainingS: 5, persistent: false };
    const shield = { type: "health_boost", durationS: 0, remainingS: 0, persistent: true };
    fx.activate(speed.type);
    fx.update(5, true);
    hud.update([speed, shield], 9, 5);
    const [timer, armor] = document.querySelectorAll(".hud-buff-captions > div");
    const half = fill(timer!);
    const charge = fill(armor!);
    const before = document.body.innerHTML;
    fx.update(0);
    hud.update([speed, shield], 9, 0);
    const frozen = document.body.innerHTML === before;
    fx.activate(shield.type);
    fx.activate(speed.type);
    fx.update(0);
    const refresh = fx.getDebugState();
    hud.announce(speed.type);
    speed.remainingS = 10;
    hud.update([speed, shield], 9, .01);
    const full = fill(timer!);
    speed.remainingS = 12;
    hud.update([speed, shield], 9, .01);
    speed.remainingS = 11;
    hud.update([speed, shield], 9, 1);
    const extended = fill(timer!);
    fx.deactivate(speed.type);
    fx.update(1);
    hud.update([shield], 9, 1);
    const previous = fx.getDebugState().dominantBuff;
    const restored = !timer!.isConnected && armor!.isConnected;
    fx.deactivate(shield.type);
    fx.update(.25);
    const expired = fx.veins.hidden && fx.motion.hidden;
    const reused = edges.length === 2 && edges.every(edge => edge.isConnected);
    fx.dispose();
    hud.dispose();
    return { consumed, half, charge, frozen, refresh, full, extended, previous, restored, expired, reused };
  });
  expect(result).toMatchObject({
    consumed: true, half: .5, frozen: true, full: 1, previous: "health_boost",
    refresh: { activeBuffCount: 2, dominantBuff: "speed_boost" }, restored: true, expired: true, reused: true,
  });
  expect(result.charge).toBeCloseTo(9 / 30, 6);
  expect(result.extended).toBeCloseTo(11 / 12, 2);
});

test("first pickup reuses prepared edge art and restores the previous color without rebuilding motion layers", async ({ page }) => {
  await page.route("**/buff-art-test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/buff-art-test");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const result = await page.evaluate(async types => {
    const ui = "/src/runtime/ui/";
    await import(ui + "combatHud.css");
    const { BuffVignette } = await import(ui + "BuffVignette.ts");
    const allocations: HTMLCanvasElement[] = [];
    document.createElement = new Proxy(document.createElement, {
      apply(target, receiver, args) {
        const el = Reflect.apply(target, receiver, args);
        if (el instanceof HTMLCanvasElement) allocations.push(el);
        return el;
      },
    });
    const fx = new BuffVignette(document.body);
    const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>(".hud-buff-edges canvas"));
    const [edge, right] = document.querySelectorAll<HTMLCanvasElement>(".hud-buff-veins canvas");
    const motion = canvases.filter(el => !el.closest(".hud-buff-veins"));
    const painted = (el: HTMLCanvasElement) => el.getContext("2d")!
      .getImageData(0, 0, el.width, el.height).data.some((v, i) => i % 4 === 3 && v > 0);
    const count = allocations.length;
    const sprites = allocations.filter(el => !el.isConnected);
    const prepared = motion.length > 0 && sprites.length > 0 && allocations.every(painted);
    // The renderer animates the visible strips. Its source art and the time/speed
    // layers should stay byte-for-byte stable for all colors.
    const baked = [...motion, ...sprites].map(el => el.toDataURL());
    fx.activate("speed_boost");
    fx.update(.02, true);
    const sprint = edge!.toDataURL();
    const visible = painted(edge!);
    fx.update(.02, true);
    const next = edge!.toDataURL();
    for (let i = 0; i < 60; i++) fx.update(1 / 60, true);
    const moving = edge!.toDataURL();
    const animated = moving !== sprint && next !== sprint;
    fx.update(0);
    fx.update(.1, true, false, false);
    const frozen = edge!.toDataURL() === moving;
    fx.activate("bullet_time");
    fx.update(.02, true);
    const time = edge!.toDataURL();
    const unmasked = canvases.every(el => getComputedStyle(el.parentElement!).maskImage === "none");
    fx.deactivate("bullet_time");
    fx.update(.02, true);
    const returning = fx.dominantType === "speed_boost" && edge!.toDataURL() !== time;
    fx.update(.25, true); // Let the outgoing clock dissolve.
    const resumed = edge!.toDataURL();
    // The underlying wind keeps moving even while the clock takes the lead.
    // Replay the same travel without an intervening pickup on the same surfaces.
    fx.clear();
    fx.activate("speed_boost");
    fx.update(.02, true);
    fx.update(.02, true);
    for (let i = 0; i < 60; i++) fx.update(1 / 60, true);
    fx.update(.1, true, false, false);
    fx.update(.02, true);
    fx.update(.02, true);
    fx.update(.25, true);
    const restored = returning && edge!.toDataURL() === resumed;
    const colors = new Set(types.map(type => {
      fx.activate(type);
      fx.update(.2);
      return edge!.toDataURL();
    })).size;
    const nearRifle = () => right!.getContext("2d")!
      .getImageData(0, right!.height / 2, right!.width, right!.height / 2).data.some((v, i) => i % 4 === 3 && v > 0);
    const initial = nearRifle();
    fx.update(.2, false, true);
    const reload = initial && !nearRifle() && painted(right!);
    fx.update(.2);
    const returned = nearRifle();
    const stable = [...motion, ...sprites].every((el, i) => el.toDataURL() === baked[i]);
    const reused = allocations.length === count && canvases.every(el => el.isConnected);
    fx.dispose();
    return { prepared, visible, stable, animated, frozen, colors, reload, returned, distinct: time !== sprint, unmasked, restored, reused };
  }, BUFF_TYPES);
  expect(result).toEqual({
    prepared: true, visible: true, stable: true, animated: true, frozen: true,
    colors: 12, reload: true, returned: true, distinct: true, unmasked: true, restored: true, reused: true,
  });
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
    await expect(captions).toContainText("1 headshot per press");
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
    // Only the timed assault grants the full extension to Berserker itself.
    const hud = new BuffTextHud(document.body, getGameplayTuning("desktop-agent"));
    const stack = [
      { type: "health_boost", persistent: true, durationS: 0, remainingS: 0 },
      { type: "berserker", persistent: false, durationS: 12, remainingS: 16 },
    ];
    hud.update(stack, 10, .01, 4);
    hud.update(stack, 10, 0);
    const gain = hud.gain.textContent;
    hud.update(stack, 10, 1);
    const fx = new BuffVignette(document.body);
    fx.activate("speed_boost");
    fx.update(.1, false);
    const still = fx.motion.hidden;
    fx.update(.1, true);
    const moving = !fx.motion.hidden && !fx.veins.hidden;
    fx.activate("vampire");
    fx.update(.1);
    return {hp, shield, depleted: health.shield.hidden, hits, gold, normal, gain, expired: !hud.gain.isConnected,
      still, moving, vampire: !fx.veins.hidden};
  });
  expect(result).toEqual({ hp: "25", shield: "30", depleted: true, hits: ["shield", "break", "damage", "god"],
    gold: "var(--hud-gold)", normal: "currentColor", gain: "+4s", expired: true, still: true, moving: true, vampire: true });
});
