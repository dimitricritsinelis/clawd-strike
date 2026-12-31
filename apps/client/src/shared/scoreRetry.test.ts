import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { waitForScoreRetry } from "./scoreRetry";

test("reconnecting cannot bypass backoff or permanently block a score retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const win = Object.assign(new EventTarget(), { navigator: { onLine: false } });
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const pending = () => getEventListeners(win, "online").length;
  const retry = waitForScoreRetry(1000);
  t.mock.timers.tick(900);
  win.dispatchEvent(new Event("online"));
  await Promise.resolve();
  assert.equal(pending(), 0);
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(pending(), 1);
  win.navigator.onLine = true;
  win.dispatchEvent(new Event("online"));
  await retry;
  assert.equal(pending(), 0);

  const normal = waitForScoreRetry(250);
  t.mock.timers.tick(250);
  await normal;
  assert.equal(pending(), 0);

  win.navigator.onLine = false;
  const stale = waitForScoreRetry(500);
  t.mock.timers.tick(500);
  await Promise.resolve();
  t.mock.timers.tick(29_999);
  assert.equal(pending(), 1);
  t.mock.timers.tick(1);
  await stale;
  assert.equal(pending(), 0);
});
