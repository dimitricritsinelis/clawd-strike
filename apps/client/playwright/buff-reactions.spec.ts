import { expect, test } from "@playwright/test";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`shield fracture, absorption and stacked motion follow the simulation (${reducedMotion})`, async ({ page }) => {
    await page.route("**/buff-reactions", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("/buff-reactions");
    await page.emulateMedia({ reducedMotion });
    const state = await page.evaluate(async () => {
      const ui = "/src/runtime/ui/";
      await import(ui + "combatHud.css");
      const { HitVignette } = await import(ui + "HitVignette.ts");
      const { GodShield } = await import(ui + "GodShield.ts");
      const { BuffVignette } = await import(ui + "BuffVignette.ts");
      const hit = new HitVignette(document.body);
      const impact = () => document.querySelector<HTMLCanvasElement>(".hud-incoming:not([hidden]) canvas")!.toDataURL();
      const show = (kind: string, charge = 0) => {
        hit.indicate(1, kind);
        hit.update(.05, -1, true, charge);
        return impact();
      };
      const presentations = new Set([show("shield", .75), show("shield", .1), show("break")]);
      const start = impact();
      hit.update(0, -1);
      const held = start === impact();
      hit.update(.18, -1);
      const animated = start !== impact();
      hit.update(.6);
      const hidden = !document.querySelector(".hud-incoming:not([hidden])");
      hit.dispose();

      const mount = document.createElement("div");
      mount.style.cssText = "position:relative;width:844px;height:390px";
      document.body.append(mount);
      const shield = new GodShield(mount, matchMedia("(prefers-reduced-motion: reduce)"));
      const field = mount.querySelector<HTMLCanvasElement>(".hud-god-shield")!;
      shield.activate();
      shield.update(1, 0, true);
      const idle = field.toDataURL();
      shield.hit(1);
      shield.update(.05, -1, true);
      const block = field.toDataURL();
      presentations.add(block);
      shield.update(0, -1, true);
      const shieldPaused = field.toDataURL() === block;
      shield.update(.18, -1, true);
      const wave = field.toDataURL() !== block;
      shield.expire();
      shield.update(.65, -1, true);
      const gone = field.hidden;
      shield.dispose();
      const removed = !field.isConnected;
      mount.remove();

      const fx = new BuffVignette(document.body);
      const motion = document.querySelector<HTMLElement>(".hud-buff-motion")!;
      const art = () => document.querySelector<HTMLCanvasElement>(".hud-buff-veins canvas")!.toDataURL();
      fx.activate("speed_boost");
      fx.activate("bullet_time");
      fx.activate("berserker");
      fx.activate("rapid_fire");
      fx.update(.25, 7);
      const stacked = !motion.hidden && +motion.style.getPropertyValue("--rush") > 0 && +motion.style.getPropertyValue("--slow") > 0;
      fx.update(.12, 7);
      const base = art();
      fx.activate("rapid_fire");
      fx.update(.25, 7);
      fx.extend();
      fx.update(.12, 7);
      const surge = art();
      fx.update(0);
      const paused = surge === art();
      const dominant = fx.dominantType;
      fx.deactivate("bullet_time");
      fx.update(.25);
      const stopped = motion.hidden;
      fx.deactivate("speed_boost");
      fx.deactivate("berserker");
      fx.deactivate("rapid_fire");
      fx.update(.11);
      const fading = fx.getDebugState().visibility;
      fx.update(.15);
      const ended = fx.getDebugState().visibility;
      fx.dispose();
      return { count: presentations.size, held, animated, hidden, blocked: idle !== block, shieldPaused, wave, gone, removed, stacked, pulse: base !== surge,
        paused, dominant, stopped, fading, ended, children: document.body.childElementCount };
    });
    const motion = reducedMotion === "no-preference";
    expect(state).toMatchObject({ count: 4, held: true, animated: motion, hidden: true, blocked: true, shieldPaused: true, wave: motion, gone: true, removed: true, stacked: motion,
      pulse: motion, paused: true, dominant: "rapid_fire", stopped: true, ended: 0, children: 0 });
    expect(state.fading).toBeCloseTo(.5);
  });
}

test("Berserker lights every extended timer while the shield stays unchanged and the ammo lock clears", async ({ page }) => {
  await page.route("**/buff-counters", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/buff-counters");
  const result = await page.evaluate(async () => {
    const ui = "/src/runtime/ui/";
    await import(ui + "combatHud.css");
    const { AmmoHud } = await import(ui + "AmmoHud.ts");
    const { BuffTextHud } = await import(ui + "BuffTextHud.ts");
    const { getGameplayTuning } = await import("/src/runtime/" + "tuning/gameplayTuning.ts");
    const hud = new BuffTextHud(document.body, getGameplayTuning("desktop-human"));
    const ammo = new AmmoHud(document.body, 30);
    const state = { mag: 30, reserve: 120, reloading: false, reloadT01: 0 };
    const timers = ["berserker", "unlimited_ammo", "god_mode", "one_tap"].map(type =>
      ({ type, persistent: false, remainingS: type === "one_tap" ? 12 : 8, durationS: 12 }));
    const shield = { type: "health_boost", persistent: true, durationS: 0, remainingS: 0 };
    const stack = [...timers, shield];
    ammo.update(state, true);
    const glyph = () => getComputedStyle(ammo.root.querySelector(".hud-cartridges")!, "::before").content;
    const lock = glyph();
    hud.update(stack, 18, .01);
    timers[1]!.remainingS += 2;
    timers[2]!.remainingS += 2;
    hud.update(stack, 18, .01, 2);
    const humanGain = document.querySelector(".hud-buff-extension")?.textContent ?? null;
    const flashes = () => [...document.querySelectorAll(".hud-buff-captions .refill")]
      .map(bar => bar.parentElement!.textContent!.split(/\d/)[0]!.trim()).sort();
    const extended = flashes();
    hud.update(stack, 18, 0);
    const paused = flashes();
    timers[2]!.remainingS = .85;
    hud.update(stack, 18, .5);
    const finished = flashes();
    const warning = document.querySelector(".hud-buff-captions .ending")?.textContent;
    ammo.update(state);
    const cleared = glyph();
    hud.dispose();
    ammo.dispose();
    return { lock, cleared, extended, paused, finished, warning, humanGain };
  });
  expect(result.lock).toContain("∞");
  expect(result.cleared).not.toContain("∞");
  expect(result.extended).toEqual(["Bottomless Mag", "God Mode"]);
  expect(result.humanGain).toBeNull();
  expect(result.paused).toEqual(result.extended);
  expect(result.finished).toEqual([]);
  expect(result.warning).toContain("God Mode");
});

test("God Mode follows the incoming bearing and leaves the center transparent through its whole cycle", async ({ page }) => {
  await page.route("**/shield-check", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/shield-check");
  const sizes = [[1440, 900], [844, 390], [390, 844]] as const;
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(async () => {
      const ui = "/src/runtime/ui/";
      const { GodShield } = await import(ui + "GodShield.ts");
      const mount = document.createElement("div");
      mount.style.cssText = "position:absolute;inset:0";
      document.body.append(mount);
      const field = new GodShield(mount, matchMedia("(prefers-reduced-motion: reduce)"));
      const canvas = mount.querySelector<HTMLCanvasElement>(".hud-god-shield")!;
      const ctx = canvas.getContext("2d")!;
      const { width: w, height: h } = canvas;
      let clear = true;
      const sample = (dt: number, yaw = 0) => {
        field.update(dt, yaw, true);
        const data = ctx.getImageData(Math.floor(w * .3), Math.floor(h * .3), Math.ceil(w * .4), Math.ceil(h * .4)).data;
        for (let i = 3; i < data.length; i += 4) if (data[i]) clear = false;
      };
      const density = (x: number, y: number) => {
        const { data } = ctx.getImageData(x * w, y * h, w * .2, h * .2);
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum += data[i]!;
        return sum;
      };
      const edges = () => [density(.4, 0), density(.8, .4), density(.4, .8), density(0, .4)];
      field.activate();
      for (let n = 0; n < 15; n++) sample(1 / 30);
      const base = edges();
      field.hit(0);
      const peaks = [];
      // A single impact stays in world space through a complete turn.
      for (let side = 0; side < 4; side++) {
        sample(side === 0 ? .06 : .005, side * Math.PI / 2);
        const energy = edges().map((v, i) => v - base[i]!);
        peaks.push(energy.indexOf(Math.max(...energy)));
      }
      for (let side = 0; side < 4; side++) field.hit(side * Math.PI / 2);
      for (let n = 0; n < 18; n++) sample(1 / 30, n * Math.PI / 36);
      field.expire();
      for (let n = 0; n < 19; n++) sample(1 / 30);
      const hidden = canvas.hidden;
      field.activate();
      sample(.12);
      const active = !canvas.hidden;
      field.clear();
      const reset = canvas.hidden;
      const pointer = getComputedStyle(canvas).pointerEvents;
      field.dispose();
      mount.remove();
      return { clear, peaks, visible: base.every(n => n > 0), hidden, active, reset, pointer };
    });
    expect(result, `${width} × ${height}`).toEqual({
      clear: true, peaks: [0, 1, 2, 3], visible: true, hidden: true, active: true, reset: true, pointer: "none",
    });
  }
});
