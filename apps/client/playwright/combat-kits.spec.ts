import { expect, test } from "@playwright/test";
import { advanceRuntime, readDocumentedAgentState, readRuntimeState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

const qa = "/?qa=1&floors=blockout&walls=blockout&ao=0&audio=0&name=Loadout";

test("nine unranked assaults rotate complete pairings on Play Again and retain the correct previous summary", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/run/")) writes.push(request.url());
  });
  await page.goto(qa + "&autostart=agent&kit=shuffle", { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page);
  const weapons: string[] = [], squads: string[] = [], pairs = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const { kit, ammo, health, lastRunSummary } = await readDocumentedAgentState(page);
    expect(ammo).toEqual({ mag: 30, reserve: 120, reloading: false });
    expect(health).toBe(100);
    if (i > 0) {
      expect(lastRunSummary.kit).toMatchObject({ weapon: weapons[i - 1], squad: squads[i - 1] });
      expect(kit.weapon).not.toEqual(weapons[i - 1]);
      expect(kit.squad).not.toEqual(squads[i - 1]);
    }
    if (i === 9) break;
    weapons.push(kit.weapon);
    squads.push(kit.squad);
    pairs.add(kit.weapon + "/" + kit.squad);
    await page.evaluate(() => window.agent_apply_action?.({ fire: true }));
    await advanceRuntime(page, 340);
    const after = await readDocumentedAgentState(page);
    expect(after.ammo.mag).toBe(30 - Math.ceil(.34 * kit.rpm / 60));
    await advanceRuntime(page, 120000);
    await expect(page.getByTestId("game-over")).toBeVisible();
    await expect(page.getByTestId("score-submission")).toHaveText("Practice run · Unranked");
    expect((await readDocumentedAgentState(page)).lastRunSummary.kit).toEqual(kit);
    await page.getByTestId("play-again").click();
    await advanceRuntime(page, 220);
  }
  expect(pairs.size).toBe(9);
  expect(new Set(weapons.slice(0, 3)).size).toBe(3);
  expect(new Set(squads.slice(0, 3)).size).toBe(3);
  expect(writes).toEqual([]);
});

test("a chosen Human practice kit outlives the wave and cannot submit or replace a ranked best", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { value: false });
    HTMLCanvasElement.prototype.requestPointerLock = async () => {};
  });
  const requests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/run/")) requests.push(request.url());
  });
  await page.goto(qa + "&autostart=human&kit=m4-british", { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page);
  const { kit } = await readDocumentedAgentState(page);
  expect(kit).toEqual({ weapon: "m4", squad: "british", rpm: 750, bodyDamage: 22, headDamage: 100, reloadS: 1.55 });
  await advanceRuntime(page, 60);
  await expect(page.locator(".hud-pairing")).toHaveText("M4A1 · British regulars");
  expect(await page.evaluate(() => window.__debug_eliminate_all_bots?.())).toBe(10);
  await advanceRuntime(page, 4600);
  expect((await readRuntimeState(page)).bots.waveNumber).toBe(2);
  expect((await readDocumentedAgentState(page)).kit).toEqual(kit);
  await expect(page.locator(".hud-pairing")).toBeHidden();
  await advanceRuntime(page, 90000);
  await expect(page.getByTestId("score-submission")).toHaveText("Practice run · Unranked");
  const bestKeys = await page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("clawd-strike:score-best:")));
  expect(bestKeys.length).toBeGreaterThan(0);
  expect(bestKeys.every(k => k.includes(":practice-kits"))).toBe(true);
  expect(requests).toEqual([]);
});

test("the feed tracks each rifle on recycled rows and preserves the precision mark", async ({ page }) => {
  await page.goto(qa + "&autostart=human&kit=smg-brazilian", { waitUntil: "domcontentloaded" });
  await waitForRuntimeReady(page);
  const { masks, precision } = await page.evaluate(async () => {
    const url = "/src/runtime/ui/KillFeed.ts";
    const { KillFeed } = await import(url);
    const root = document.createElement("div");
    document.body.append(root);
    const feed = new KillFeed(root);
    const mark = (weapon: string, headshot: boolean) => {
      feed.addKill("Lark", headshot, weapon);
      const row = root.querySelector(".hud-elimination")!;
      const icon = getComputedStyle(row, "::before").maskImage;
      feed.clear();
      return icon;
    };
    const kits = ["ak47", "m4", "smg"];
    const masks = kits.map(id => mark(id, false));
    const precision = kits.map(id => mark(id, true));
    feed.dispose();
    root.remove();
    return { masks, precision };
  });
  expect(masks).not.toContain("none");
  expect(new Set(masks).size).toBe(3);
  expect(new Set(precision).size).toBe(1);
  expect(masks).not.toContain(precision[0]);
  expect(precision[0]).not.toBe("none");
});
