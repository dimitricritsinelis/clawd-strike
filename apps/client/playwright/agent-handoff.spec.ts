import { expect, test } from "@playwright/test";
import { PUBLIC_AGENT_COMPANION_REPO_URL, PUBLIC_AGENT_SDK_REVISION } from "../../shared/publicAgentContract";

function verifyPrompt(text: string, origin: string) {
  expect(text).toContain("Agent high score");
  expect(text).toContain("120-second assault");
  expect(text).toContain("radio caller");
  expect(text).not.toContain("Clear waves");
  const session = text.match(/--session ([a-zA-Z0-9_-]+)$/m)?.[1];
  expect(session).toBeTruthy();
  expect(text).toContain("git rev-parse HEAD matches the revision below and play.mjs exists");
  expect(text).toContain(`mkdir clawd-agent-${session} && cd clawd-agent-${session} && git clone --no-checkout ${PUBLIC_AGENT_COMPANION_REPO_URL}.git . && git checkout --detach ${PUBLIC_AGENT_SDK_REVISION}`);
  expect(text).toContain("If setup fails or play.mjs is missing, stop");
  expect(text).toContain(`${origin}/skills.md`);
  expect(text).toContain(`node play.mjs --url ${origin} --session `);
  expect(text).toContain("15 completed attempts");
  expect(text).toContain("20 minutes");
  expect(text).toContain("src/policies/visible-target.mjs");
  expect(text).toContain("run 2 tests it immediately");
  expect(text).toContain("separate --policy file");
  expect(text).toContain("timing.markTactic()");
  expect(text).toContain("Reuse the SDK window even when minimized");
  expect(text).toContain("If I close the window, stop");
  expect(text).toContain("Coach next run");
  expect(text).toContain("wait for my advice in chat");
  expect(text).toContain("without waiting for approval");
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
