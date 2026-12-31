import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AgentHighlights } from "./highlights";

// Simulate the canvas copies by tagging each source frame with its simulation
// tick. Reading a cell overwritten during a long run gives the wrong replay.
class ElementStub extends EventTarget {
  children: (ElementStub | string)[] = [];
  style = { transform: "" };
  textContent = "";
  isConnected = true;
  append(...items: (ElementStub | string)[]) { this.children.push(...items); }
  remove() { this.isConnected = false; }
  setAttribute() {}
  get text(): string {
    return this.textContent + this.children.map(item => typeof item === "string" ? item : item.text).join(" ");
  }
}

function setup(t: TestContext) {
  const motion = Object.assign(new EventTarget(), { matches: false });
  const callbacks = new Map<number, FrameRequestCallback>();
  let id = 0;
  const options = { unavailable: false, throwOnDraw: false, copyMs: 0 };
  let nowMs = 0;
  t.mock.method(performance, "now", () => nowMs);
  class Canvas extends ElementStub {
    width = 1920;
    height = 1200;
    tick = -1;
    readonly cells = new Map<string, number>();
    readonly draws: number[] = [];
    crop: number[] = [];
    getContext() {
      if (options.unavailable) return null;
      return {
        canvas: this,
        drawImage: (input: Canvas, sx: number, sy: number, w: number, h: number, dx: number, dy: number) => {
          if (options.throwOnDraw) throw Error("Context unavailable");
          nowMs += options.copyMs;
          const tick = input === source ? input.tick : input.cells.get(sx + "," + sy)!;
          this.cells.set(dx + "," + dy, tick);
          this.draws.push(tick);
          this.crop = [sx, sy, w, h];
        },
      };
    }
  }
  const source = new Canvas();
  const canvases: Canvas[] = [];
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: (tag: string) => {
      if (tag !== "canvas") return new ElementStub();
      const canvas = new Canvas();
      canvases.push(canvas);
      return canvas;
    },
  });
  const restore = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    document: doc,
    window: {
      matchMedia: () => motion,
      requestAnimationFrame: (f: FrameRequestCallback) => { callbacks.set(++id, f); return id; },
      cancelAnimationFrame: (ticket: number) => callbacks.delete(ticket),
    },
  });
  t.after(() => { Object.assign(globalThis, restore); });
  const replay = new AgentHighlights(false);
  const host = new ElementStub();
  const play = () => replay.play(host as unknown as HTMLElement);
  const sample = (tick: number, kills = 0, overtime = 0, hp = 100, score = 0, world?: number, best?: number) => {
    source.tick = tick;
    replay.capture(source as unknown as HTMLCanvasElement, tick / 60, kills, overtime, hp, score, world, best);
  };
  const finish = () => {
    const first = performance.now();
    for (let ms = 0; ms <= 3000 && callbacks.size; ms += 16) {
      for (const [ticket, callback] of [...callbacks]) {
        callbacks.delete(ticket);
        callback(first + ms);
      }
    }
    assert.equal(callbacks.size, 0, "one playback must stop on its own");
  };
  return { replay, sample, play, finish, source, host, canvases, doc, motion, callbacks, options };
}

test("the world crossing outranks a tie, a PB, overtime and a later burst through repeated ring wraps", t => {
  const { replay, sample, play, finish, canvases, host } = setup(t);
  for (let tick = 0; tick <= 1800; tick++) {
    const score = tick < 120 ? 50 : tick < 240 ? 101 : tick < 300 ? 150 : 175;
    sample(tick, tick < 720 ? 0 : 10, tick < 600 ? 0 : 1, 15, score, 150, 100);
  }
  assert.equal(canvases.length, 1);
  const atlas = canvases[0]!;
  assert.equal(atlas.draws.length, 361);
  assert.ok(atlas.width * atlas.height * 4 < 9 * 1024 * 1024);
  assert.ok(atlas.cells.size <= 48);
  assert.deepEqual(atlas.crop, [0, 60, 1920, 1080]);
  assert.equal(play(), true);
  assert.match(host.text, /Replay World score passed · 0:05/);
  assert.equal(play(), false);
  finish();
  assert.deepEqual(canvases[1]!.draws, Array.from({ length: 28 }, (_, i) => 210 + i * 5));
  assert.equal(atlas.width, 0);
  assert.equal(canvases[1]!.width, 288);
  replay.dispose();
  assert.equal(canvases[1]!.width, 0);
});

test("a personal crossing between samples survives a later multi-kill without asserting verification", t => {
  const { sample, play, finish, host, canvases } = setup(t);
  for (let i = 0; i < 260; ++i) sample(i, i < 120 ? 0 : 5, 0, 100, i <= 61 ? 50 : 51, 500, 50);
  assert.equal(play(), true);
  finish();
  assert.match(host.text, /Personal best passed · 0:01/);
  assert.ok(canvases[1]!.draws.includes(62));
});

test("a lead taken one tick after a normal capture keeps the closing frame", t => {
  const { sample, play, finish, host, canvases } = setup(t);
  for (let i = 0; i <= 120; i++) sample(i, 3, 0, 95, 200, 200, 250);
  sample(121, 4, 0, 95, 205, 200, 250);
  assert.equal(play(), true);
  finish();
  assert.match(host.text, /World score passed/);
  assert.equal(canvases[1]!.draws.at(-1), 121);
});

test("the strongest burst, overtime transition and a quiet finish get accurate captions", t => {
  const { replay, sample, play, host, canvases, callbacks } = setup(t);
  for (let i = 0; i <= 400; i += 5) sample(i, i < 120 ? 0 : i < 140 ? 1 : i < 320 ? 3 : 4);
  assert.equal(play(), true);
  assert.match(host.text, /3 kills · 0:02/);
  assert.equal(callbacks.size, 1);
  replay.clear();
  assert.equal(callbacks.size, 0);
  assert.ok(canvases.every(c => c.width === 0));
  assert.equal((host.children[0] as ElementStub).isConnected, false);
  for (let i = 7080; i <= 7260; i += 5) sample(i, i < 7150 ? 0 : 4, i < 7200 ? 0 : 1);
  assert.equal(play(), true);
  assert.match(host.text, /Overtime 1 · 2:00/);
  replay.clear();
  for (let i = 0; i <= 150; i += 5) sample(i);
  assert.equal(play(), true);
  assert.match(host.text, /Final moments · 0:02/);
  replay.dispose();
});

test("headless, hidden, reduced-motion, zero-size and stopped sessions do no capture work", t => {
  const { replay, source, sample, play, canvases, callbacks, doc, motion } = setup(t);
  const quiet = new AgentHighlights(true);
  quiet.capture(source as unknown as HTMLCanvasElement, 1, 0, 0, 100);
  quiet.dispose();
  doc.hidden = true;
  sample(0);
  doc.hidden = false;
  motion.matches = true;
  sample(5);
  motion.matches = false;
  source.width = 0;
  sample(10);
  source.width = 1920;
  assert.equal(canvases.length, 0);
  for (let i = 15; i < 60; i += 5) sample(i);
  assert.equal(play(), true);
  motion.matches = true;
  motion.dispatchEvent(new Event("change"));
  assert.equal(callbacks.size, 0);
  assert.ok(canvases.every(c => c.width === 0));
  motion.matches = false;
  sample(70);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(canvases[2]!.width, 0);
  replay.dispose();
  doc.hidden = false;
  sample(75);
  assert.equal(canvases.length, 3);
  assert.equal(play(), false);
});

test("context failures disable the recording without throwing or retrying until reset", t => {
  const { replay, sample, play, canvases, callbacks, options } = setup(t);
  options.unavailable = true;
  for (let i = 0; i < 90; i++) sample(i);
  assert.equal(canvases.length, 1);
  assert.equal(play(), false);
  options.unavailable = false;
  replay.clear();
  options.throwOnDraw = true;
  sample(100);
  sample(110);
  assert.equal(canvases.length, 2);
  assert.equal(canvases[1]!.width, 0);
  replay.clear();
  options.throwOnDraw = false;
  for (let i = 0; i <= 60; ++i) sample(i);
  assert.equal(play(), true);
  canvases[2]!.dispatchEvent(new Event("contextlost"));
  assert.equal(callbacks.size, 0);
  assert.equal(canvases[2]!.width, 0);
  assert.equal(canvases[3]!.width, 0);
  replay.dispose();
});

test("slow canvas copies lower capture rate and sustained stalls abandon the clip", t => {
  const { sample, play, canvases, replay, options } = setup(t);
  options.copyMs = 6;
  for (let i = 0; i < 180; ++i) sample(i);
  const atlas = canvases[0]!;
  assert.ok(atlas.draws.length < 25, "copied too often for a slow device");
  assert.ok(atlas.draws.length >= 18);
  options.copyMs = 18;
  for (let i = 180; i < 300; ++i) sample(i);
  assert.equal(atlas.width, 0);
  assert.equal(play(), false);
  assert.equal(canvases.length, 1);
  replay.dispose();
});
