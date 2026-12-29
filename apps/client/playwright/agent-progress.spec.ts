import { expect, test, type Page } from "@playwright/test";
import { advanceRuntime, gotoAgentRuntime, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

const tactic = "Back away during reloads";
const trial = { attempt: 2, role: "trial", tactic, uses: 0, best: 416 };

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
