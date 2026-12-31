import { expect, test, type Page } from "@playwright/test";
import { getGameplayProfileIdentity, type GameplayProfileId } from "../../shared/gameplayProfile";
import { createSharedChampion } from "../../shared/highScore";

function champion(profile: GameplayProfileId, holderName: string, score: number) {
  return createSharedChampion({
    identity: getGameplayProfileIdentity(profile),
    controlMode: profile === "desktop-agent" ? "agent" : "human",
    holderName, score, updatedAt: "2026-03-07T12:00:00Z",
  });
}

async function expectRecord(page: Page, label: string, name: string, score: string) {
  const record = page.locator("#lobby-record");
  await expect(record).toBeVisible();
  await expect(record).toContainText(label, { ignoreCase: true });
  await expect(record).toContainText("Score to beat", { ignoreCase: true });
  await expect(record.locator(".record-name")).toHaveText(name);
  await expect(record.locator(".record-score")).toContainText(score);
}

async function expectEntryAlignment(page: Page) {
  const input = page.locator("#player-name-input");
  const back = page.locator("#lobby-back");
  const enter = page.locator("#enter-game-btn");
  await expect(input).toBeEditable();
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(enter).toBeInViewport({ ratio: 1 });
  const field = (await input.boundingBox())!;
  const secondary = (await back.boundingBox())!;
  const primary = (await enter.boundingBox())!;
  await expect(enter.locator(".midnight-frame")).toBeVisible();
  await expect(back.locator("svg")).toBeVisible();
  expect(primary.height).toBeGreaterThanOrEqual(44);
  expect(secondary.height).toBeGreaterThanOrEqual(44);
  expect(primary.y).toBeGreaterThanOrEqual(field.y + field.height);
  if (await page.evaluate(() => matchMedia("(orientation: landscape) and (max-height: 540px)").matches)) {
    expect(secondary.x + secondary.width).toBeLessThan(primary.x);
    expect(Math.abs(secondary.y - primary.y)).toBeLessThan(2);
  } else {
    expect(secondary.y).toBeGreaterThanOrEqual(primary.y + primary.height);
    for (const box of [primary, secondary]) {
      expect(Math.abs(box.x + box.width / 2 - (field.x + field.width / 2))).toBeLessThan(2);
    }
  }
}

// These checks exercise just the lobby. QA mode keeps scene preparation out of the timing.
test("a late Agent record cannot replace the desktop champion after Back", async ({ page }) => {
  const human = champion("desktop-human", "Viper", 2480);
  const agent = champion("desktop-agent", "Atlas", 1965);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  await page.route("**/api/high-score*", async route => {
    const id = new URL(route.request().url()).searchParams.get("profileId");
    requests.push(String(id));

    await route.fulfill({ json: { champion: id === agent.profileId ? agent : human } });
  });
  await page.route("**/api/agent", async route => {
    requests.push("agent");
    await gate;
    await route.fulfill({ json: { top: [{ name: "Rook", score: 80495, tag: "12345678" }] } });
  });
  await page.goto("/?qa=1", { waitUntil: "domcontentloaded" });
  await expectRecord(page, "Desktop champion", "Viper", "2,480");
  const agentButton = page.getByTestId("agent-mode");
  const back = page.locator("#lobby-back");
  try {
    await agentButton.click();
    await expect.poll(() => requests).toEqual(["desktop-human", "agent"]);
    await expect(page.locator("#agent-board")).toBeVisible();
    await expect(page.locator("#lobby-record")).toBeHidden();
    await expect(page.locator("#lobby-record")).not.toContainText("Viper");
    await back.click();
    await expect(page.locator("#agent-board")).toBeHidden();
    await expectRecord(page, "Desktop champion", "Viper", "2,480");
    const response = page.waitForResponse(res => {
      const url = new URL(res.url());
      return url.pathname === "/api/agent";
    });
    release();
    await (await response).finished();
  } finally {
    release();
  }
  await page.locator("#single-player-btn").click();
  await expect(page.locator("#player-name-input")).toBeVisible();
  await expectRecord(page, "Desktop champion", "Viper", "2,480");
  await back.click();
  await agentButton.click();
  await expect(page.locator("#agent-board h2")).toHaveText("Daily Top 10");
  const leader = page.locator("#agent-leader");
  await expect(leader).toBeVisible();
  await expect(leader).toContainText("Rook");
  await expect(leader).toContainText("80,495");
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();
  await expect(page.locator("#player-name-input")).toBeVisible();
  await expectRecord(page, "Practice archive", "Atlas", "1,965");
  await expectEntryAlignment(page);
  expect(requests).toEqual(["desktop-human", "agent", "agent", "desktop-agent"]);
});

test("a champion from an earlier tuning revision of the same scoring rules still sets the lobby target", async ({ page }) => {
  const identity = getGameplayProfileIdentity("desktop-human");
  const incumbent = createSharedChampion({
    identity: { ...identity, tuningRevision: "desktop-human-baseline-000000000001-r12" },
    controlMode: "human", holderName: "bosy", score: 1020, updatedAt: "2026-12-24T05:44:43.873Z",
  });
  await page.route("**/api/high-score*", route => route.fulfill({ json: { champion: incumbent } }));
  await page.goto("/?qa=1", { waitUntil: "domcontentloaded" });
  await expectRecord(page, "Desktop champion", "bosy", "1,020");
  await page.locator("#single-player-btn").click();
  await expect(page.locator("#record-target")).toContainText("1,021");
  const state = await page.evaluate(() => JSON.parse(window.agent_observe!()));
  expect(state.profile).toEqual(identity);
  expect(state.sharedChampion).toEqual(incumbent);
});

test("an unclaimed board is distinct from an unavailable board and both leave menu controls usable", async ({ page }) => {
  await page.route("**/api/high-score*", route => {
    const id = new URL(route.request().url()).searchParams.get("profileId");
    return id === "desktop-agent" ? route.abort() : route.fulfill({ json: { champion: null } });
  });
  await page.goto("/?qa=1", { waitUntil: "domcontentloaded" });
  await page.route("**/api/agent", route => route.abort());
  const record = page.locator("#lobby-record");
  await expectRecord(page, "Desktop champion", "Unclaimed", "0");
  await expect(record.locator(".record-score")).toHaveText("0");
  await expect(record.locator(".record-crown")).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(window.agent_observe!()).sharedChampion)).toBeNull();
  await page.locator("#single-player-btn").click();
  await expectEntryAlignment(page);
  await expect(page.locator("#record-target")).toBeHidden();
  await page.locator("#lobby-back").click();
  await page.locator("#info-btn").click();
  await expect(page.locator("#info-screen")).toBeVisible();
  await page.locator("#info-close").click();
  await expect(page.locator("#info-screen")).toBeHidden();
  await page.getByTestId("agent-mode").click();
  await expect(page.locator("#agent-board")).toContainText("Leaderboard unavailable");
  await expect(page.locator("#agent-board")).not.toContainText("Unclaimed");
  await expect(record).toBeHidden();
  await expect(record).not.toContainText("Unclaimed");
  await expect(record.locator(".record-pair")).toBeHidden();
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();
  await expect(page.locator("#player-name-input")).toBeEditable();
  await expect(record).toContainText(/record unavailable/i);
});

test.describe("mobile lobby", () => {
  test.use({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
  });

  test("a full-length name and six-digit mobile record remain readable in both orientations", async ({ page }) => {
    const name = "W".repeat(15);
    const mobile = champion("mobile-human", name, 123456);
    await page.route("**/api/high-score*", route => route.fulfill({ json: { champion: mobile } }));
    await page.goto("/?qa=1", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("agent-mode")).toBeHidden();
    await expect(page.locator("#copy-agent-prompt")).toBeHidden();
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      await expectRecord(page, "Mobile champion", name, "123,456");
      await expect.poll(() => page.locator("#lobby-record").evaluate(record => {
        const textBox = (selector: string) => {
          const range = document.createRange();
          range.selectNodeContents(record.querySelector(selector)!);
          return range.getBoundingClientRect();
        };
        const holder = textBox(".record-name");
        const score = textBox(".record-score");
        const fits = [holder, score].every(rect => rect.width > 0 && rect.height > 0
          && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight);
        return fits && (holder.right <= score.left || holder.bottom <= score.top);
      })).toBe(true);
    }
    await page.locator("#single-player-btn").tap();
    await expectEntryAlignment(page);
    await expectRecord(page, "Mobile champion", name, "123,456");
    await page.setViewportSize({ width: 390, height: 844 });
    await expectEntryAlignment(page);
  });
});

test("secondary artwork stays off the launch path and Info preserves the current form", async ({ page }) => {
  const paths: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith("/loading-screen/assets/")) paths.push(path);
  });
  await page.route("**/api/high-score*", route => route.fulfill({ json: {
    champion: champion("desktop-human", "Viper", 2480),
  } }));
  await page.goto("/?qa=1&audio=0", { waitUntil: "domcontentloaded" });
  await expectRecord(page, "Desktop champion", "Viper", "2,480");
  const logo = page.locator(".logo-wrap");
  const original = await logo.boundingBox();
  const form = page.locator("#player-name-input");
  const back = page.locator("#lobby-back");
  await page.getByRole("button", { name: "Human", exact: true }).click();
  await expect(form).toBeEditable();
  await expect(page.locator("#record-target")).toContainText("2,481");
  await form.fill("Runner");
  await expect(page.locator("#launch-status")).toBeHidden();
  expect(await logo.boundingBox()).toEqual(original);
  expect(paths.filter(p => p.includes("loading-bg-"))).toHaveLength(1);
  expect(paths.filter(p => p.includes("nameplate-callsign"))).toHaveLength(1);
  expect(paths.filter(p => /info-screen-|button-skill-md|button-enter-agent-mode|\.(ogg|mp3)$/.test(p))).toEqual([]);

  await page.locator("#info-btn").click();
  await expect(page.locator("#info-title")).toBeVisible();
  await expect(page.locator("#info-close")).toBeFocused();
  await expect(page.locator("#credits-link")).toHaveAttribute("href", /.+/);
  await expect(page.locator("#start")).toHaveAttribute("data-info-ready", "true");
  await page.keyboard.press("Escape");
  await expect(form).toBeFocused();
  await expect(form).toHaveValue("Runner");
  await back.click();

  await page.getByTestId("agent-mode").click();
  await expect(page.locator("#copy-agent-prompt")).toBeFocused();
  await expect(page.locator("#agent-guide-btn")).toHaveAttribute("href", "/agent-guide.html");
  await expect(page.getByTestId("play")).toBeHidden();
  await page.locator("#info-btn").click();
  await page.getByTestId("play").click();
  await expect(page.locator("#info-screen")).toBeHidden();
  await expect(form).toHaveValue("");
  await form.fill("Bot");
  await back.click();
  await expect(page.locator("#copy-agent-prompt")).toBeFocused();
  await back.click();
  await expect(page.getByTestId("agent-mode")).toBeFocused();
  await page.locator("#single-player-btn").click();
  await expect(form).toHaveValue("Runner");
  expect(paths.filter(p => p.includes("nameplate-callsign"))).toHaveLength(1);
  expect(paths.filter(p => /button-skill-md|button-enter-agent-mode/.test(p))).toEqual([]);
});

test("slow optional art does not delay instructions or Agent controls", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/(info-screen|loading-button-(skill-md|enter-agent-mode))-.*\.(webp|avif)$/, async route => {
    await gate;
    await route.continue();
  });
  await page.goto("/?qa=1", { waitUntil: "domcontentloaded" });
  try {
    await page.locator("#info-btn").click();
    await expect(page.locator("#info-title")).toBeVisible();
    await expect(page.locator("#start")).toHaveAttribute("data-info-ready", "false");
    await page.locator("#info-close").click();
    await page.getByTestId("agent-mode").click();
    await expect(page.locator("#agent-guide-btn")).toBeVisible();
    await page.locator("#info-btn").click();
    await expect(page.getByTestId("play")).toBeVisible();
    await page.getByTestId("play").click();
    await expect(page.getByTestId("agent-name")).toBeFocused();
  } finally {
    release();
  }
  await expect(page.locator("#start")).toHaveAttribute("data-info-ready", "true");
  await page.locator("#lobby-back").click();
  await expect(page.locator("#copy-agent-prompt")).toBeFocused();
  await expect(page.locator("#copy-agent-prompt")).toBeEnabled();
  await expect(page.locator("#agent-guide-btn")).toBeVisible();
});
