import { expect, test, type Page } from "@playwright/test";
import { BUFF_TYPES } from "../src/runtime/buffs/BuffTypes";

async function openStage(page: Page, reduced = false) {
  await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
  await page.route("**/buff-edge-check", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/buff-edge-check");
}

for (const reduced of [false, true]) {
  test(`buff edges have distinct silhouettes, react to combat and respect motion settings (reduced ${reduced})`, async ({ page }) => {
    await openStage(page, reduced);
    const result = await page.evaluate(async types => {
      const ui = "/src/runtime/ui/";
      const { BuffVignette } = await import(ui + "BuffVignette.ts");
      const fx = new BuffVignette(document.body);
      const canvas = document.querySelector<HTMLCanvasElement>(".hud-buff-veins canvas")!;
      const signature = () => {
        // Compare the alpha only, so swapping colors cannot count as distinct art.
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum = Math.imul(sum, 31) + data[i]! | 0;
        return sum;
      };
      const resting = { rpm: 900, rushS: 0, shield: 1, bonusHp: 0, berserkerKills: 0, steady: 0, strafe: 0 };
      const charged = { rpm: 1200, rushS: 1, shield: .33, bonusHp: 1, berserkerKills: 3, steady: 1, strafe: 1 };
      const idle = new Set<number>();
      const changing = [], reactive = [];
      for (const type of types) {
        fx.clear();
        fx.activate(type);
        fx.update(.4, 6, false, true, resting);
        const before = signature();
        idle.add(before);
        fx.update(.08, 6, false, true, resting);
        const control = signature();
        if (before !== control) changing.push(type);
        fx.clear();
        fx.activate(type);
        fx.update(.4, 6, false, true, resting);
        fx.shot(4, true);
        fx.blast();
        fx.lock(true, true);
        fx.shock(3);
        fx.nearPass();
        fx.armorHit(false);
        fx.kill();
        fx.heal();
        fx.extend(3);
        fx.update(.08, 12, false, true, charged);
        if (signature() !== control) reactive.push(type);
      }
      fx.dispose();
      return { count: idle.size, blank: idle.has(0), changing, reactive };
    }, BUFF_TYPES);
    expect(result.count).toBe(BUFF_TYPES.length);
    expect(result.blank).toBe(false);
    expect(result.changing).toEqual(reduced ? [] : BUFF_TYPES);
    // The 360 degree shield responds on its separate canvas.
    expect(result.reactive).toEqual(reduced
      ? ["speed_boost", "rapid_fire", "unlimited_ammo", "health_boost", "vampire", "aimbot", "berserker"]
      : BUFF_TYPES.filter(type => type !== "god_mode"));
  });
}

test("every pair and a full stack keep the sightline clear, reuse both edges and restore the previous pickup", async ({ page }) => {
  await openStage(page);
  for (const [width, height] of [[1920, 1080], [844, 390], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(async types => {
      const ui = "/src/runtime/ui/";
      await import(ui + "combatHud.css");
      const { BuffVignette } = await import(ui + "BuffVignette.ts");
      const fx = new BuffVignette(document.body);
      const root = document.querySelector<HTMLElement>(".hud-buff-edges")!;
      const sides = Array.from(root.querySelectorAll<HTMLCanvasElement>(".hud-buff-veins canvas"));
      const clear = () => Array.from(root.querySelectorAll("canvas")).every(el => {
        const rect = el.getBoundingClientRect();
        return !rect.width || rect.right < .30 * innerWidth || rect.left > .70 * innerWidth;
      });
      const visible = () => sides.every(c => {
        const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
        for (let j = 3; j < data.length; j += 4) if (data[j]! > 60) return true;
        return false;
      });
      const failures = [];
      for (const [index, first] of types.entries()) {
        for (const next of types.slice(index + 1)) {
          fx.clear();
          fx.activate(first);
          fx.activate(next);
          fx.update(.45, 7);
          if (fx.dominantType !== next || !clear() || !visible()) failures.push([first, next]);
          fx.deactivate(next);
          fx.update(.25, 7);
          if (fx.dominantType !== first || !clear() || !visible()) failures.push([first, "restore"]);
        }
      }
      fx.clear();
      for (const type of types) fx.activate(type);
      for (let i = 0; i < 30; i++) {
        if (i === 9) fx.shock(4);
        if (i === 16) fx.shot(3, true);
        fx.update(1 / 30, 12, i >= 20);
        if (!clear()) failures.push(["stack", i]);
      }
      const reused = sides.length === 2 && sides.every(c => c.isConnected);
      const stack = fx.getDebugState().activeBuffCount;
      fx.clear();
      const cleared = sides.every(c => c.getBoundingClientRect().width === 0);
      fx.dispose();
      return { failures, stack, reused, cleared };
    }, BUFF_TYPES);
    expect(result, `${width} x ${height}`).toEqual({ failures: [], stack: BUFF_TYPES.length, reused: true, cleared: true });
  }
});
