import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: process.env.CI ? "chromium" : "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400) errors.push(new URL(response.url()).pathname);
  });
  const origin = "https://clawd-strike-museum.vercel.app";
  const response = await page.goto(origin + "/#2", { waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200);
  assert.equal(new URL(page.url()).origin, origin);
  await page.locator("#timeline .era").nth(5).waitFor();
  for (const era of [2, 3]) {
    if (era === 3) await page.locator("#timeline .era").nth(2).click();
    await page.waitForFunction(id => {
      const viewer = document.querySelector("#worlds .pane.ready iframe")?.contentWindow.museum;
      return viewer?.era === id && viewer.stats().draws > 0;
    }, era, { timeout: 95_000 });
  }
  assert.deepEqual(errors, []);
  console.log("Museum rendered two exhibits and switched eras");
} finally {
  await browser.close();
}
