import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

function verifyPrompt(text: string, origin: string) {
  expect(text).toContain("Agent high score");
  expect(text).toContain("two-minute assaults");
  const session = text.match(/--session ([a-zA-Z0-9_-]+) --policy/)?.[1];
  expect(session).toBeTruthy();
  const hash = createHash("sha256").update(readFileSync("public/agent.mjs")).digest("hex");
  expect(text).toContain(hash);
  expect(text).toContain(`${origin}/agent.mjs`);
  expect(text).toContain(`${origin}/skills.md`);
  expect(text).toContain(`node agent-${hash.slice(0, 12)}.mjs --url ${origin} --session ${session} --policy policy-${session}.mjs`);
  const link = text.split("\n").find(line => line.startsWith(origin + "/?autostart=agent"))!;
  const launch = new URL(link);
  expect(launch.searchParams.get("pilot")).toBe("1");
  expect(launch.searchParams.get("name")).toBeTruthy();
  expect([...launch.searchParams.keys()].sort()).toEqual([
    "aggression", "autostart", "evasion", "loot", "name", "pilot", "precision", "turnRate",
  ]);
  expect(text).not.toContain("git clone");
  expect(text).toContain("15 completed attempts");
  expect(text).toContain("20 minutes");
  expect(text).toContain("decide(observation, baseline, timing)");
  expect(text).toContain("Save it before the next run");
  expect(text).toContain("background");
  expect(text).toContain("--resume");
  expect(text).toContain("close the window");
  expect(text).toContain("Keep learning between runs");
  expect(text).not.toMatch(/qa=|PrivateQuery|PrivateFragment/);
  return text.replaceAll(session!, "SESSION");
}

test("Agent Mode hands a complete, deployment-specific task to a coding agent without launching the game", async ({ page }) => {
  // Keep the test independent of system permissions and the user's clipboard.
  await page.addInitScript(() => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text: string) => { copied = text; },
      readText: async () => copied,
    } });
  });
  await page.goto("/?qa=1&note=PrivateQuery#PrivateFragment", { waitUntil: "domcontentloaded" });
  await page.getByTestId("agent-mode").click();
  const copy = page.getByRole("button", { name: "Copy agent prompt" });
  await expect(copy).toBeFocused();
  await expect(copy).toHaveAccessibleDescription(/Codex or Claude Code/);
  for (const viewport of [{ width: 640, height: 400 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Watch starter" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("link", { name: "Read guide" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("play")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#lobby-back")).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press("Enter");
  await expect(page.locator("#agent-help")).toContainText("Copied");
  const first = await page.evaluate(() => navigator.clipboard.readText());
  const firstTemplate = verifyPrompt(first, new URL(page.url()).origin);
  await expect(page.getByTestId("agent-name")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("agent-mode")).toBeFocused();
  await page.getByTestId("agent-mode").click();
  await expect(page.locator("#agent-help")).not.toContainText("Copied");
  await copy.click();
  await expect(page.locator("#agent-help")).toContainText("Copied");
  const second = await page.evaluate(() => navigator.clipboard.readText());
  expect(second).not.toEqual(first);
  expect(verifyPrompt(second, new URL(page.url()).origin)).toEqual(firstTemplate);
});

for (const reason of ["missing", "denied"]) {
  test(`a ${reason} clipboard opens a fully selected prompt and preserves manual play`, async ({ page }) => {
    await page.addInitScript(reason => {
      Object.defineProperty(navigator, "clipboard", { value: reason === "missing" ? undefined : {
        writeText: async () => { throw new DOMException("Blocked", "NotAllowedError"); },
      } });
    }, reason);
    await page.goto("/?qa=1&note=PrivateQuery#PrivateFragment", { waitUntil: "domcontentloaded" });
    await page.getByTestId("agent-mode").click();
    const copy = page.getByRole("button", { name: "Copy agent prompt" });
    await copy.click();
    const dialog = page.getByRole("dialog");
    const field = dialog.getByRole("textbox", { name: "Agent prompt" });
    await expect(field).toBeFocused();
    await expect(field).not.toBeEditable();
    const prompt = await field.inputValue();
    verifyPrompt(prompt, new URL(page.url()).origin);
    expect(await field.evaluate((element: HTMLTextAreaElement) =>
      element.value.slice(element.selectionStart, element.selectionEnd))).toEqual(prompt);
    if (reason === "missing") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await expect(copy).toBeFocused();
    await expect(page.locator("#agent-help")).not.toContainText("Copied");
    await page.getByTestId("play").click();
    await expect(page.getByTestId("agent-name")).toBeFocused();
  });
}

test("Agent help describes the timed assault and the Human menu retains wave instructions", async ({ page }) => {
  await page.goto("/?qa=1", { waitUntil:"domcontentloaded" });
  await page.getByTestId("agent-mode").click();
  await page.locator("#info-btn").click();
  await expect(page.getByText(/Score as much as you can in two minutes/)).toBeVisible();
  await expect(page.getByText(/Eliminate the gold/)).toBeVisible();
  await expect(page.getByText(/Clear waves of enemies/)).toBeHidden();
  await page.locator("#info-close").click();
  await page.locator("#lobby-back").click();
  await page.locator("#info-btn").click();
  await expect(page.getByText(/Clear waves of enemies/)).toBeVisible();
  await expect(page.getByText(/Eliminate the gold/)).toBeHidden();
});
