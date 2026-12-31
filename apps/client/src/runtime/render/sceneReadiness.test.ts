import test from "node:test";
import assert from "node:assert/strict";
import { BoxGeometry, DefaultLoadingManager, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Texture, type WebGLRenderer } from "three";
import {
  collectSceneTextures, prepareModelTextures, uploadTexturesInBatches, verifyFirstDraw, waitForPendingAssetLoads,
} from "./sceneReadiness";

test("an idle scene hands off immediately and a single pending image still holds the gate", async t => {
  const manager = DefaultLoadingManager;
  const original = manager.onLoad;
  const previous = manager.onLoad = t.mock.fn();
  t.after(() => { manager.onLoad = original; });
  const { signal } = new AbortController();
  const ready = waitForPendingAssetLoads(1000, signal);
  assert.equal(manager.onLoad, previous, "idle completion restores the manager synchronously");
  assert.equal(await ready, "idle");
  manager.itemStart("slow-image");
  const pending = waitForPendingAssetLoads(1000, signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(manager.onLoad, previous);
  manager.itemEnd("slow-image");
  assert.equal(await pending, "idle");
  assert.equal(manager.onLoad, previous);
  assert.equal(previous.mock.callCount(), 2);
});

test("cancelled and timed out scene preparations restore the loading manager", async () => {
  const manager = DefaultLoadingManager;
  const previous = manager.onLoad;
  manager.itemStart("slow-image");
  try {
    const controller = new AbortController();
    const cancelled = waitForPendingAssetLoads(1000, controller.signal);
    controller.abort();
    assert.equal(await cancelled, "timed-out");
    assert.equal(manager.onLoad, previous);
    assert.equal(await waitForPendingAssetLoads(1, new AbortController().signal), "timed-out");
    assert.equal(manager.onLoad, previous);
  } finally {
    manager.itemEnd("slow-image");
  }
});

test("the spawn view uploads first, including a texture also referenced behind the camera", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, .1, 100);
  const far = new Texture(), shared = new Texture(), front = new Texture();
  for (const [z, map] of [[3, far], [3, shared], [-3, front], [-3, shared]] as const) {
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ map }));
    mesh.position.z = z;
    scene.add(mesh);
  }
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  assert.deepEqual(collectSceneTextures(scene, camera), [front, shared, far]);
});

test("a shared material is inspected once and promoted by any visible instance", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, .1, 100);
  const near = new Texture(), far = new Texture();
  const shared = new MeshBasicMaterial();
  let reads = 0;
  Object.defineProperty(shared, "map", { enumerable: true, get() { reads++; return near; } });
  const hidden = new MeshBasicMaterial({ map: far });
  for (const [z, material] of [[3, hidden], [3, shared], [-3, shared], [-4, shared]] as const) {
    const mesh = new Mesh(new BoxGeometry(), material);
    mesh.position.z = z;
    scene.add(mesh);
  }
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  assert.deepEqual(collectSceneTextures(scene, camera), [near, far]);
  assert.equal(reads, 1);
});

test("speculative templates skip wall finishes until the assembled map chooses the sampler", () => {
  const retained = new Texture(), replaced = new Texture();
  const scene = new Scene();
  scene.add(new Mesh(new BoxGeometry(), [
    new MeshBasicMaterial({ name: "ph_bz04_dark_wood.001", map: replaced }),
    new MeshBasicMaterial({ name: "carved", map: retained }),
  ]));
  assert.deepEqual(collectSceneTextures(scene, undefined, true), [retained]);
  assert.deepEqual(collectSceneTextures(scene), [replaced, retained]);
});

test("uploads stop after cancelling a preparation and keep the first texture on the normal path", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const textures = [new Texture(), new Texture(), new Texture()];
  const uploaded: Texture[] = [];
  const renderer = { initTexture: (texture: Texture) => { uploaded.push(texture); time += 8; } } as unknown as WebGLRenderer;
  const controller = new AbortController();
  const pending = uploadTexturesInBatches(renderer, textures, controller.signal);
  assert.deepEqual(uploaded, textures.slice(0, 1));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  uploaded.length = 0;
  assert.equal(await uploadTexturesInBatches(renderer, textures), 3);
  assert.deepEqual(uploaded, textures);
});

test("model preparation yields to input, shares repeated textures and stops when the scene takes over", async () => {
  const scene = new Scene();
  const map = new Texture();
  const model = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ map }));
  scene.add(model, model.clone());
  const uploaded: Texture[] = [];
  let first!: () => void;
  const started = new Promise<void>(resolve => { first = resolve; });
  const renderer = { initTexture(texture: Texture) { uploaded.push(texture); first(); } } as unknown as WebGLRenderer;
  const queue = prepareModelTextures(renderer);
  queue.enqueue(scene);
  queue.enqueue(model);
  assert.deepEqual(uploaded, []);
  await started;
  queue.dispose();
  queue.enqueue(model);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(uploaded, [map]);
});

test("a decoded floor can upload before any model arrives and queued work respects disposal", async () => {
  const floor = new Texture();
  const uploaded: Texture[] = [];
  let started!: () => void;
  const first = new Promise<void>(resolve => { started = resolve; });
  const renderer = { initTexture(texture: Texture) { uploaded.push(texture); started(); } } as unknown as WebGLRenderer;
  const queue = prepareModelTextures(renderer);
  queue.enqueueSurface(floor);
  queue.enqueueSurface(new Texture());
  assert.deepEqual(uploaded, []);
  await first;
  queue.dispose();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(uploaded, [floor]);
});

test("separately decoded maps yield between submissions to keep the driver queue moving", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "scheduler");
  const yields: number[] = [];
  Object.defineProperty(globalThis, "scheduler", {
    configurable: true, value: { postTask: async () => { yields.push(time); } },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "scheduler", previous);
    else Reflect.deleteProperty(globalThis, "scheduler");
  });
  let finish!: () => void;
  const complete = new Promise<void>(resolve => { finish = resolve; });
  const queue = prepareModelTextures({
    initTexture() { time += 2; if (time === 10) finish(); },
  } as unknown as WebGLRenderer);
  for (let i = 0; i < 5; i++) queue.enqueueSurface(new Texture());
  assert.equal(time, 0);
  await complete;
  queue.dispose();
  assert.deepEqual(yields, [0, 2, 4, 6, 8]);
});

test("hidden uploads flush new large textures without flushing their cached reuses", async t => {
  const map = new Texture();
  map.image = { width: 1024, height: 1024 };
  const memory = { textures: 0 };
  const flush = t.mock.fn();
  const renderer = {
    info: { memory },
    getContext: () => ({ flush }),
    initTexture() { memory.textures = 1; },
  } as unknown as WebGLRenderer;
  assert.equal(await uploadTexturesInBatches(renderer, [map, map]), 2);
  assert.equal(flush.mock.callCount(), 1);
});

test("the assembled root reuses queued templates and preserves distinct samplers of the same image", async () => {
  const map = new Texture();
  const second = map.clone();
  const root = new Mesh(new BoxGeometry(), [new MeshBasicMaterial({ map }), new MeshBasicMaterial({ map: second })]);
  const uploaded: Texture[] = [];
  let finish!: () => void;
  const completed = new Promise<void>(resolve => { finish = resolve; });
  const queue = prepareModelTextures({
    initTexture(texture: Texture) {
      uploaded.push(texture);
      if (texture === second) finish();
    },
  } as unknown as WebGLRenderer);
  queue.enqueueSurface(map);
  queue.enqueue(root);
  await completed;
  queue.dispose();
  assert.deepEqual(uploaded, [map, second]);
});

test("launch waits for the hardware draw and releases the fence on failure", async () => {
  const deleted: object[] = [];
  const fence = {};
  let waits = 0;
  let healthy = true;
  const gl = {
    FRAMEBUFFER_COMPLETE: 1, ALREADY_SIGNALED: 2, CONDITION_SATISFIED: 3, TIMEOUT_EXPIRED: 4, NO_ERROR: 0,
    drawingBufferWidth: 100, drawingBufferHeight: 100,
    isContextLost: () => false,
    fenceSync: () => fence,
    flush() {},
    clientWaitSync: () => ++waits === 1 ? gl.TIMEOUT_EXPIRED : gl.CONDITION_SATISFIED,
    deleteSync: (value: object) => deleted.push(value),
    getError: () => healthy ? 0 : 0x0505,
    checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
  };
  const render = { calls: 1, triangles: 1 };
  const renderer = { info: { render }, getContext: () => gl } as unknown as WebGLRenderer;
  const { signal } = new AbortController();
  await verifyFirstDraw(renderer, signal, false);
  assert.equal(waits, 2);
  assert.deepEqual(deleted, [fence]);
  healthy = false;
  await assert.rejects(verifyFirstDraw(renderer, signal, false), /First draw failed/);
  assert.deepEqual(deleted, [fence, fence]);
  render.calls = 0;
  await assert.rejects(verifyFirstDraw(renderer, signal, false), /No world draw/);
});
