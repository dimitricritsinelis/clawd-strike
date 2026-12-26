import assert from "node:assert/strict";
import test from "node:test";
import { HitVignette } from "./HitVignette";

test("damage arcs track the camera, merge overlapping bearings and clear on timeout or retry", () => {
  const nodes: HTMLElement[] = [];
  Object.assign(globalThis, { document: { createElement: () => ({
    style: { setProperty() {} }, dataset: {}, setAttribute() {},
  }) } });
  const mount = document.createElement("div");
  mount.append = (...els) => nodes.push(...els as HTMLElement[]);
  const hud = new HitVignette(mount);
  const visible = () => nodes.filter(el => el.className?.includes("hud-incoming") && !el.hidden);
  hud.indicate(Math.PI / 2);
  hud.update(.05, 0);
  assert.equal(visible().length, 1);
  assert.equal(visible()[0]!.style.rotate, Math.PI / 2 + "rad");
  hud.update(0, -Math.PI / 2);
  assert.equal(visible()[0]!.style.rotate, "0rad");
  hud.indicate(-Math.PI + .02, "shield");
  hud.indicate(Math.PI - .02, "break");
  assert.equal(visible().length, 2);
  hud.update(.64);
  assert.equal(visible().length, 1);
  assert.equal(visible()[0]!.dataset.hit, "break");
  hud.clear();
  assert.equal(visible().length, 0);
});
