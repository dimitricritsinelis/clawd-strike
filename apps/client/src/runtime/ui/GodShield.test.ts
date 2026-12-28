import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { GodShield } from "./GodShield";

function setup(t: TestContext) {
  const original = { document: globalThis.document, window: globalThis.window, Path2D: globalThis.Path2D };
  t.after(() => { Object.assign(globalThis, original); });
  const reduced = { matches: false };
  const contacts: number[][] = [];
  const gradient = { addColorStop() {} };
  let paints = 0;
  const ctx = {
    beginPath() {}, lineTo() {}, closePath() {}, stroke() {}, save() {}, restore() {},
    fillRect() {}, drawImage() {}, fill() {}, scale() {}, rotate() {},
    createRadialGradient: () => gradient, createLinearGradient: () => gradient,
    translate(x: number, y: number) { contacts.push([Math.round(640 + x), Math.round(360 + y)]); },
    clearRect(x: number) {
      if (x === -640) {
        paints++;
        contacts.length = 0;
      }
    },
  };
  let removed = false;
  const listeners = new Set<EventListener>();
  Object.assign(globalThis, {
    window: {
      devicePixelRatio: 1,
      addEventListener: (_: string, fn: EventListener) => listeners.add(fn),
      removeEventListener: (_: string, fn: EventListener) => listeners.delete(fn),
    },
    Path2D: class { lineTo() {} closePath() {} },
    document: { createElement: () => ({
      style: {}, setAttribute() {}, getContext: () => ctx, remove() { removed = true; },
    }) },
  });
  const mount = document.createElement("div");
  Object.assign(mount, { clientWidth: 1280, clientHeight: 720 });
  let canvas!: HTMLCanvasElement;
  mount.append = el => { canvas = el as HTMLCanvasElement; };
  const fx = new GodShield(mount, reduced as MediaQueryList);
  return { fx, canvas, reduced, contacts, paints: () => paints, disposed: () => removed && !listeners.size };
}

test("blocked rounds track world bearings, including a merged rear hit across the angle seam", t => {
  const { fx, contacts } = setup(t);
  fx.activate();
  fx.update(1, 0, true);
  fx.hit(0);
  fx.hit(Math.PI / 2);
  fx.hit(-Math.PI + .01);
  fx.hit(Math.PI);
  fx.update(.1, 0, true);
  assert.deepEqual(contacts, [[640, 13], [1203, 360], [640, 677]]);
  fx.update(0, -Math.PI / 2, true);
  assert.deepEqual(contacts, [[77, 360], [640, 13], [1203, 360]]);
  for (let i = 0; i < 10; i++) fx.hit(i * .5);
  fx.update(.1, 0, true);
  assert.equal(contacts.length, 4);
  fx.update(.6, 0, false);
  fx.update(0, 0, true);
  assert.equal(contacts.length, 0);
});

test("shield only paints submitted frames and can reactivate during the release", t => {
  const { fx, canvas, paints, disposed } = setup(t);
  fx.hit(0);
  fx.update(1, 0, true);
  assert.equal(canvas.hidden, true);
  fx.activate();
  fx.update(.12, 0, false);
  assert.equal(paints(), 0);
  fx.update(0, 0, true);
  assert.equal(canvas.hidden, false);
  fx.update(0, 0, true);
  assert.equal(paints(), 1);
  fx.expire();
  fx.update(.3, 0, true);
  assert.equal(canvas.hidden, false);
  fx.activate();
  fx.update(.7, 0, true);
  assert.equal(canvas.hidden, false);
  fx.expire();
  fx.update(.61, 0, false);
  assert.equal(canvas.hidden, true);
  fx.activate();
  fx.update(.1, 0, true);
  fx.clear();
  assert.equal(canvas.hidden, true);
  fx.dispose();
  assert.ok(disposed());
});

test("reduced motion holds still between contacts, keeps direction and skips disintegration", t => {
  const { fx, reduced, paints, contacts, canvas } = setup(t);
  reduced.matches = true;
  fx.activate();
  fx.update(.1, 0, true);
  fx.update(1, .2, true);
  assert.equal(paints(), 1);
  fx.hit(0);
  fx.update(.1, 0, true);
  fx.update(.1, 0, true);
  assert.equal(paints(), 2);
  fx.update(0, Math.PI / 2, true);
  assert.deepEqual(contacts, [[1203, 360]]);
  fx.update(.4, Math.PI / 2, true);
  assert.equal(contacts.length, 0);
  fx.expire();
  assert.equal(canvas.hidden, true);
});
