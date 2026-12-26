import { expect, test } from "@playwright/test";
import { advanceRuntime, readDocumentedAgentState, readRuntimeState, waitForRuntimeReady } from "../scripts/lib/runtimePlaywright.mjs";

// QA advances only on demand. Deliver the complete press and release before
// advancing one frame, as can happen on a busy frame or a slower device.
for (const touch of [false, true]) {
  test.describe(touch ? "touch" : "mouse", () => {
    test.use(touch ? { hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (iPhone) Mobile/15E148" } : {});
    test("a quick tap between frames fires once and cannot queue another round", async ({ page }) => {
      if (!touch) await page.addInitScript(() => {
        // Exercise the fallback when the browser denies native capture.
        HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException("Denied"));
      });
      await page.goto("/?qa=1&autostart=human&name=Tap&floors=blockout&walls=blockout&ao=0", {
        waitUntil: "domcontentloaded",
      });
      await waitForRuntimeReady(page);
      const mag = async () => (await readDocumentedAgentState(page)).ammo.mag;
      const tap = async () => {
        if (touch) await page.getByText("FIRE", { exact: true }).tap();
        else await page.getByTestId("game-canvas").click();
      };
      expect(await mag()).toBe(30);
      await tap();
      await advanceRuntime(page, 17);
      expect(await mag()).toBe(29);
      await advanceRuntime(page, 17);
      await tap();
      await advanceRuntime(page, 200);
      expect(await mag()).toBe(29);
      await tap();
      await advanceRuntime(page, 200);
      expect(await mag()).toBe(28);

      if (!touch) {
        // Opening the menu before the next frame must discard a pending tap.
        await tap();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: "Paused" })).toBeVisible();
        await advanceRuntime(page, 100);
        await page.getByRole("button", { name: /Resume/ }).press("Space");
        await expect(page.getByRole("dialog", { name: "Paused" })).toBeHidden();
        // Local automation skips automatic re-lock on resume.
        await page.getByTestId("game-canvas").click({ button: "right" });
        await advanceRuntime(page, 100);
        expect(await mag()).toBe(28);
        expect((await readRuntimeState(page)).gameplay.grounded).toBe(true);
        await page.keyboard.press("r");
      } else {
        await page.getByText("R", { exact: true }).filter({ visible: true }).tap();
      }
      await advanceRuntime(page, 17);
      expect((await readDocumentedAgentState(page)).ammo.reloading).toBe(true);
      await tap();
      await advanceRuntime(page, 17);
      expect((await readDocumentedAgentState(page)).ammo).toMatchObject({ mag: 28, reloading: true });
      await advanceRuntime(page, 4000);
      expect(await mag()).toBe(30);
    });
  });
}
