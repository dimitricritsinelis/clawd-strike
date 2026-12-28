import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { ImageBitmapLoader, LoadingManager, RepeatWrapping, Texture, TextureLoader } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { sceneAssets } from "../sceneAssets";
import { loadPropMap, loadSceneModel, loadSurfaceMap, preloadPropMaps, sceneAssetUrl } from "./sceneDelivery";
import { WallMaterialLibrary } from "./materials/WallMaterialLibrary";
import { createSharedTextureLoadingManager } from "./models/sharedGltfTextures";

const model = "/assets/building.glb";
const image = "/assets/stone.png";
const packed = "/build/bazaar/model.bin";
const webp = "/build/bazaar/stone.webp";

function installBuild(t: TestContext) {
  const location = new URL("https://assets.test/");
  Object.assign(globalThis, { location });
  Object.assign(sceneAssets, { [model]: packed, [image]: webp });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "location");
    Reflect.deleteProperty(sceneAssets, model);
    Reflect.deleteProperty(sceneAssets, image);
  });
  return location;
}

test("delivery rewrites local build entries only, keeping QA and external URLs intact", t => {
  const location = installBuild(t);
  assert.equal(sceneAssetUrl("https://assets.test/assets/stone.png"), webp);
  for (const original of [image + "?v=2", model + "#other", "https://elsewhere.test" + image, "/missing.png"]) {
    assert.equal(sceneAssetUrl(original), original);
  }
  for (const search of ["?qa=1", "?qaProfile=cell-review"]) {
    location.search = search;
    assert.equal(sceneAssetUrl(model), model);
    assert.equal(sceneAssetUrl(image), image);
  }
});

test("compressed models parse natively, retry a corrupt stream once and honor cancellation", async t => {
  installBuild(t);
  const manager = new LoadingManager();
  const loader = new GLTFLoader(manager);
  const source = t.mock.method(loader, "loadAsync", async () => ({ scene: { name: "source" } }));
  const end = t.mock.method(manager, "itemEnd");
  const gz = gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ name: "packed" }] }));
  const request = t.mock.method(globalThis, "fetch", async () => new Response(gz));
  assert.equal((await loadSceneModel(loader, model)).scene.name, "packed");
  assert.equal(request.mock.calls[0]?.arguments[0], packed);
  assert.equal(source.mock.callCount(), 0);

  request.mock.mockImplementation(async () => new Response("corrupt"));
  assert.equal((await loadSceneModel(loader, model)).scene.name, "source");
  assert.deepEqual(source.mock.calls[0]?.arguments, [model]);

  request.mock.mockImplementation(async () => {
    manager.abort();
    throw new Error("request cancelled");
  });
  await assert.rejects(loadSceneModel(loader, model), { name: "AbortError" });
  assert.equal(source.mock.callCount(), 1);
  assert.equal(end.mock.callCount(), 3);
});

test("switching from lobby to agent shares a pending model download but each rig owns its scene", async t => {
  installBuild(t);
  const lobby = new GLTFLoader();
  const agent = new GLTFLoader();
  assert.equal(lobby.manager, agent.manager);
  const gz = gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ name: "weapon" }] }));
  const request = t.mock.method(globalThis, "fetch", async () => new Response(gz));
  const [first, second] = await Promise.all([loadSceneModel(lobby, model), loadSceneModel(agent, model)]);
  assert.equal(request.mock.callCount(), 1);
  assert.notEqual(first.scene, second.scene);
  first.scene.name = "disposed";
  assert.equal(second.scene.name, "weapon");

  // Completed downloads belong to the browser cache, not a permanent model cache.
  await loadSceneModel(agent, model);
  assert.equal(request.mock.callCount(), 2);
});

test("an abandoned transfer cannot cancel or replace a new manager's download", async t => {
  installBuild(t);
  const abandoned = new GLTFLoader(new LoadingManager());
  const active = new GLTFLoader(new LoadingManager());
  const gz = gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ name: "active" }] }));
  const request = t.mock.method(globalThis, "fetch", async () => new Response(gz));
  const fallback = t.mock.method(abandoned, "loadAsync", async () => assert.fail("cancelled fallback"));
  const stale = loadSceneModel(abandoned, model);
  const live = loadSceneModel(active, model);
  abandoned.manager.abort();
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal((await live).scene.name, "active");
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(request.mock.calls[1]?.arguments[1]?.signal, active.manager.abortController.signal);
});

test("both asynchronous maps and repeated prop samplers recover from failed derivatives", async t => {
  installBuild(t);
  const loader = new TextureLoader();
  const stone = new Texture();
  const load = t.mock.method(loader, "loadAsync", async (url: string) => {
    if (url === webp) throw new Error("undecodable");
    return stone;
  });
  assert.equal(await loadSurfaceMap(loader, image), stone);
  assert.deepEqual(load.mock.calls.map(call => call.arguments[0]), [webp, image]);

  let fail!: () => void;
  const calls: string[] = [];
  t.mock.method(loader, "load", (url: string, onLoad?: (texture: Texture) => void, _progress?: unknown, onError?: () => void) => {
    calls.push(url);
    if (url === webp) fail = () => onError?.();
    else {
      stone.image = { width: 100, height: 30 };
      onLoad?.(stone);
    }
    return new Texture();
  });
  const prop = loadPropMap(loader, image);
  const repeated = prop.clone();
  fail();
  assert.deepEqual(calls, [webp, image]);
  assert.equal(prop.image, stone.image);
  assert.equal(repeated.image, stone.image);
});

test("upright maps decode once, with a DOM fallback for older browsers and source images for QA", async t => {
  const location = installBuild(t);
  const loader = new TextureLoader();
  const bitmap = { width: 1024, height: 1024 };
  Object.assign(globalThis, { createImageBitmap: async () => bitmap });
  t.after(() => { Reflect.deleteProperty(globalThis, "createImageBitmap"); });
  const decode = t.mock.method(ImageBitmapLoader.prototype, "loadAsync", async function (this: ImageBitmapLoader, url: string) {
    assert.equal(url, webp);
    assert.equal(this.options.imageOrientation, "flipY");
    assert.equal(this.options.premultiplyAlpha, "none");
    return bitmap;
  });
  const dom = new Texture();
  const requests = t.mock.method(loader, "loadAsync", async () => dom);
  preloadPropMaps([image]);
  assert.equal(decode.mock.callCount(), 1);
  const first = loadPropMap(loader, image);
  const repeated = first.clone();
  const surface = await loadSurfaceMap(loader, image);
  assert.equal(surface.image, bitmap);
  assert.equal(first.image, bitmap);
  assert.equal(repeated.image, bitmap);
  assert.equal(decode.mock.callCount(), 1);
  Reflect.deleteProperty(globalThis, "createImageBitmap");
  assert.equal(await loadSurfaceMap(loader, image), dom);
  Object.assign(globalThis, { createImageBitmap: async () => bitmap });
  location.search = "?qa=1";
  assert.equal(await loadSurfaceMap(loader, image), dom);
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]), [webp, image]);
});

test("facade relief shares the unflipped glTF source and never loads unused wall colors", async t => {
  const location = installBuild(t);
  const path = "/assets/relief.jpg";
  const url = "/build/bazaar/relief.jpg";
  Object.assign(sceneAssets, { [path]: url });
  Object.assign(globalThis, { window: { location }, createImageBitmap: async () => ({}) });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "createImageBitmap");
    Reflect.deleteProperty(sceneAssets, path);
  });
  const maps = { normal: path, albedo: "/unused.jpg", arm: "/unused-arm.jpg" };
  t.mock.method(globalThis, "fetch", async () => Response.json({
    materials: [{ id: "wall", tileSizeM: 1, textures: { "2k": maps } }],
  }));
  const photos = t.mock.method(TextureLoader.prototype, "loadAsync", async () => new Texture());
  const loads = t.mock.method(ImageBitmapLoader.prototype, "load", function (
    this: ImageBitmapLoader, requested: string, done: (image: unknown) => void,
  ) {
    assert.equal(requested, url);
    assert.notEqual(this.options.imageOrientation, "flipY");
    done({ width: 16, height: 16 });
  });
  const walls = await WallMaterialLibrary.load("/walls.json");
  const embedded = new Texture();
  embedded.flipY = false;
  embedded.wrapS = RepeatWrapping;
  embedded.channel = 1;
  const [a, b] = await Promise.all([walls.loadFacadeNormal("wall", embedded), walls.loadFacadeNormal("wall", embedded)]);
  assert.notEqual(a, b);
  assert.equal(a.source, b.source);
  assert.deepEqual([a.flipY, a.wrapS, a.wrapT, a.channel, a.anisotropy], [false, RepeatWrapping, embedded.wrapT, 1, 16]);
  assert.equal(loads.mock.callCount(), 1);
  assert.equal(photos.mock.callCount(), 0);
});

test("two glTF materials share a single image retry before either is installed", async t => {
  const location = installBuild(t);
  const requests: string[] = [];
  const stone = new Texture();
  stone.image = { width: 512, height: 512 };
  t.mock.method(TextureLoader.prototype, "load", (url: string, onLoad?: (t: Texture) => void,
    _progress?: unknown, onError?: (e: Error) => void) => {
    requests.push(url);
    if (url === webp) onError?.(new Error("undecodable"));
    else onLoad?.(stone);
    return stone;
  });
  const load = () => new Promise<Texture>((resolve, reject) => {
    const handler = createSharedTextureLoadingManager().getHandler(image);
    assert.ok(handler);
    handler.load(image, value => {
      assert.ok(value instanceof Texture);
      resolve(value);
    }, undefined, reject);
  });
  const [a, b] = await Promise.all([load(), load()]);
  assert.deepEqual(requests, [webp, new URL(image, location).href]);
  assert.equal(a.image, stone.image);
  assert.notEqual(a, b);
  assert.equal(a.source, b.source);
});

test("a cancelled glTF consumer releases its parser while a live one still reports the same failed image", async t => {
  installBuild(t);
  const path = "/assets/cancelled.png";
  let fail!: (error: Error) => void;
  const requests = t.mock.method(TextureLoader.prototype, "load", (_url: string, _onLoad: unknown,
    _progress: unknown, onError: (error: Error) => void) => {
    fail = onError;
    return new Texture();
  });
  const load = (manager: LoadingManager) => new Promise<unknown>((resolve, reject) => {
    manager.getHandler(path)!.load(path, resolve, undefined, reject);
  });
  const abandoned = createSharedTextureLoadingManager();
  const stale = load(abandoned);
  const live = load(createSharedTextureLoadingManager());
  abandoned.abort();
  const error = new Error("image unavailable");
  fail(error);
  await Promise.all([assert.doesNotReject(stale), assert.rejects(live, error)]);
  assert.equal(requests.mock.callCount(), 1);
});
