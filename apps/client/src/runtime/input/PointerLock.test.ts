import assert from "node:assert/strict";
import test from "node:test";
import { PointerLockController } from "./PointerLock";

test("capture denial retains input, a click retries, and late grants cannot resume a paused game", async (t) => {
  const changes: boolean[] = [];
  let attempts = 0;
  const canvas = Object.assign(new EventTarget(), {
    requestPointerLock() {
      ++attempts;
      if (attempts === 1) return Promise.reject(new Error("Denied"));
      if (attempts === 2) throw new Error("Cooldown");
    },
  });
  const doc = Object.assign(new EventTarget(), {
    pointerLockElement: null as EventTarget | null,
    exitPointerLock() { this.pointerLockElement = null; },
  });
  const globals = globalThis as Record<string, unknown>;
  globals.document = doc;
  t.after(() => { delete globals.document; });
  const controller = new PointerLockController({
    lockEl: canvas as unknown as HTMLElement,
    onLockChange: locked => changes.push(locked),
    onMouseDelta: () => {},
  });
  controller.init();
  controller.requestLock();
  await Promise.resolve();
  doc.dispatchEvent(new Event("pointerlockerror"));
  assert.equal(controller.isLocked(), true);
  canvas.dispatchEvent(new Event("pointerdown"));
  canvas.dispatchEvent(new Event("pointerdown"));
  assert.equal(attempts, 3);
  doc.pointerLockElement = canvas;
  doc.dispatchEvent(new Event("pointerlockchange"));
  assert.deepEqual(changes, [true]);
  doc.pointerLockElement = null;
  doc.dispatchEvent(new Event("pointerlockchange"));
  assert.deepEqual(changes, [true, false]);

  controller.requestLock();
  controller.release();
  doc.pointerLockElement = canvas;
  doc.dispatchEvent(new Event("pointerlockchange"));
  assert.equal(doc.pointerLockElement, null);
  assert.deepEqual(changes, [true, false, true, false]);

  controller.dispose();
  canvas.dispatchEvent(new Event("pointerdown"));
  assert.equal(attempts, 4);
});
