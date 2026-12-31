import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

function verifyPrompt(text: string, origin: string) {
  expect(text.split("\n")[0]).toContain("set the world Agent high score");
  expect(text).toContain("a strategy you develop yourself");
  expect(text).toContain("only public observations and controls");
  expect(text).toContain("predict what might fix it and test one change");
  expect(text).toContain("strongest eligible total and sprint policies separately");
  expect(text).toContain("episodes.jsonl and strategies.jsonl");
  expect(text).toContain("After your first experiment and every few runs");
  expect(text).toContain("Separate training scores from verified results");
  expect(text).toContain("wait for my advice in chat");
  expect(text).toContain("--model");
  expect(text).toContain("&model=");
  expect(text).toContain("two-minute assaults");
  const session = text.match(/--session ([a-zA-Z0-9_-]+) --policy/)?.[1];
  expect(session).toBeTruthy();
  const hash = createHash("sha256").update(readFileSync("public/agent.mjs")).digest("hex");
  expect(text).toContain(hash);
  expect(text).toContain(`${origin}/agent.mjs`);
  expect(text).toContain(`${origin}/skills.md`);
  const command = text.split("\n").find(line => line.startsWith("node "));
  expect(command).toBe(`node agent-${hash.slice(0, 12)}.mjs --url ${origin} --session ${session} --policy policy-${session}.mjs`);
  const link = text.split("\n").find(line => line.startsWith(origin + "/?autostart=agent"))!;
  const launch = new URL(link);
  expect(launch.searchParams.get("pilot")).toBe("1");
  expect(launch.searchParams.get("name")).toBeTruthy();
  expect([...launch.searchParams.keys()].sort()).toEqual(["autostart", "name", "pilot"]);
  expect(text).not.toContain("git clone");
  expect(text).toContain("15 completed attempts");
  expect(text).toContain("20 minutes");
  expect(text).toContain("local training");
  expect(text).toContain("--continuous");
  expect(text).toContain("Only enter if I explicitly ask. Use --ranked");
  expect(text).toContain("append &ranked=1");
  expect(text).toContain("Only claim a leaderboard score after verification");
  expect(launch.searchParams.has("ranked")).toBe(false);
  expect(text).toContain("Write your own policy with a short tactic label and a decide function");
  expect(text).toContain(`Save it as policy-${session}.mjs`);
  expect(text).toContain("checks every 20 seconds during the first demo");
  expect(text).toContain("An interrupted demo costs no attempt");
  expect(text).toContain("Later edits take effect on the next run");
  expect(text.replaceAll(origin, "")).not.toMatch(/yaw|pitch|FOV|visibleTargets|\baim|calibrat|headshot|Math\.|aggression|precision|example/i);
  expect(text).toContain("background terminal");
  expect(text).toContain("one visible game window so I can watch and coach");
  expect(text).toContain("Use --headless only if I explicitly ask");
  expect(text).toContain("With no desktop display the launcher can play without a window");
  expect(text).toContain("tell me where to find the Clawd Strike window");
  expect(text).toContain("Keep playing if I move, resize or minimize it");
  expect(text).toContain("offer the browser fallback");
  expect(text).toContain("--resume");
  expect(text).toContain("--pause");
  expect(text).toContain("--stop");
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
  await expect(copy).toHaveAccessibleDescription("Paste the prompt into your coding agent and see if it can beat today’s high score.");
  for (const viewport of [{ width: 640, height: 400 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Watch demo" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Ranked run" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Agent guide" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("play")).toBeHidden();
    await expect(page.locator(".lobby-actions > :visible")).toHaveText(["Back", "Agent guide"]);
    await expect(page.locator("#lobby-back")).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press("Enter");
  await expect(page.locator("#agent-help")).toHaveText("Prompt copied. Paste it into your coding agent to get started.");
  const first = await page.evaluate(() => navigator.clipboard.readText());
  const firstTemplate = verifyPrompt(first, new URL(page.url()).origin);
  // The policy interface belongs in the technical reference linked from the prompt.
  const reference = await page.request.get("/skills.md");
  expect(reference.ok()).toBe(true);
  const contract = await reference.text();
  expect(contract).toContain("decide(observation, baseline, timing)");
  expect(contract).toContain("perception.view");
  expect(contract).toContain("best-total.mjs");
  expect(contract).toContain("best-sprint.mjs");
  await expect(page.getByTestId("agent-name")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("agent-mode")).toBeFocused();
  await page.getByTestId("agent-mode").click();
  await expect(page.locator("#agent-help")).not.toHaveText("Prompt copied. Paste it into your coding agent to get started.");
  await copy.click();
  await expect(page.locator("#agent-help")).toHaveText("Prompt copied. Paste it into your coding agent to get started.");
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
    await expect(page.locator("#agent-help")).not.toHaveText("Prompt copied. Paste it into your coding agent to get started.");
    await page.locator("#info-btn").click();
    await page.getByTestId("play").click();
    await expect(page.getByTestId("agent-name")).toBeFocused();
  });
}

test("Agent guide opens a readable player page and leaves the lobby ready", async ({ page }) => {
  await page.goto("/?mode=agent&qa=1", { waitUntil: "domcontentloaded" });
  const [guide] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("link", { name: "Agent guide" }).click(),
  ]);
  await expect(guide.getByRole("heading", { level: 1 })).toHaveText("Agent guide");
  const content = guide.locator("main");
  for (const label of ["Copy agent prompt", "Watch demo", "2,500 points", "Coach next run", "Rank next run"]) {
    await expect(content).toContainText(label);
  }
  await expect(content).not.toContainText(/--ranked|agent_apply_action|data-testid/);
  for (const width of [1440, 320]) {
    await guide.setViewportSize({ width, height: 800 });
    expect(await guide.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await expect(guide.getByRole("link", { name: /Back to Agent Mode/ })).toHaveAttribute("href", "/?mode=agent");
  await guide.close();
  await expect(page.locator("#copy-agent-prompt")).toBeVisible();
  await expect(page.locator("#agent-board")).toBeVisible();
});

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

test("daily standings keep the leader pinned and the model paired with its score", async ({ page }) => {
  const top = Array.from({ length: 10 }, (_, i) => ({
    tag: String(i), name: "Pilot" + (i + 1), score: 5000 - i,
    model: i === 1 ? undefined : "Model " + (i + 1),
  }));
  await page.route("**/api/agent", route => route.fulfill({ json: { top } }));
  await page.goto("/?mode=agent&qa=1", { waitUntil: "domcontentloaded" });
  const leader = page.locator("#agent-leader");
  const list = page.locator("#agent-standings");
  const next = page.getByRole("button", { name: "Next agent" });
  const previous = page.getByRole("button", { name: "Previous agent" });
  const range = page.locator("#agent-range");
  await expect(leader.locator(".record-crown")).toBeVisible();
  await expect(leader.locator("td")).toHaveText(["", "Pilot1", "Model 1", "5,000"]);
  await expect(list.locator("tr").first().locator("td")).toHaveText(["2", "Pilot2", "Unknown", "4,999"]);
  await expect(list.locator("tr").last().locator("td")).toHaveText(["10", "Pilot10", "Model 10", "4,991"]);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 640, height: 400 }]) {
    await page.setViewportSize(viewport);
    await expect(range).toHaveText("2–5 of 10");
    await expect(previous).toBeDisabled();
    await expect(leader).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#lobby-back")).toBeInViewport({ ratio: 1 });
    const original = await leader.boundingBox();
    await next.click();
    await expect(range).toHaveText("3–6 of 10");
    await list.press("End");
    await expect(next).toBeDisabled();
    await expect(range).toHaveText("7–10 of 10");
    await expect(list.locator("tr").last()).toBeInViewport({ ratio: 1 });
    expect(await leader.boundingBox()).toEqual(original);
    await previous.click();
    await expect(range).toHaveText("6–9 of 10");
    await list.hover();
    await page.mouse.wheel(0, -500);
    await expect(range).toHaveText("2–5 of 10");
    await expect(list.locator("tr").first()).toBeInViewport({ ratio: 1 });
    expect(await leader.boundingBox()).toEqual(original);
  }
  await page.locator("#lobby-back").click();
  top.length = 0;
  await page.getByTestId("agent-mode").click();
  await expect(page.locator("#agent-board-status")).toHaveText("No ranked runs yet");
  await expect(leader).toBeHidden();
  await expect(next).toBeHidden();
  await expect(page.locator("#copy-agent-prompt")).toBeFocused();
});
